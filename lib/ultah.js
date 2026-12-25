// Ulang tahun: .ultah 17-08  →  bot mengucapkan dan men-tag member di grup itu tiap tahun
const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber } = require('./helpers');
const logger = require('./logger');

db.exec(`CREATE TABLE IF NOT EXISTS birthdays (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    sender_raw TEXT NOT NULL,
    day INTEGER NOT NULL,
    month INTEGER NOT NULL,
    last_year INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_jid, user_jid)
)`);

const q = {
    set: db.prepare(`INSERT INTO birthdays (group_jid, user_jid, sender_raw, day, month) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(group_jid, user_jid) DO UPDATE SET sender_raw=excluded.sender_raw, day=excluded.day, month=excluded.month`),
    list: db.prepare('SELECT * FROM birthdays WHERE group_jid=? ORDER BY month, day'),
    del: db.prepare('DELETE FROM birthdays WHERE group_jid=? AND user_jid=?'),
    due: db.prepare('SELECT * FROM birthdays WHERE month=? AND day=? AND last_year<?'),
    mark: db.prepare('UPDATE birthdays SET last_year=? WHERE group_jid=? AND user_jid=?'),
};

const OFFSET_MS = 8 * 3600_000; // WITA
const JAM_KIRIM = 7;
const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const MAKS_HARI = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

async function cmdUltah(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || from;
    const jid = normalizeJid(sender);
    const reply = (text, mentions = []) => sock.sendMessage(from, { text, mentions }, { quoted: msg });
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'list') {
        const rows = q.list.all(from);
        if (!rows.length) return reply('🎂 Belum ada yang mendaftarkan ulang tahun di grup ini.');
        // Ditampilkan tanpa mention supaya tidak men-tag semua orang
        return reply('🎂 *DAFTAR ULANG TAHUN*\n\n' + rows.map((r) => `• ${r.day} ${BULAN[r.month - 1]} — ${jidToNumber(r.sender_raw).slice(-4).padStart(8, '*')}`).join('\n'));
    }
    if (sub === 'del' || sub === 'hapus') {
        return reply(q.del.run(from, jid).changes ? '🗑️ Tanggal ulang tahunmu dihapus.' : '❌ Kamu belum mendaftar.');
    }

    const m = /^(\d{1,2})[-/](\d{1,2})$/.exec(sub);
    const [day, month] = m ? [Number(m[1]), Number(m[2])] : [0, 0];
    if (!day || month < 1 || month > 12 || day > MAKS_HARI[month - 1]) {
        return reply('🎂 Format: *.ultah 17-08* (tanggal-bulan)\nLainnya: *.ultah list*, *.ultah del*');
    }
    q.set.run(from, jid, sender, day, month);
    await reply(`✅ Ulang tahunmu dicatat: *${day} ${BULAN[month - 1]}*. Ucapannya dikirim jam 07:00 WITA.`);
}

const forget = (groupJid, userJid) => q.del.run(groupJid, normalizeJid(userJid));

let running = false;
async function tick(getSock, now = Date.now()) {
    const sock = getSock();
    if (running || !sock) return;
    const d = new Date(now + OFFSET_MS);
    if (d.getUTCHours() < JAM_KIRIM) return;
    const [year, month, day] = [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
    const rows = q.due.all(month, day, year);
    // Lahir 29 Februari: di tahun biasa dirayakan 28 Februari
    if (month === 2 && day === 28 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) rows.push(...q.due.all(2, 29, year));

    running = true;
    try {
        const allowed = new Set(stmts.listAllowedGroups.all().map((g) => g.group_jid));
        for (const r of rows) {
            if (!allowed.has(r.group_jid)) continue;
            try {
                await getSock()?.sendMessage(r.group_jid, {
                    text: `🎂🎉 Selamat ulang tahun @${jidToNumber(r.sender_raw)}!\nSemoga sehat, bahagia, dan semua harapanmu tercapai. 🥳`,
                    mentions: [r.sender_raw],
                });
                q.mark.run(year, r.group_jid, r.user_jid);
            } catch (e) {
                logger.warn({ err: e.message, g: r.group_jid }, 'Gagal kirim ucapan ulang tahun');
            }
        }
    } finally {
        running = false;
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => tick(getSock).catch((e) => logger.error({ err: e.message }, 'ultah')), 60_000);
    timer.unref();
}

module.exports = { cmdUltah, forget, start, tick };
