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
try { db.exec('ALTER TABLE scheduled_broadcasts ADD COLUMN repeat_ms INTEGER NOT NULL DEFAULT 0'); } catch {}

const q = {
    add: db.prepare('INSERT INTO scheduled_broadcasts (chat_jid, text, due_at, image, repeat_ms) VALUES (?, ?, ?, ?, ?)'),
    next: db.prepare('UPDATE scheduled_broadcasts SET due_at=? WHERE id=?'),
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
const DAY_MS = 86400_000;
const HARI = ['minggu', 'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu'];
const MAX_LATE_REPEAT_MS = 2 * 3600_000; // jadwal berulang: lewat 2 jam, tunggu giliran berikutnya
const labelUlang = (ms) => (ms === DAY_MS ? ' 🔁 harian' : ms ? ' 🔁 mingguan' : '');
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
    + '*.broadcast harian 07:00 Selamat pagi*\n'
    + '*.broadcast mingguan senin 07:00 Semangat!*\n'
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
        return reply('📋 *BROADCAST TERJADWAL*\n\n' + rows.map((r) => `*#${r.id}* — ${formatWaktu(r.due_at)}${labelUlang(r.repeat_ms)}\n${r.image ? '🖼️ ' : ''}${r.text.slice(0, 100)}`).join('\n\n'));
    }
    if ((sub === 'del' || sub === 'hapus') && args.length === 2 && /^\d+$/.test(args[1])) {
        const id = Number(args[1]);
        const ok = q.del.run(id).changes > 0;
        if (ok) q.delSent.run(id);
        return reply(ok ? `🗑️ Jadwal #${id} dihapus.` : '❌ Jadwal tidak ditemukan (cek *.broadcast list*).');
    }

    let repeat = 0, n, due;
    const hari = HARI.indexOf((args[1] || '').toLowerCase().replace("'", ''));
    if (sub === 'harian' && POLA_JAM.test(args[1] || '')) {
        [repeat, n, due] = [DAY_MS, 2, parseWaktu(null, args[1])];
    } else if (sub === 'mingguan' && hari >= 0 && POLA_JAM.test(args[2] || '')) {
        [repeat, n, due] = [7 * DAY_MS, 3, parseWaktu(null, args[2])];
        while (due !== null && new Date(due + OFFSET_MS).getUTCDay() !== hari) due += DAY_MS;
    } else if (POLA_TANGGAL.test(sub)) {
        [n, due] = [2, parseWaktu(args[0], args[1])];
    } else if (POLA_JAM.test(sub)) {
        [n, due] = [1, parseWaktu(null, args[0])];
    } else return false;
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
    const id = q.add.run(from, isi, due, image, repeat).lastInsertRowid;
    const total = stmts.listAllowedGroups.all().length;
    return reply(`✅ Dijadwalkan *#${id}*\n🕒 ${formatWaktu(due)}${labelUlang(repeat)}\n👥 ${total} grup whitelist saat ini${total ? '' : ' (tambahkan dulu dengan *.addgroup*)'}${image ? '\n🖼️ Dengan gambar' : ''}\n\n${isi}`);
}

// Dipakai dashboard
function addJob({ chat, text, waktu, repeat }, now = Date.now()) {
    const isi = String(text || '').trim();
    const ms = { '': 0, harian: DAY_MS, mingguan: 7 * DAY_MS }[repeat || ''];
    const due = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(waktu || '') ? Date.parse(`${waktu}:00+08:00`) : NaN;
    if (!isi || isi.length > MAX_TEXT) throw new Error(`Pesan wajib diisi (maks ${MAX_TEXT} karakter).`);
    if (ms === undefined) throw new Error('Pilihan pengulangan tidak valid.');
    if (!(due > now)) throw new Error('Waktu harus di masa depan.');
    if (q.list.all().length >= MAX_JOBS) throw new Error(`Maksimal ${MAX_JOBS} jadwal aktif.`);
    return q.add.run(chat, isi, due, null, ms).lastInsertRowid;
}
const listJobs = () => q.list.all().map((r) => ({ id: r.id, text: r.text, waktu: formatWaktu(r.due_at), ulang: r.repeat_ms === DAY_MS ? 'harian' : r.repeat_ms ? 'mingguan' : '', gambar: !!r.image }));
function removeJob(id) {
    const ok = q.del.run(id).changes > 0;
    if (ok) q.delSent.run(id);
    return ok;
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
            const basi = (opts.now ?? Date.now()) - job.due_at > (job.repeat_ms ? MAX_LATE_REPEAT_MS : MAX_LATE_MS);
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
            const gagal = groups.filter((g) => !sent.has(g)).length;
            q.delSent.run(job.id);
            if (job.repeat_ms) {
                let next = job.due_at + job.repeat_ms;
                while (next <= (opts.now ?? Date.now())) next += job.repeat_ms;
                q.next.run(next, job.id);
                for (const g of groups) tries.delete(`${job.id}:${g}`);
                // Laporan hanya kalau ada masalah, supaya owner tidak dibanjiri tiap hari
                if (basi || !gagal) continue;
            } else q.del.run(job.id);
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

module.exports = { handleJadwal, start, tick, parseWaktu, addJob, listJobs, removeJob };
