// .restore (owner): pulihkan database dari file backup. Langkah: validasi file -> konfirmasi -> restart.
// File baru diterapkan oleh lib/restoreBoot.js saat bot menyala, dan data lama disimpan di data/backups.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const Database = require('better-sqlite3');
const { db } = require('./db');
const { normalizeJid, formatNumber } = require('./helpers');
const logger = require('./logger');

const DATA_DIR = process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data');
const STAGED = path.join(DATA_DIR, 'restore.staged');
const PENDING = path.join(DATA_DIR, 'restore.pending');
const MAX_BYTES = 100 * 1024 * 1024;
const CONFIRM_MS = 60_000;
const REQUIRED = ['economy', 'users', 'kv'];
const pending = new Map(); // owner -> { expires, stats }

// Periksa isi file: gzip/SQLite, integrity_check, dan tabel wajib. Tidak menyentuh database yang sedang berjalan.
function validateBackup(buf) {
    let raw = buf;
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
        try { raw = zlib.gunzipSync(buf, { maxOutputLength: MAX_BYTES * 3 }); } catch { return { ok: false, error: 'File gzip rusak atau terlalu besar.' }; }
    }
    if (raw.length < 100 || raw.slice(0, 15).toString() !== 'SQLite format 3') return { ok: false, error: 'Bukan file database SQLite.' };
    const tmp = path.join(os.tmpdir(), `restore-check-${process.pid}-${Date.now()}.db`);
    let chk;
    try {
        fs.writeFileSync(tmp, raw);
        chk = new Database(tmp, { fileMustExist: true });
        const ic = chk.pragma('integrity_check', { simple: true });
        if (ic !== 'ok') return { ok: false, error: `Database rusak (integrity_check: ${ic}).` };
        const tables = new Set(chk.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name));
        const missing = REQUIRED.filter((t) => !tables.has(t));
        if (missing.length) return { ok: false, error: `Bukan database bot ini (tabel tidak ada: ${missing.join(', ')}).` };
        const count = (t) => (tables.has(t) ? chk.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get().c : 0);
        return { ok: true, raw, stats: { users: count('users'), economy: count('economy'), pets: count('pets'), inventory: count('inventory') } };
    } catch (e) {
        return { ok: false, error: `Gagal membaca database: ${e.message}` };
    } finally {
        try { chk && chk.close(); } catch {}
        for (const ext of ['', '-wal', '-shm']) { try { fs.unlinkSync(tmp + ext); } catch {} }
    }
}

// Cari dokumen: pesan ini sendiri (file dikirim dengan caption .restore) atau pesan yang di-reply
function findDocument(msg) {
    const own = msg.message?.documentMessage;
    if (own) return { doc: own, target: msg };
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const q = info?.quotedMessage;
    const doc = q?.documentMessage || q?.documentWithCaptionMessage?.message?.documentMessage;
    if (!doc) return null;
    return { doc, target: { key: { remoteJid: msg.key.remoteJid, id: info.stanzaId, participant: info.participant, fromMe: false }, message: { documentMessage: doc } } };
}

async function cmdRestore(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const owner = normalizeJid(msg.key.participant || msg.key.remoteJid);
    const say = (text) => sock.sendMessage(from, { text });
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'batal') {
        pending.delete(owner);
        try { fs.unlinkSync(STAGED); } catch {}
        return say('✅ Restore dibatalkan.');
    }

    if (sub === 'ya') {
        const p = pending.get(owner);
        if (!p || p.expires < Date.now() || !fs.existsSync(STAGED)) {
            pending.delete(owner);
            return say('❌ Tidak ada restore yang menunggu konfirmasi (atau sudah lewat 60 detik). Kirim ulang file backup dengan caption *.restore*.');
        }
        try {
            db.pragma('wal_checkpoint(TRUNCATE)'); // pastikan bot.db lengkap sebelum disimpan sebagai data lama
            fs.renameSync(STAGED, PENDING);
        } catch (e) {
            logger.error({ err: e.message }, 'Restore gagal disiapkan');
            return say(`❌ Gagal menyiapkan restore: ${e.message}`);
        }
        pending.delete(owner);
        const supervised = !!process.send;
        await say(`♻️ Restore disiapkan. Bot restart sekarang...\n${supervised ? 'Data lama disimpan di data/backups (pre-restore-*.db).' : '⚠️ Bot tidak berjalan lewat supervisor: nyalakan ulang manual (npm start). Restore diterapkan saat bot menyala.'}`);
        const exit = opts.exit || (() => { try { db.close(); } catch {} process.exit(0); });
        setTimeout(exit, opts.delay ?? 1500);
        return;
    }

    const found = findDocument(msg);
    if (!found) {
        return say('♻️ *RESTORE DATABASE*\n\nKirim file backup (.db.gz / .db) dengan caption *.restore*, atau reply file backup dengan *.restore*.\nSetelah dicek, ketik *.restore ya* untuk menerapkan. Batalkan dengan *.restore batal*.');
    }
    const size = Number(found.doc.fileLength || 0);
    if (size > MAX_BYTES) return say('❌ File terlalu besar (maks 100 MB).');

    let buf;
    try { buf = await sock.downloadMediaMessage(found.target); } catch (e) { return say(`❌ Gagal mengunduh file: ${e.message}`); }
    if (!buf?.length || buf.length > MAX_BYTES) return say('❌ File kosong atau terlalu besar.');

    const res = validateBackup(buf);
    if (!res.ok) return say(`❌ Backup ditolak: ${res.error}\nData bot tidak diubah.`);

    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(STAGED, res.raw);
    pending.set(owner, { expires: Date.now() + CONFIRM_MS, stats: res.stats });
    const s = res.stats;
    await say(`✅ File backup valid.\n\n👥 Pengguna: *${formatNumber(s.users)}*\n💰 Akun ekonomi: *${formatNumber(s.economy)}*\n🐾 Pet: *${formatNumber(s.pets)}*\n🎒 Baris inventory: *${formatNumber(s.inventory)}*\n\n⚠️ Ini akan *mengganti semua data sekarang* (disimpan dulu sebagai pre-restore di data/backups) lalu bot restart.\nKetik *.restore ya* dalam 60 detik untuk melanjutkan, atau *.restore batal*.`);
}

module.exports = { cmdRestore, validateBackup, findDocument, STAGED, PENDING };
