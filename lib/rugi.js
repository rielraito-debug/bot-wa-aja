// Sistem rugi judi: mencatat hasil tiap taruhan dan menampilkannya lewat .rugi
// Hanya bergantung pada db dan helpers supaya tidak membuat require melingkar dengan economy/taruhan/kartu.
const { db, stmts } = require('./db');
const { dayKey } = require('./periode');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

// Batas hutang ("limit uang"): taruhan tidak boleh membuat saldo lebih minus dari ini.
// Selama saldo masih minus, semua judi dikunci sampai hutang lunas. Ubah angka ini kalau mau batas lain.
const MAX_HUTANG = 100_000;

// Untung/rugi bersih per hari (dipakai papan mingguan, hadiah turnamen, dan rekap harian)
db.exec(`CREATE TABLE IF NOT EXISTS judi_daily (
    day TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    net INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, user_jid)
)`);
const addDaily = db.prepare(`INSERT INTO judi_daily (day, user_jid, net) VALUES (?, ?, ?)
    ON CONFLICT(day, user_jid) DO UPDATE SET net = net + excluded.net`);

// Catat satu taruhan yang sudah selesai. prize = koin yang dikembalikan ke pemain (0 jika kalah).
function catat(userJid, bet, prize) {
    const jid = normalizeJid(userJid);
    if (!jid || !Number.isFinite(bet) || bet <= 0) return;
    const net = prize - bet;
    addDaily.run(dayKey(), jid, net);
    stmts.recordJudi.run({
        jid,
        win: net > 0 ? 1 : 0,
        loss: net < 0 ? 1 : 0,
        draw: net === 0 ? 1 : 0,
        bet,
        gain: net > 0 ? net : 0,
        lost: net < 0 ? -net : 0,
        now: Date.now(),
    });
}

// Teks status hutang untuk ditempel di bawah saldo; string kosong jika saldo tidak minus
function hutangNote(balance) {
    if (balance >= 0) return '';
    return `\n🔻 *HUTANG ${formatNumber(-balance)} koin* — judi dikunci sampai lunas. Lunasi lewat *.daily*, *.work*, atau jual item (*.jual*).`;
}

async function cmdRugi(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;

    if ((args[0] || '').toLowerCase() === 'top') {
        const rows = stmts.topJudiLosers.all(10);
        if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada yang rugi di judi. Aman dulu... 😌' });
        let txt = '💸 *TOP 10 PALING RUGI*\n_(rugi bersih = total kalah - total menang)_\n\n';
        const mentions = [];
        rows.forEach((r, i) => {
            txt += `${i + 1}. @${jidToNumber(r.user_jid)} — rugi *${formatNumber(r.total_lost - r.total_won)}* koin (${formatNumber(r.games)}x main)\n`;
            mentions.push(r.user_jid);
        });
        return sock.sendMessage(from, { text: txt, mentions });
    }

    const jid = normalizeJid(sender);
    const s = jid ? stmts.getJudiStats.get(jid) : null;
    if (!s || s.games === 0) {
        return sock.sendMessage(from, { text: '🎰 Kamu belum pernah berjudi. Coba *.slot*, *.koin*, *.dadu*, *.suit*, *.blackjack*, atau *.tebakangka*.' });
    }

    const net = s.total_won - s.total_lost;
    const winRate = Math.round((s.wins / s.games) * 100);
    const saldo = (stmts.getEconomy.get(jid) || { balance: 0 }).balance;
    const kondisi = net > 0 ? `🟢 Untung bersih *+${formatNumber(net)}* koin`
        : net < 0 ? `🔴 Rugi bersih *${formatNumber(-net)}* koin`
            : '⚪ Impas (tidak untung, tidak rugi)';

    await sock.sendMessage(from, {
        text: `📉 *RAPOR JUDI @${jidToNumber(sender)}*\n\n`
            + `🎮 Total main: *${formatNumber(s.games)}x*\n`
            + `🏆 Menang: *${formatNumber(s.wins)}* (${winRate}%)\n`
            + `💀 Kalah: *${formatNumber(s.losses)}*\n`
            + `🤝 Seri: *${formatNumber(s.draws)}*\n\n`
            + `🪙 Total taruhan: *${formatNumber(s.total_bet)}* koin\n`
            + `📈 Total untung: *${formatNumber(s.total_won)}* koin\n`
            + `📉 Total rugi: *${formatNumber(s.total_lost)}* koin\n`
            + `💥 Rugi terbesar: *${formatNumber(s.biggest_loss)}* koin\n`
            + `🌟 Untung terbesar: *${formatNumber(s.biggest_win)}* koin\n\n`
            + `${kondisi}\n💳 Saldo sekarang: *${formatNumber(saldo)}* koin${hutangNote(saldo)}\n\n`
            + `_Lihat yang paling rugi: *.rugi top*_`,
        mentions: [sender],
    });
}

module.exports = { MAX_HUTANG, catat, hutangNote, cmdRugi };
