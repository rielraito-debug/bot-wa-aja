const { db, stmts, MAX_BALANCE } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const logger = require('./logger');
const { hutangNote } = require('./rugi');
const quest = require('./quest');

const DAILY_BASE = 5000;
const DAILY_STREAK_BONUS = 100;
const WORK_MIN = 6000;
const WORK_MAX = 9001; // batas atas eksklusif: gaji 6.000–9.000 koin
const WORK_COOLDOWN_MS = 60 * 60 * 1000;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Terima "1000" atau "1.000"; selain itu (minus, desimal, huruf) ditolak
function parseAmount(text) {
    const t = String(text || '');
    if (!/^(\d+|\d{1,3}([.,]\d{3})+)$/.test(t)) return NaN;
    const n = Number(t.replace(/[.,]/g, ''));
    return Number.isSafeInteger(n) && n > 0 ? n : NaN;
}

function ensureUser(userJid) {
    const jid = normalizeJid(userJid);
    if (!jid) return null;
    stmts.createEconomy.run(jid);
    return stmts.getEconomy.get(jid);
}

function getBalance(userJid) {
    const e = ensureUser(userJid);
    return e ? e.balance : 0;
}

function addBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || amount <= 0) return;
    ensureUser(jid); // penerima baru belum punya baris; tanpa ini koinnya hilang
    stmts.addBalance.run(amount, amount, jid);
}

function subBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || amount <= 0) return false;
    const e = ensureUser(jid);
    if (!e || e.balance < amount) return false;
    stmts.subBalance.run(amount, amount, jid);
    return true;
}

// Potong saldo TANPA cek kecukupan: saldo boleh jadi minus (hutang). Khusus untuk taruhan judi.
function takeBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || !Number.isSafeInteger(amount) || amount <= 0) return false;
    ensureUser(jid);
    stmts.subBalance.run(amount, amount, jid);
    return true;
}

async function cmdDaily(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const e = ensureUser(jid);
    if (!e) return;

    const now = Date.now();
    if (e.last_daily && now - e.last_daily < DAILY_COOLDOWN_MS) {
        return sock.sendMessage(from, { text: `⏳ Daily sudah diambil.\nTunggu *${formatDuration(DAILY_COOLDOWN_MS - (now - e.last_daily))}* lagi.` });
    }

    let newStreak = 1;
    if (e.last_daily && now - e.last_daily < 48 * 60 * 60 * 1000) newStreak = (e.daily_streak || 0) + 1;

    const streakBonus = Math.min(newStreak, 7) * DAILY_STREAK_BONUS;
    const total = DAILY_BASE + streakBonus;

    stmts.setDaily.run(now, newStreak, total, total, jid);

    await sock.sendMessage(from, {
        text: `🎁 *DAILY REWARD*\n\n💰 Base: *${DAILY_BASE}* koin\n🔥 Streak hari ke-${newStreak}: *+${streakBonus}* koin\n━━━━━━━━━━━━━━━━━━\n✅ Total diterima: *${total}* koin\n💳 Saldo sekarang: *${e.balance + total}* koin`,
        mentions: [sender],
    });
    await quest.track(sock, msg, 'daily');
}

const WORK_JOBS = ['ojol', 'barista', 'programmer', 'kurir', 'guru', 'streamer', 'petani', 'nelayan', 'penulis', 'desainer'];

async function cmdWork(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);

    ensureUser(jid);
    const now = Date.now();
    const cd = stmts.getCooldown.get(jid, 'work');
    
    if (cd && cd.expires_at > now) {
        return sock.sendMessage(from, { text: `😴 Kamu lelah. Istirahat *${formatDuration(cd.expires_at - now)}* lagi.` });
    }

    const job = WORK_JOBS[Math.floor(Math.random() * WORK_JOBS.length)];
    const reward = Math.floor(WORK_MIN + Math.random() * (WORK_MAX - WORK_MIN));
    
    stmts.setWork.run(now, reward, reward, jid);
    stmts.setCooldown.run(jid, 'work', now + WORK_COOLDOWN_MS);

    await sock.sendMessage(from, {
        text: `💼 *KERJA SEBAGAI ${job.toUpperCase()}*\n\n💰 Upah: *${reward}* koin\n⏳ Cooldown: 1 jam`,
        mentions: [sender],
    });
    await quest.track(sock, msg, 'work');
}

async function cmdTransfer(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0];
    const amount = parseAmount(args.filter((a) => !a.startsWith('@'))[0]);

    if (!target || !Number.isInteger(amount) || amount <= 0) {
        return sock.sendMessage(from, { text: '❌ Format: *.transfer @user [jumlah]*' });
    }
    if (normalizeJid(target) === normalizeJid(sender)) {
        return sock.sendMessage(from, { text: '❌ Tidak bisa transfer ke diri sendiri.' });
    }

    const targetRow = ensureUser(target);
    const room = MAX_BALANCE - (targetRow ? targetRow.balance + targetRow.bank : 0);
    if (amount > room) {
        return sock.sendMessage(from, { text: `❌ Saldo penerima akan melewati batas *${formatNumber(MAX_BALANCE)}* koin. Maksimal yang bisa kamu kirim ke dia sekarang: *${formatNumber(Math.max(0, room))}* koin.` });
    }
    if (!subBalance(sender, amount)) {
        return sock.sendMessage(from, { text: '❌ Saldo tidak cukup.' });
    }
    addBalance(target, amount);

    await sock.sendMessage(from, {
        text: `✅ *${jidToNumber(sender)}* → *${jidToNumber(target)}*\n💰 Jumlah: *${amount}* koin`,
        mentions: [target],
    });
}

async function cmdBalance(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const e = ensureUser(sender);
    if (!e) return;

    const now = Date.now();
    const dailyCd = e.last_daily ? Math.max(0, DAILY_COOLDOWN_MS - (now - e.last_daily)) : 0;
    const workCd = e.last_work ? Math.max(0, WORK_COOLDOWN_MS - (now - e.last_work)) : 0;

    await sock.sendMessage(from, {
        text: `💳 *SALDO @${jidToNumber(sender)}*\n\n💰 Saldo: *${formatNumber(e.balance)}* koin${hutangNote(e.balance)}\n🧱 Batas saldo: *${formatNumber(MAX_BALANCE)}* koin\n🔥 Streak daily: *${e.daily_streak || 0}* hari\n📈 Total earned: *${e.total_earned}* koin\n\n⏳ Daily siap dalam: *${dailyCd > 0 ? formatDuration(dailyCd) : 'SEKARANG'}*\n⏳ Work siap dalam: *${workCd > 0 ? formatDuration(workCd) : 'SEKARANG'}*`,
        mentions: [sender],
    });
}

async function cmdLeaderboard(sock, msg) {
    const from = msg.key.remoteJid;
    const rows = stmts.topEconomy.all(10);
    if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada data ekonomi.' });

    let txt = `🏆 *TOP 10 KAYA*\n\n`;
    const mentions = [];
    rows.forEach((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
        txt += `${medal} @${jidToNumber(r.user_jid)} — *${formatNumber(r.balance)}* koin\n`;
        mentions.push(r.user_jid);
    });

    await sock.sendMessage(from, { text: txt, mentions });
}

// ---- .resetuang (owner): reset ekonomi semua anggota grup ini ----
// Dua langkah supaya tidak kepencet: .resetuang [semua] lalu .resetuang ya (berlaku 60 detik).
const RESET_CONFIRM_MS = 60_000;
const pendingReset = new Map(); // "grup:owner" -> { all, expires }

// Kumpulkan semua kunci ekonomi anggota grup. Anggota bisa tercatat lewat nomor HP atau ID tersembunyi (@lid).
function memberKeys(participants) {
    const keys = new Set();
    for (const p of participants || []) {
        for (const j of [p.id, p.jid, p.phoneNumber, p.lid]) {
            const k = normalizeJid(j);
            if (k) keys.add(k);
        }
    }
    return [...keys];
}

// Hapus ekonomi (saldo, streak, total, cooldown work) dan rapor judi para anggota dalam satu transaksi.
// withInventory = true juga mengosongkan inventory. Mengembalikan jumlah akun yang direset.
const resetMembersTx = db.transaction((keys, withInventory) => {
    let accounts = 0;
    for (const k of keys) {
        accounts += stmts.deleteEconomy.run(k).changes;
        stmts.deleteJudiStats.run(k);
        stmts.delCooldown.run(k, 'work');
        try { require('./trading').clearUser(k); } catch (e) {} // aset trading ikut diulang dari awal
        if (withInventory) stmts.deleteInventory.run(k);
    }
    return accounts;
});

async function cmdResetUang(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const key = `${from}:${normalizeJid(sender)}`;
    const arg = (args[0] || '').toLowerCase();

    if (arg === 'ya') {
        const pending = pendingReset.get(key);
        if (!pending || pending.expires < Date.now()) {
            pendingReset.delete(key);
            return sock.sendMessage(from, { text: '❌ Tidak ada reset yang menunggu konfirmasi (atau sudah lewat 60 detik).\nMulai dengan *.resetuang* atau *.resetuang semua*.' });
        }
        pendingReset.delete(key);
        const meta = await sock.groupMetadata(from);
        const accounts = resetMembersTx(memberKeys(meta.participants), pending.all);
        require('./inflasi').reset(); // ekonomi diulang dari awal → acuan inflasi diambil ulang
        logger.info(`resetuang di ${from} oleh ${jidToNumber(sender)}: ${accounts} akun, inventory=${pending.all}`);
        return sock.sendMessage(from, {
            text: `♻️ *EKONOMI GRUP DIRESET*\n\n👥 ${accounts} akun kembali ke 0 koin\n🧹 Streak, total earned, cooldown work, dan rapor judi dihapus${pending.all ? '\n🎒 Inventory dikosongkan' : ''}\n\nSemua mulai dari awal. Selamat berjuang! 💪`,
        });
    }

    if (arg && arg !== 'semua') {
        return sock.sendMessage(from, { text: '❌ Format: *.resetuang* (saldo saja) atau *.resetuang semua* (saldo + inventory), lalu *.resetuang ya* untuk konfirmasi.' });
    }
    const all = arg === 'semua';
    const meta = await sock.groupMetadata(from);
    const members = memberKeys(meta.participants).length;
    pendingReset.set(key, { all, expires: Date.now() + RESET_CONFIRM_MS });
    await sock.sendMessage(from, {
        text: `⚠️ *RESET EKONOMI GRUP*\n\nIni akan mereset *saldo semua anggota grup ini ke 0* (sekitar ${meta.participants.length} orang), termasuk streak daily, total earned, dan rapor judi${all ? ', *plus mengosongkan inventory*' : ''}.\nSaldo itu global, jadi berlaku juga untuk anggota ini di grup lain. Tidak bisa dibatalkan.\n\nKetik *.resetuang ya* dalam 60 detik untuk melanjutkan.`,
    });
}

// ---- .resetinv (owner): kosongkan inventory satu orang (@user) atau semua anggota grup ini ----
const pendingInv = new Map(); // "grup:owner" -> { target: 'grup' | jid, expires }

const resetInventoryTx = db.transaction((keys) => {
    let users = 0;
    let rows = 0;
    for (const k of keys) {
        const n = stmts.deleteInventory.run(k).changes;
        if (n > 0) { users++; rows += n; }
    }
    return { users, rows };
});

async function cmdResetInv(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const key = `${from}:${normalizeJid(sender)}`;

    if ((args[0] || '').toLowerCase() === 'ya') {
        const pending = pendingInv.get(key);
        pendingInv.delete(key);
        if (!pending || pending.expires < Date.now()) {
            return sock.sendMessage(from, { text: '❌ Tidak ada reset inventory yang menunggu konfirmasi (atau sudah lewat 60 detik).\nMulai dengan *.resetinv* atau *.resetinv @user*.' });
        }
        let keys;
        if (pending.target === 'grup') keys = memberKeys((await sock.groupMetadata(from)).participants);
        else keys = [pending.target];
        const { users, rows } = resetInventoryTx(keys);
        logger.info(`resetinv di ${from} oleh ${jidToNumber(sender)}: target=${pending.target}, ${users} pemain, ${rows} jenis item`);
        return sock.sendMessage(from, {
            text: `🎒 *INVENTORY DIRESET*\n\n${pending.target === 'grup' ? `👥 ${users} anggota grup` : `👤 @${jidToNumber(pending.target)}`} dikosongkan (${rows} jenis item dihapus).\nSaldo koin tidak berubah.`,
            mentions: pending.target === 'grup' ? [] : [pending.target],
        });
    }

    const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!mentioned && args.length > 0) {
        return sock.sendMessage(from, { text: '❌ Format: *.resetinv* (semua anggota grup) atau *.resetinv @user*, lalu *.resetinv ya* untuk konfirmasi.' });
    }
    const target = mentioned ? normalizeJid(mentioned) : 'grup';
    pendingInv.set(key, { target, expires: Date.now() + RESET_CONFIRM_MS });
    const who = target === 'grup'
        ? `*semua anggota grup ini* (sekitar ${(await sock.groupMetadata(from)).participants.length} orang)`
        : `inventory *@${jidToNumber(target)}*`;
    await sock.sendMessage(from, {
        text: `⚠️ *RESET INVENTORY*\n\nIni akan mengosongkan inventory ${who}. Saldo koin tidak ikut direset. Item yang sedang dilelang tidak tersentuh. Tidak bisa dibatalkan.\n\nKetik *.resetinv ya* dalam 60 detik untuk melanjutkan.`,
        mentions: target === 'grup' ? [] : [target],
    });
}

module.exports = { MAX_BALANCE, cmdResetUang, cmdResetInv, parseAmount, ensureUser, getBalance, addBalance, subBalance, takeBalance, cmdDaily, cmdWork, cmdTransfer, cmdBalance, cmdLeaderboard };