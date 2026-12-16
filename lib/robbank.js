// .robbank — rampok brankas bank. Butuh uang tunai di dompet + Key Card (dari Peti Emas .gacha gold).
const { db, stmts } = require('./db');
const economy = require('./economy');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');

const KEYCARD_ID = 'gc_keycard';
const BONUS_WEAPON_ID = 'gc_weapon_smart_rifle';
const WEAPON_BONUS = 0.01;             // bonus tetap +1 poin persentase
const MIN_WALLET = 2_500_000;        // uang tunai minimal di dompet
const SUCCESS_CHANCE = 0.05;         // peluang berhasil 5%
const REWARD_MIN = 5_000_000;        // hasil rampokan 5–10 juta
const REWARD_MAX = 10_000_000;
const FINE = 1_000_000;              // denda kalau gagal (Key Card juga hangus)
const COOLDOWN_MS = 3 * 3600_000;

const who = (msg) => msg.key.participant || msg.key.remoteJid;
const reply = (sock, msg, text, mentions) => sock.sendMessage(msg.key.remoteJid, { text, mentions: mentions || [who(msg)] });

// Satu transaksi SQLite: cek syarat, pakai Key Card, lalu hitung hasilnya (tidak bisa dobel)
const heistTx = db.transaction((jid, now, rng) => {
    const cd = stmts.getCooldown.get(jid, 'robbank');
    if (cd && cd.expires_at > now) return { err: 'cooldown', wait: cd.expires_at - now };
    if (economy.getBalance(jid) < MIN_WALLET) return { err: 'uang' };
    if ((stmts.getItem.get(jid, KEYCARD_ID)?.quantity || 0) < 1) return { err: 'keycard' };

    const hasBonusWeapon = (stmts.getItem.get(jid, BONUS_WEAPON_ID)?.quantity || 0) > 0;
    const chance = SUCCESS_CHANCE + (hasBonusWeapon ? WEAPON_BONUS : 0);
    stmts.removeItem.run(1, jid, KEYCARD_ID); // Key Card hangus, berhasil maupun gagal
    stmts.setCooldown.run(jid, 'robbank', now + COOLDOWN_MS);
    if (rng() < chance) {
        const reward = REWARD_MIN + Math.floor(rng() * (REWARD_MAX - REWARD_MIN + 1));
        economy.addBalance(jid, reward);
        return { ok: true, reward, chance, hasBonusWeapon };
    }
    const fine = Math.min(FINE, economy.getBalance(jid));
    economy.subBalance(jid, fine);
    return { ok: false, fine, chance, hasBonusWeapon };
});

async function cmdRobBank(sock, msg, args, ctx, botConfig, rng = Math.random, now = Date.now()) {
    const sender = who(msg);
    const jid = normalizeJid(sender);
    const res = heistTx(jid, now, rng);
    if (res.err === 'cooldown') return reply(sock, msg, `⏳ Polisi masih berjaga di sekitar bank. Coba lagi *${formatDuration(res.wait)}* lagi.`);
    if (res.err === 'uang') return reply(sock, msg, `❌ Kamu butuh uang tunai minimal *${formatNumber(MIN_WALLET)}* koin di dompet untuk modal perampokan.\n💳 Dompet: ${formatNumber(economy.getBalance(jid))} (koin di bank tidak dihitung)`);
    if (res.err === 'keycard') return reply(sock, msg, '❌ Kamu butuh *💳 Key Card Bank*. Dapatkan dari *Peti Emas* lewat *.gacha gold*.');
    if (res.ok) {
        return reply(sock, msg, `🏦💥 *ROB BANK BERHASIL!*\n@${jidToNumber(jid)} membobol brankas dan kabur membawa *${formatNumber(res.reward)}* koin!\n🎯 Peluang: ${(res.chance * 100).toFixed(0)}%${res.hasBonusWeapon ? ' (bonus Smart Rifle +1%)' : ''}\n💳 Saldo: ${formatNumber(economy.getBalance(jid))}\n_Key Card hangus terpakai._`);
    }
    await reply(sock, msg, `🚨 *ROB BANK GAGAL!*\nAlarm berbunyi, @${jidToNumber(jid)} tertangkap polisi. Denda *${formatNumber(res.fine)}* koin dan Key Card disita.\n🎯 Peluang: ${(res.chance * 100).toFixed(0)}%${res.hasBonusWeapon ? ' (bonus Smart Rifle +1%)' : ''}\n💳 Saldo: ${formatNumber(economy.getBalance(jid))}`);
}

module.exports = { cmdRobBank, KEYCARD_ID, BONUS_WEAPON_ID, WEAPON_BONUS, MIN_WALLET, SUCCESS_CHANCE, REWARD_MIN, REWARD_MAX, FINE, COOLDOWN_MS };
