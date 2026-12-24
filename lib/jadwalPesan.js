// Pesan terjadwal ke semua grup whitelist: .broadcast 25-12-2026 00:00 Selamat Natal!
const { db, stmts } = require('./db');
const { sleep } = require('./helpers');
const logger = require('./logger');

db.exec(`
CREATE TABLE IF NOT EXISTS scheduled_broadcasts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_jid TEXT NOT NULL,
    text TEXT NOT NULL,
    due_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduled_broadcast_sent (
    job_id INTEGER NOT NULL,
    group_jid TEXT NOT NULL,
    PRIMARY KEY (job_id, group_jid)
);`);
// Kolom gambar ditambahkan belakangan; abaikan kalau sudah ada
try { db.exec('ALTER TABLE scheduled_broadcasts ADD COLUMN image BLOB'); } catch {}

const q = {
    add: db.prepare('INSERT INTO scheduled_broadcasts (chat_jid, text, due_at, image) VALUES (?, ?, ?, ?)'),
    list: db.prepare('SELECT * FROM scheduled_broadcasts ORDER BY due_at'),
    get: db.prepare('SELECT * FROM scheduled_broadcasts WHERE id=?'),
    due: db.prepare('SELECT * FROM scheduled_broadcasts WHERE due_at<=? ORDER BY due_at'),
    del: db.prepare('DELETE FROM scheduled_broadcasts WHERE id=?'),
    sent: db.prepare('SELECT group_jid FROM scheduled_broadcast_sent WHERE job_id=?'),
    markSent: db.prepare('INSERT OR IGNORE INTO scheduled_broadcast_sent (job_id, group_jid) VALUES (?, ?)'),
    delSent: db.prepare('DELETE FROM scheduled_broadcast_sent WHERE job_id=?'),
};

const OFFSET_MS = 8 * 3600_000; // WITA (UTC+8)
const MAX_LATE_MS = 24 * 3600_000; // bot mati lebih lama dari ini: pesan basi, tidak dikirim
const MAX_TEXT = 4000;
const MAX_JOBS = 20;
const MAX_TRIES = 3;
const GAP_MS = 5000; // jeda antar grup (+ acak) supaya tidak dianggap spam

const formatWaktu = (ms) => {
    const d = new Date(ms + OFFSET_MS);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getUTCDate())}-${p(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} WITA`;
};

// "25-12-2026", "00:00" → epoch ms. Tanpa tanggal: jam tersebut yang terdekat berikutnya.
function parseWaktu(tanggal, jam, now = Date.now()) {
    const t = /^(\d{1,2})[:.](\d{2})$/.exec(jam || '');
    if (!t) return null;
    const [h, m] = [Number(t[1]), Number(t[2])];
    if (h > 23 || m > 59) return null;
    const today = new Date(now + OFFSET_MS);
    let [y, mo, d] = [today.getUTCFullYear(), today.getUTCMonth() + 1, today.getUTCDate()];
    if (tanggal) {
        const x = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(tanggal);
        if (!x) return null;
        [d, mo, y] = [Number(x[1]), Number(x[2]), Number(x[3])];
    }
    const utc = Date.UTC(y, mo - 1, d, h, m);
    const cek = new Date(utc);
    if (cek.getUTCDate() !== d || cek.getUTCMonth() !== mo - 1) return null; // mis. 31-02
    let due = utc - OFFSET_MS;
    if (!tanggal && due <= now) due += 86400_000;
    return due;
}

const HELP = '⏰ *BROADCAST TERJADWAL*\n\n'
    + '*.broadcast 25-12-2026 00:00 Selamat Natal!*\n'
    + '*.broadcast 07:00 Selamat pagi* (jam terdekat)\n'
    + '*.broadcast list*\n*.broadcast del [id]*\n\nJam memakai WITA.';

const POLA_TANGGAL = /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/;
const POLA_JAM = /^\d{1,2}[:.]\d{2}$/;

// Menangani list, hapus, dan jadwal. false = bukan urusan jadwal (kirim sekarang).
async function handleJadwal(sock, msg, args, text, quoted, getImage) {
    const from = msg.key.remoteJid;
    const reply = async (t) => { await sock.sendMessage(from, { text: t }); return true; };
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'list' && args.length === 1) {
        const rows = q.list.all();
        if (!rows.length) return reply('📋 Belum ada broadcast terjadwal.');
        return reply('📋 *BROADCAST TERJADWAL*\n\n' + rows.map((r) => `*#${r.id}* — ${formatWaktu(r.due_at)}\n${r.image ? '🖼️ ' : ''}${r.text.slice(0, 100)}`).join('\n\n'));
    }
    if ((sub === 'del' || sub === 'hapus') && args.length === 2 && /^\d+$/.test(args[1])) {
        const id = Number(args[1]);
        const ok = q.del.run(id).changes > 0;
        if (ok) q.delSent.run(id);
        return reply(ok ? `🗑️ Jadwal #${id} dihapus.` : '❌ Jadwal tidak ditemukan (cek *.broadcast list*).');
    }

    const pakaiTanggal = POLA_TANGGAL.test(sub);
    const n = pakaiTanggal ? 2 : 1;
    if (!pakaiTanggal && !POLA_JAM.test(sub)) return false;
    const due = parseWaktu(pakaiTanggal ? args[0] : null, args[n - 1]);
    // Buang token waktu dari depan, baris baru di pesan tetap utuh
    const isi = text.replace(new RegExp(`^(?:\\S+(?:\\s+|$)){${n}}`), '').trim() || quoted.trim();
    if (due === null || (!isi && !getImage)) return reply(HELP);
    if (due <= Date.now()) return reply('❌ Waktu itu sudah lewat.');
    if (isi.length > MAX_TEXT) return reply(`❌ Pesan terlalu panjang (maks ${MAX_TEXT} karakter).`);
    if (q.list.all().length >= MAX_JOBS) return reply(`❌ Maksimal ${MAX_JOBS} jadwal aktif.`);

    // Gambar diunduh sekarang: tautan media WhatsApp bisa kedaluwarsa sebelum jam kirim
    let image = null;
    if (getImage) {
        try { image = await getImage(); } catch (e) { logger.warn({ err: e.message }, 'Gagal unduh gambar'); }
        if (!image) return reply('❌ Gambar gagal diunduh, jadwal dibatalkan. Kirim ulang gambarnya lalu reply lagi.');
    }
    const id = q.add.run(from, isi, due, image).lastInsertRowid;
    const total = stmts.listAllowedGroups.all().length;
    return reply(`✅ Dijadwalkan *#${id}*\n🕒 ${formatWaktu(due)}\n👥 ${total} grup whitelist saat ini${total ? '' : ' (tambahkan dulu dengan *.addgroup*)'}${image ? '\n🖼️ Dengan gambar' : ''}\n\n${isi}`);
}

let running = false;
const tries = new Map(); // "idJadwal:jidGrup" -> jumlah gagal

async function tick(getSock, opts = {}) {
    if (running) return;
    running = true;
    try {
        for (const job of q.due.all(opts.now ?? Date.now())) {
            if (!getSock()) return;
            const sent = new Set(q.sent.all(job.id).map((r) => r.group_jid));
            const basi = (opts.now ?? Date.now()) - job.due_at > MAX_LATE_MS;
            const groups = stmts.listAllowedGroups.all().map((g) => g.group_jid);
            let pending = 0;

            for (const g of basi ? [] : groups) {
                const key = `${job.id}:${g}`;
                if (sent.has(g) || (tries.get(key) || 0) >= MAX_TRIES) continue;
                const sock = getSock();
                if (!sock || !q.get.get(job.id)) { pending++; break; } // putus koneksi / jadwal dihapus
                try {
                    await sock.sendMessage(g, job.image ? { image: job.image, caption: job.text } : { text: job.text });
                    q.markSent.run(job.id, g);
                    sent.add(g);
                } catch (e) {
                    tries.set(key, (tries.get(key) || 0) + 1);
                    if (tries.get(key) < MAX_TRIES) pending++;
                    logger.warn({ err: e.message, g, id: job.id }, 'Gagal kirim pesan terjadwal');
                }
                await (opts.sleep || sleep)(GAP_MS + Math.random() * GAP_MS);
            }

            if (pending || !q.get.get(job.id)) continue;
            q.del.run(job.id);
            q.delSent.run(job.id);
            const gagal = groups.filter((g) => !sent.has(g)).length;
            const laporan = basi
                ? `⚠️ Jadwal #${job.id} (${formatWaktu(job.due_at)}) terlambat lebih dari 24 jam, tidak dikirim.`
                : `✅ Jadwal #${job.id} selesai: *${sent.size}* terkirim${gagal ? `, *${gagal}* gagal` : ''}.`;
            await getSock()?.sendMessage(job.chat_jid, { text: laporan }).catch(() => {});
        }
    } finally {
        running = false;
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => tick(getSock).catch((e) => logger.error({ err: e.message }, 'jadwalpesan')), 10_000);
    timer.unref();
}

module.exports = { handleJadwal, start, tick, parseWaktu };
