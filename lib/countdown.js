// Hitung mundur per grup: .countdown 01-01-2027 Tahun Baru → diingatkan H-7, H-1, dan hari H (07:00 WITA)
const { db, stmts } = require('./db');
const { isAdminOrOwner } = require('./guard');
const logger = require('./logger');

db.exec(`CREATE TABLE IF NOT EXISTS countdowns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    name TEXT NOT NULL,
    day INTEGER NOT NULL,
    last_day INTEGER NOT NULL DEFAULT 0
)`);

const q = {
    add: db.prepare('INSERT INTO countdowns (group_jid, name, day) VALUES (?, ?, ?)'),
    list: db.prepare('SELECT * FROM countdowns WHERE group_jid=? ORDER BY day'),
    all: db.prepare('SELECT * FROM countdowns'),
    del: db.prepare('DELETE FROM countdowns WHERE id=? AND group_jid=?'),
    delId: db.prepare('DELETE FROM countdowns WHERE id=?'),
    mark: db.prepare('UPDATE countdowns SET last_day=? WHERE id=?'),
};

const OFFSET_MS = 8 * 3600_000; // WITA
const DAY_MS = 86400_000;
const JAM_KIRIM = 7;
const INGATKAN = [7, 1, 0];
const MAX_PER_GROUP = 10;

// Nomor hari (sejak epoch) menurut kalender WITA
const hariIni = (now = Date.now()) => Math.floor((now + OFFSET_MS) / DAY_MS);
const tanggal = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10).split('-').reverse().join('-');
const sisa = (n) => (n === 0 ? '🎉 *HARI INI!*' : `*${n} hari* lagi`);

function parseTanggal(s) {
    const m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(s || '');
    if (!m) return null;
    const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const t = new Date(Date.UTC(y, mo - 1, d));
    return t.getUTCDate() === d && t.getUTCMonth() === mo - 1 ? t.getTime() / DAY_MS : null;
}

async function cmdCountdown(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || from;
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    const sub = (args[0] || '').toLowerCase();

    if (!sub || sub === 'list') {
        const rows = q.list.all(from).filter((r) => r.day >= hariIni());
        if (!rows.length) return reply('⏳ Belum ada hitung mundur.\nAdmin bisa menambah: *.countdown 01-01-2027 Tahun Baru*');
        return reply('⏳ *HITUNG MUNDUR*\n\n' + rows.map((r) => `*#${r.id}* ${r.name}\n${tanggal(r.day)} — ${sisa(r.day - hariIni())}`).join('\n\n'));
    }
    if (!(await isAdminOrOwner(sock, from, sender, botConfig))) return reply('⛔ Hanya admin yang bisa mengatur hitung mundur.');
    if (sub === 'del' || sub === 'hapus') {
        return reply(q.del.run(Number(args[1]) || 0, from).changes ? '🗑️ Dihapus.' : '❌ Nomor tidak ditemukan (cek *.countdown list*).');
    }
    const day = parseTanggal(sub);
    const name = args.slice(1).join(' ').trim().slice(0, 80);
    if (day === null || !name) return reply('❌ Format: *.countdown 01-01-2027 Tahun Baru*\nLainnya: *.countdown list*, *.countdown del [no]*');
    if (day < hariIni()) return reply('❌ Tanggal itu sudah lewat.');
    if (q.list.all(from).length >= MAX_PER_GROUP) return reply(`❌ Maksimal ${MAX_PER_GROUP} hitung mundur per grup.`);
    q.add.run(from, name, day);
    await reply(`✅ *${name}* (${tanggal(day)}) — ${sisa(day - hariIni())}\nPengingat dikirim H-7, H-1, dan hari H jam 07:00 WITA.`);
}

let running = false;
async function tick(getSock, now = Date.now()) {
    if (running || !getSock()) return;
    if (new Date(now + OFFSET_MS).getUTCHours() < JAM_KIRIM) return;
    running = true;
    try {
        const today = hariIni(now);
        const allowed = new Set(stmts.listAllowedGroups.all().map((g) => g.group_jid));
        for (const r of q.all.all()) {
            const n = r.day - today;
            if (n < 0) { q.delId.run(r.id); continue; }
            if (!INGATKAN.includes(n) || r.last_day === today || !allowed.has(r.group_jid)) continue;
            try {
                await getSock()?.sendMessage(r.group_jid, { text: `⏳ *HITUNG MUNDUR*\n\n${r.name}\n${sisa(n)}` });
                q.mark.run(today, r.id);
            } catch (e) {
                logger.warn({ err: e.message, g: r.group_jid }, 'Gagal kirim hitung mundur');
            }
        }
    } finally {
        running = false;
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => tick(getSock).catch((e) => logger.error({ err: e.message }, 'countdown')), 60_000);
    timer.unref();
}

module.exports = { cmdCountdown, start, tick };
