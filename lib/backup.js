// Backup database otomatis: tiap 24 jam bot mengirim salinan (gzip) ke chat owner.
// Hanya database (level, pengguna, pengaturan, dll). Sesi WhatsApp (auth_info_baileys) sengaja TIDAK ikut.
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { db } = require('./db');
const logger = require('./logger');

const DATA_DIR = process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const STATE_FILE = path.join(DATA_DIR, '.last_backup');
const INTERVAL_MS = 24 * 3600_000;
const KEEP_LOCAL = 3;
const MAX_SEND_BYTES = 95 * 1024 * 1024;

const stamp = () => new Date(Date.now() + 8 * 3600_000).toISOString().replace('T', '_').slice(0, 16).replace(':', '-');

// Salin database dengan aman (SQLite backup API, konsisten walau bot sedang menulis) lalu kompres
async function makeBackup() {
    const tmp = path.join(os.tmpdir(), `bot-backup-${process.pid}-${Date.now()}.db`);
    try {
        await db.backup(tmp);
        const gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 9 });
        return { buffer: gz, fileName: `bot-backup-${stamp()}.db.gz` };
    } finally {
        try { fs.unlinkSync(tmp); } catch {}
    }
}

function keepLocal(buffer, fileName) {
    try {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
        fs.writeFileSync(path.join(BACKUP_DIR, fileName), buffer);
        const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db.gz')).sort();
        for (const f of files.slice(0, Math.max(0, files.length - KEEP_LOCAL))) fs.unlinkSync(path.join(BACKUP_DIR, f));
    } catch (e) {
        logger.warn({ err: e.message }, 'Simpan backup lokal gagal');
    }
}

function ownerJids(botConfig) {
    const nums = new Set();
    const add = (n) => { const d = String(n || '').replace(/\D/g, ''); if (d) nums.add(d); };
    add(botConfig?.owner?.number);
    for (const n of botConfig?.owner?.multi || []) add(n);
    return [...nums].map((n) => `${n}@s.whatsapp.net`);
}

// Buat backup lalu kirim ke semua owner. Mengembalikan jumlah owner yang menerima.
async function sendBackup(sock, botConfig, caption) {
    const { buffer, fileName } = await makeBackup();
    keepLocal(buffer, fileName);
    if (buffer.length > MAX_SEND_BYTES) throw new Error(`Backup terlalu besar untuk dikirim (${(buffer.length / 1048576).toFixed(1)} MB). Salinan tersimpan di data/backups.`);
    let sent = 0;
    for (const jid of ownerJids(botConfig)) {
        try {
            await sock.sendMessage(jid, {
                document: buffer, fileName, mimetype: 'application/gzip',
                caption: `${caption}\n📦 ${(buffer.length / 1024).toFixed(0)} KB\nPulihkan: matikan bot, ekstrak file ini jadi data/bot.db, hapus bot.db-wal & bot.db-shm kalau ada, lalu nyalakan lagi.`,
            });
            sent++;
        } catch (e) {
            logger.warn({ err: e.message, jid }, 'Gagal kirim backup ke owner');
        }
    }
    return sent;
}

const readLast = () => { try { return Number(fs.readFileSync(STATE_FILE, 'utf8')) || 0; } catch { return 0; } };
const writeLast = (t) => { try { fs.writeFileSync(STATE_FILE, String(t)); } catch {} };

let timer = null;
let lastFail = 0;
const RETRY_AFTER_FAIL_MS = 6 * 3600_000; // gagal kirim: coba lagi 6 jam kemudian, bukan tiap 30 menit
function start(getSock, getConfig) {
    if (timer) return;
    const tick = async () => {
        const sock = getSock();
        if (!sock || Date.now() - readLast() < INTERVAL_MS || Date.now() - lastFail < RETRY_AFTER_FAIL_MS) return;
        try {
            const n = await sendBackup(sock, getConfig(), '💾 Backup otomatis harian');
            if (n > 0) writeLast(Date.now()); else lastFail = Date.now();
        } catch (e) {
            lastFail = Date.now();
            logger.error({ err: e.message }, 'Backup otomatis gagal');
        }
    };
    timer = setInterval(tick, 30 * 60_000); // cek tiap 30 menit
    timer.unref();
    setTimeout(tick, 3 * 60_000).unref();    // cek sekali tak lama setelah bot menyala
}

async function cmdBackup(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    try {
        await sock.sendMessage(from, { text: '💾 Membuat backup...' });
        const n = await sendBackup(sock, botConfig, '💾 Backup manual');
        if (n > 0) writeLast(Date.now());
        await sock.sendMessage(from, { text: n > 0 ? `✅ Backup dikirim ke ${n} chat owner (cek chat pribadi bot).` : '⚠️ Backup dibuat di data/backups tapi gagal dikirim ke owner.' });
    } catch (e) {
        logger.error({ err: e.message }, 'Backup manual gagal');
        await sock.sendMessage(from, { text: `❌ Backup gagal: ${e.message}` });
    }
}

module.exports = { start, cmdBackup, makeBackup, sendBackup, ownerJids };
