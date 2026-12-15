// Pengingat: .remind 10m minum obat  →  bot menyebut kamu di chat yang sama saat waktunya tiba
const { db } = require('./db');
const { normalizeJid, jidToNumber, formatDuration } = require('./helpers');
const logger = require('./logger');

db.exec(`CREATE TABLE IF NOT EXISTS reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    sender_raw TEXT NOT NULL,
    text TEXT NOT NULL,
    due_at INTEGER NOT NULL
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(due_at)');

const q = {
    add: db.prepare('INSERT INTO reminders (chat_jid, user_jid, sender_raw, text, due_at) VALUES (?, ?, ?, ?, ?)'),
    count: db.prepare('SELECT COUNT(*) AS c FROM reminders WHERE user_jid=?'),
    list: db.prepare('SELECT * FROM reminders WHERE user_jid=? ORDER BY due_at'),
    del: db.prepare('DELETE FROM reminders WHERE id=? AND user_jid=?'),
    due: db.prepare('SELECT * FROM reminders WHERE due_at<=? ORDER BY due_at LIMIT 20'),
    delId: db.prepare('DELETE FROM reminders WHERE id=?'),
};

const MAX_PER_USER = 10;
const MIN_MS = 10_000;
const MAX_MS = 30 * 86400_000;
const UNIT = { s: 1000, m: 60_000, j: 3600_000, h: 3600_000, d: 86400_000 };

// "10m", "1j30m", "2h", "1d" → milidetik (null kalau tidak valid)
function parseDuration(s) {
    const t = String(s || '').toLowerCase();
    if (!/^(\d+[smjhd])+$/.test(t)) return null;
    let ms = 0;
    for (const [, n, u] of t.matchAll(/(\d+)([smjhd])/g)) ms += Number(n) * UNIT[u];
    return Number.isSafeInteger(ms) ? ms : null;
}

async function cmdRemind(sock, msg, args, ctx) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'list') {
        const rows = q.list.all(jid);
        if (!rows.length) return sock.sendMessage(from, { text: '⏰ Kamu belum punya pengingat.' });
        const txt = rows.map((r) => `*#${r.id}* — ${formatDuration(r.due_at - Date.now())} lagi\n   ${r.text}`).join('\n');
        return sock.sendMessage(from, { text: `⏰ *PENGINGATMU*\n\n${txt}\n\nHapus: *.remind del [id]*` });
    }
    if (sub === 'del' || sub === 'hapus') {
        const id = Number(args[1]);
        const ok = Number.isInteger(id) && q.del.run(id, jid).changes > 0;
        return sock.sendMessage(from, { text: ok ? `🗑️ Pengingat #${id} dihapus.` : '❌ Pengingat tidak ditemukan (cek *.remind list*).' });
    }

    const ms = parseDuration(args[0]);
    const note = args.slice(1).join(' ').trim();
    if (!ms || !note) {
        return sock.sendMessage(from, { text: '❌ Format: *.remind [waktu] [pesan]*\nWaktu: 30s, 10m, 2j (jam), 1d, atau gabungan 1j30m.\nContoh: .remind 15m minum obat\nLainnya: *.remind list*, *.remind del [id]*' });
    }
    if (ms < MIN_MS || ms > MAX_MS) return sock.sendMessage(from, { text: '❌ Waktu minimal 10 detik dan maksimal 30 hari.' });
    if (note.length > 300) return sock.sendMessage(from, { text: '❌ Pesan maksimal 300 karakter.' });
    if (q.count.get(jid).c >= MAX_PER_USER) return sock.sendMessage(from, { text: `❌ Maksimal ${MAX_PER_USER} pengingat aktif per orang.` });

    const info = q.add.run(from, jid, sender, note, Date.now() + ms);
    await sock.sendMessage(from, { text: `✅ Oke, saya ingatkan *${formatDuration(ms)}* lagi.\n📝 ${note}\n🆔 #${info.lastInsertRowid}` }, { quoted: msg });
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(async () => {
        const sock = getSock();
        if (!sock) return; // belum terhubung: coba lagi di putaran berikutnya
        for (const r of q.due.all(Date.now())) {
            q.delId.run(r.id); // hapus dulu supaya tidak terkirim dobel
            const isGroup = r.chat_jid.endsWith('@g.us');
            const mention = isGroup ? `@${jidToNumber(r.sender_raw)} ` : '';
            try {
                await sock.sendMessage(r.chat_jid, { text: `⏰ *PENGINGAT*\n${mention}${r.text}`, mentions: isGroup ? [r.sender_raw] : [] });
            } catch (e) {
                logger.warn({ err: e.message, id: r.id }, 'Gagal kirim pengingat');
            }
        }
    }, 10_000);
    timer.unref();
}

module.exports = { cmdRemind, start, parseDuration };
