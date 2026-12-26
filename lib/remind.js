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

// Kolom tambahan untuk pengingat berulang ('harian' / 'mingguan'); database lama ikut dimigrasi
if (!db.prepare('PRAGMA table_info(reminders)').all().some((c) => c.name === 'repeat')) {
    db.exec('ALTER TABLE reminders ADD COLUMN repeat TEXT');
}

const q = {
    add: db.prepare('INSERT INTO reminders (chat_jid, user_jid, sender_raw, text, due_at, repeat) VALUES (?, ?, ?, ?, ?, ?)'),
    count: db.prepare('SELECT COUNT(*) AS c FROM reminders WHERE user_jid=?'),
    list: db.prepare('SELECT * FROM reminders WHERE user_jid=? ORDER BY due_at'),
    del: db.prepare('DELETE FROM reminders WHERE id=? AND user_jid=?'),
    due: db.prepare('SELECT * FROM reminders WHERE due_at<=? ORDER BY due_at LIMIT 20'),
    byId: db.prepare('SELECT * FROM reminders WHERE id=?'),
    repeating: db.prepare('SELECT * FROM reminders WHERE chat_jid=? AND repeat IS NOT NULL ORDER BY due_at'),
    move: db.prepare('UPDATE reminders SET due_at=? WHERE id=?'),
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

const TZ_MS = 8 * 3600_000; // WITA
const HARI = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
const PERIOD = { harian: 86400_000, mingguan: 7 * 86400_000 };
const HHMM = /^([01]?\d|2[0-3])[:.]([0-5]\d)$/;

// Waktu kirim berikutnya (setelah `now`) untuk jam WITA tertentu; `day` diisi untuk jadwal mingguan
function nextTime(hhmm, day, now = Date.now()) {
    const m = HHMM.exec(hhmm || '');
    if (!m) return null;
    const d = new Date(now + TZ_MS);
    d.setUTCHours(Number(m[1]), Number(m[2]), 0, 0);
    if (day !== undefined) d.setUTCDate(d.getUTCDate() + ((day - d.getUTCDay() + 7) % 7));
    let t = d.getTime() - TZ_MS;
    if (t <= now) t += day === undefined ? PERIOD.harian : PERIOD.mingguan;
    return t;
}

const jadwal = (r) => {
    const d = new Date(r.due_at + TZ_MS);
    const jam = d.toISOString().slice(11, 16);
    return r.repeat === 'harian' ? `tiap hari ${jam} WITA` : `tiap ${HARI[d.getUTCDay()]} ${jam} WITA`;
};

async function cmdRemind(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'list') {
        const rows = q.list.all(jid);
        if (!rows.length) return sock.sendMessage(from, { text: '⏰ Kamu belum punya pengingat.' });
        const txt = rows.map((r) => `*#${r.id}* — ${r.repeat ? jadwal(r) : `${formatDuration(r.due_at - Date.now())} lagi`}\n   ${r.text}`).join('\n');
        return sock.sendMessage(from, { text: `⏰ *PENGINGATMU*\n\n${txt}\n\nHapus: *.remind del [id]*` });
    }
    if (sub === 'del' || sub === 'hapus') {
        const id = Number(args[1]);
        let ok = Number.isInteger(id) && q.del.run(id, jid).changes > 0;
        // Admin grup boleh menghapus jadwal berulang milik siapa pun di grupnya
        const row = !ok && Number.isInteger(id) ? q.byId.get(id) : null;
        if (row?.repeat && row.chat_jid === from && from.endsWith('@g.us')) {
            if (!(await require('./guard').requireAdmin(sock, msg, botConfig))) return;
            ok = q.delId.run(id).changes > 0;
        }
        return sock.sendMessage(from, { text: ok ? `🗑️ Pengingat #${id} dihapus.` : '❌ Pengingat tidak ditemukan (cek *.remind list*).' });
    }

    if (sub === 'grup') {
        const rows = q.repeating.all(from);
        const txt = rows.map((r) => `*#${r.id}* — ${jadwal(r)}\n   ${r.text}`).join('\n');
        return sock.sendMessage(from, { text: rows.length ? `🔁 *JADWAL BERULANG DI SINI*\n\n${txt}` : '🔁 Belum ada jadwal berulang di chat ini.' });
    }
    if (sub === 'harian' || sub === 'mingguan') {
        // Di grup hanya admin, supaya tidak dipakai untuk spam
        if (from.endsWith('@g.us') && !(await require('./guard').requireAdmin(sock, msg, botConfig))) return;
        const day = sub === 'mingguan' ? HARI.indexOf(String(args[1] || '').toLowerCase().replace("'", '')) : undefined;
        const at = day === -1 ? null : nextTime(args[sub === 'mingguan' ? 2 : 1], day);
        const text = args.slice(sub === 'mingguan' ? 3 : 2).join(' ').trim();
        if (!at || !text) return sock.sendMessage(from, { text: '❌ Format:\n*.remind harian 07:00 [pesan]*\n*.remind mingguan senin 07:00 [pesan]*\nJam memakai WITA.' });
        if (text.length > 300) return sock.sendMessage(from, { text: '❌ Pesan maksimal 300 karakter.' });
        if (q.count.get(jid).c >= MAX_PER_USER) return sock.sendMessage(from, { text: `❌ Maksimal ${MAX_PER_USER} pengingat aktif per orang.` });
        const info = q.add.run(from, jid, sender, text, at, sub);
        return sock.sendMessage(from, { text: `✅ Jadwal disimpan: *${jadwal({ due_at: at, repeat: sub })}*\n📝 ${text}\n🆔 #${info.lastInsertRowid}` }, { quoted: msg });
    }

    const ms = parseDuration(args[0]);
    const note = args.slice(1).join(' ').trim();
    if (!ms || !note) {
        return sock.sendMessage(from, { text: '❌ Format: *.remind [waktu] [pesan]*\nWaktu: 30s, 10m, 2j (jam), 1d, atau gabungan 1j30m.\nContoh: .remind 15m minum obat\nBerulang: .remind harian 07:00 [pesan], .remind mingguan senin 07:00 [pesan]\nLainnya: *.remind list*, *.remind grup*, *.remind del [id]*' });
    }
    if (ms < MIN_MS || ms > MAX_MS) return sock.sendMessage(from, { text: '❌ Waktu minimal 10 detik dan maksimal 30 hari.' });
    if (note.length > 300) return sock.sendMessage(from, { text: '❌ Pesan maksimal 300 karakter.' });
    if (q.count.get(jid).c >= MAX_PER_USER) return sock.sendMessage(from, { text: `❌ Maksimal ${MAX_PER_USER} pengingat aktif per orang.` });

    const info = q.add.run(from, jid, sender, note, Date.now() + ms, null);
    await sock.sendMessage(from, { text: `✅ Oke, saya ingatkan *${formatDuration(ms)}* lagi.\n📝 ${note}\n🆔 #${info.lastInsertRowid}` }, { quoted: msg });
}

async function tick(sock, now = Date.now()) {
    for (const r of q.due.all(now)) {
        // Majukan / hapus dulu supaya tidak terkirim dobel. Jadwal yang terlewat saat bot mati tidak dikirim beruntun.
        const period = PERIOD[r.repeat];
        if (period) q.move.run(r.due_at + period * (Math.floor((now - r.due_at) / period) + 1), r.id);
        else q.delId.run(r.id);
        const isGroup = r.chat_jid.endsWith('@g.us');
        if (period && isGroup && !require('./groupLock').isWhitelisted(r.chat_jid)) continue;
        // Pengingat sekali jalan menyebut pembuatnya; jadwal berulang adalah pengumuman tanpa mention
        const tag = isGroup && !period;
        const mention = tag ? `@${jidToNumber(r.sender_raw)} ` : '';
        try {
            await sock.sendMessage(r.chat_jid, { text: `⏰ *PENGINGAT*\n${mention}${r.text}`, mentions: tag ? [r.sender_raw] : [] });
        } catch (e) {
            logger.warn({ err: e.message, id: r.id }, 'Gagal kirim pengingat');
        }
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => {
        const sock = getSock();
        if (sock) tick(sock).catch((e) => logger.error({ err: e.message }, 'remind tick')); // belum terhubung: coba lagi nanti
    }, 10_000);
    timer.unref();
}

module.exports = { cmdRemind, start, tick, nextTime, parseDuration };
