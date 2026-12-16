// Bank (simpan koin aman dari rob + bunga harian) dan .rob (rampok dompet orang lain)
const { db, stmts, capOf } = require('./db');
const economy = require('./economy');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');

db.exec('CREATE TABLE IF NOT EXISTS bank_meta (user_jid TEXT PRIMARY KEY, last_interest INTEGER NOT NULL)');

const q = {
    meta: db.prepare('SELECT last_interest FROM bank_meta WHERE user_jid=?'),
    setMeta: db.prepare('INSERT INTO bank_meta (user_jid, last_interest) VALUES (?, ?) ON CONFLICT(user_jid) DO UPDATE SET last_interest=excluded.last_interest'),
    getBank: db.prepare('SELECT balance, bank FROM economy WHERE user_jid=?'),
    toBank: db.prepare('UPDATE economy SET balance = balance - ?, bank = bank + ? WHERE user_jid=? AND balance >= ?'),
    toWallet: db.prepare('UPDATE economy SET balance = balance + ?, bank = bank - ? WHERE user_jid=? AND bank >= ?'),
    addInterest: db.prepare('UPDATE economy SET bank = bank + ?, total_earned = total_earned + ? WHERE user_jid=?'),
};

const DAY_MS = 86400_000;
const RATE = 0.01;                 // bunga 1% per hari
const INTEREST_BASE_MAX = 1_000_000; // bunga dihitung dari maksimal 1 juta (maks +10.000/hari)
const MAX_DAYS = 7;                  // bunga menumpuk maksimal 7 hari

// Bunga dihitung saat bank disentuh (lazy), per hari penuh sejak terakhir
function applyInterest(jid, now = Date.now()) {
    const row = q.getBank.get(jid);
    if (!row || row.bank <= 0) { q.setMeta.run(jid, now); return 0; }
    const last = q.meta.get(jid)?.last_interest ?? now;
    const days = Math.min(MAX_DAYS, Math.floor((now - last) / DAY_MS));
    if (days < 1) { if (!q.meta.get(jid)) q.setMeta.run(jid, now); return 0; }
    let bank = row.bank, total = 0;
    for (let i = 0; i < days; i++) {
        const gain = Math.floor(Math.min(bank, INTEREST_BASE_MAX) * RATE);
        bank += gain; total += gain;
    }
    total = Math.min(total, Math.max(0, capOf(jid) - row.balance - row.bank)); // dompet + bank tidak boleh melewati batas saldo (owner tanpa batas)
    if (total > 0) q.addInterest.run(total, total, jid);
    q.setMeta.run(jid, (now - last) / DAY_MS >= MAX_DAYS ? now : last + days * DAY_MS);
    return total;
}

const who = (msg) => msg.key.participant || msg.key.remoteJid;
const reply = (sock, msg, text, mentions) => sock.sendMessage(msg.key.remoteJid, { text, mentions: mentions || [who(msg)] });
const ALL = new Set(['all', 'semua']);

async function cmdBank(sock, msg) {
    const jid = normalizeJid(who(msg));
    economy.ensureUser(jid);
    const gained = applyInterest(jid);
    const row = q.getBank.get(jid);
    await reply(sock, msg,
        `🏦 *BANK @${jidToNumber(jid)}*\n\n💳 Dompet: *${formatNumber(row.balance)}* koin\n🏦 Tabungan: *${formatNumber(row.bank)}* koin\n`
        + (gained ? `💹 Bunga baru: *+${formatNumber(gained)}* koin\n` : '')
        + `\n• Bunga ${RATE * 100}% per hari (dari maks ${formatNumber(INTEREST_BASE_MAX)} koin)\n• Koin di bank *aman dari .rob*\n\n*.deposit [jumlah/all]* • *.tarik [jumlah/all]*`);
}

async function cmdDeposit(sock, msg, args) {
    const jid = normalizeJid(who(msg));
    const e = economy.ensureUser(jid);
    applyInterest(jid);
    const raw = (args[0] || '').toLowerCase();
    const wallet = q.getBank.get(jid).balance;
    const amount = ALL.has(raw) ? wallet : economy.parseAmount(raw);
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(sock, msg, wallet <= 0 ? '❌ Dompetmu kosong atau sedang berutang, tidak ada yang bisa disimpan.' : '❌ Format: *.deposit [jumlah atau all]*');
    if (q.toBank.run(amount, amount, jid, amount).changes !== 1) return reply(sock, msg, `❌ Saldo dompet tidak cukup (${formatNumber(wallet)} koin).`);
    const row = q.getBank.get(jid);
    await reply(sock, msg, `🏦 Disimpan *${formatNumber(amount)}* koin.\n💳 Dompet: ${formatNumber(row.balance)} • 🏦 Tabungan: ${formatNumber(row.bank)}`);
}

async function cmdTarik(sock, msg, args) {
    const jid = normalizeJid(who(msg));
    economy.ensureUser(jid);
    applyInterest(jid);
    const raw = (args[0] || '').toLowerCase();
    const saved = q.getBank.get(jid).bank;
    const amount = ALL.has(raw) ? saved : economy.parseAmount(raw);
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(sock, msg, saved <= 0 ? '❌ Tabunganmu kosong.' : '❌ Format: *.tarik [jumlah atau all]*');
    if (q.toWallet.run(amount, amount, jid, amount).changes !== 1) return reply(sock, msg, `❌ Tabungan tidak cukup (${formatNumber(saved)} koin).`);
    const row = q.getBank.get(jid);
    await reply(sock, msg, `💸 Ditarik *${formatNumber(amount)}* koin.\n💳 Dompet: ${formatNumber(row.balance)} • 🏦 Tabungan: ${formatNumber(row.bank)}`);
}

// ---------- Rob ----------
const ROB_COOLDOWN_MS = 30 * 60_000;
const SHIELD_MS = 15 * 60_000;       // korban aman sementara setelah dirampok
const SUCCESS_CHANCE = 0.45;
const MIN_ROBBER = 500;
const MIN_VICTIM = 1000;
const MAX_STEAL = 500_000;
const shield = new Map();            // korban -> waktu aman berakhir
setInterval(() => { const now = Date.now(); for (const [k, t] of shield) if (t < now) shield.delete(k); }, 60_000).unref();

async function cmdRob(sock, msg, args, ctx, botConfig, rng = Math.random) {
    const sender = who(msg);
    const robber = normalizeJid(sender);
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const targetRaw = info?.mentionedJid?.[0] || info?.participant;
    const victim = normalizeJid(targetRaw);
    if (!victim) return reply(sock, msg, '❌ Format: *.rob @user* (atau reply pesan orangnya)');
    if (victim === robber) return reply(sock, msg, '❌ Tidak bisa merampok diri sendiri.');
    if (victim === normalizeJid(sock.user?.id)) return reply(sock, msg, '🤖 Bot tidak punya dompet untuk dirampok.');

    const now = Date.now();
    const cd = stmts.getCooldown.get(robber, 'rob');
    if (cd && cd.expires_at > now) return reply(sock, msg, `⏳ Polisi masih mengawasimu. Tunggu *${formatNumber(Math.ceil((cd.expires_at - now) / 60000))} menit* lagi.`);
    if (economy.getBalance(robber) < MIN_ROBBER) return reply(sock, msg, `❌ Kamu butuh minimal ${MIN_ROBBER} koin di dompet (untuk jaga-jaga kena denda).`);
    const victimWallet = economy.getBalance(victim);
    if (victimWallet < MIN_VICTIM) return reply(sock, msg, `❌ Dompet @${jidToNumber(victim)} terlalu tipis untuk dirampok.`, [targetRaw]);
    if ((shield.get(victim) || 0) > now) return reply(sock, msg, `🛡️ @${jidToNumber(victim)} baru saja dirampok dan sedang dijaga. Coba lagi nanti.`, [targetRaw]);

    stmts.setCooldown.run(robber, 'rob', now + ROB_COOLDOWN_MS);

    if (rng() < SUCCESS_CHANCE) {
        const pct = 0.1 + rng() * 0.2; // 10–30% dompet korban
        const amount = Math.max(1, Math.min(MAX_STEAL, Math.floor(victimWallet * pct)));
        if (!economy.subBalance(victim, amount)) return reply(sock, msg, '❌ Korban sudah keburu menghabiskan koinnya. Gagal.');
        economy.addBalance(robber, amount);
        shield.set(victim, now + SHIELD_MS);
        return reply(sock, msg, `🥷 *ROB BERHASIL!*\n@${jidToNumber(robber)} merampok *${formatNumber(amount)}* koin dari @${jidToNumber(victim)}!\n💡 Simpan koin di *.bank* supaya aman.`, [sender, targetRaw]);
    }
    const robberWallet = economy.getBalance(robber);
    const fine = Math.min(robberWallet, Math.max(MIN_ROBBER, Math.min(100_000, Math.floor(victimWallet * 0.1))));
    economy.subBalance(robber, fine);
    economy.addBalance(victim, fine);
    await reply(sock, msg, `🚔 *ROB GAGAL!*\n@${jidToNumber(robber)} tertangkap polisi dan membayar denda *${formatNumber(fine)}* koin kepada @${jidToNumber(victim)}.`, [sender, targetRaw]);
}

module.exports = { cmdBank, cmdDeposit, cmdTarik, cmdRob, applyInterest, ROB_COOLDOWN_MS, SUCCESS_CHANCE };
