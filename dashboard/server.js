require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os'); // <-- Ini untuk /api/health/memory
const { readConfig, writeConfig } = require('../lib/config');

const app = express();
const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.DASHBOARD_PASSWORD || '';
// Tanpa password, dashboard hanya bisa dibuka dari perangkat ini sendiri.
const HOST = PASSWORD ? (process.env.DASHBOARD_HOST || '0.0.0.0') : '127.0.0.1';
const ROOT = __dirname;
const PROJECT_ROOT = path.join(__dirname, '..');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const STATUS_FILE = path.join(PROJECT_ROOT, 'bot-status.json');
const UPLOAD_TYPES = ['pp', 'banner-welcome', 'banner-goodbye'];
const IMAGE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

// Import Database untuk /api/stats dan /api/logs
const { stmts, db } = require('../lib/db'); // <-- Ini untuk /api/logs
const roles = require('../lib/roles');
const groupLock = require('../lib/groupLock');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

readConfig(); // membuat config.json default bila belum ada

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    // Nama file dibuat server sendiri (type sudah divalidasi, ekstensi dari mimetype).
    filename: (req, file, cb) => cb(null, `${req.params.type}-${Date.now()}${IMAGE_EXT[file.mimetype]}`)
});
const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const ok = UPLOAD_TYPES.includes(req.params.type) && !!IMAGE_EXT[file.mimetype];
        cb(ok ? null : new Error('Hanya gambar JPG/PNG/WEBP untuk pp atau banner.'), ok);
    }
});

const digest = (v) => crypto.createHash('sha256').update(v).digest();

app.use((req, res, next) => {
    if (PASSWORD) {
        const [scheme, encoded] = (req.headers.authorization || '').split(' ');
        const decoded = scheme === 'Basic' ? Buffer.from(encoded || '', 'base64').toString() : '';
        const given = decoded.slice(decoded.indexOf(':') + 1);
        if (!decoded || !crypto.timingSafeEqual(digest(given), digest(PASSWORD))) {
            res.set('WWW-Authenticate', 'Basic realm="RielBot Dashboard"');
            return res.status(401).send('Butuh password dashboard.');
        }
    }
    // Tolak permintaan ubah-data yang datang dari situs lain (CSRF).
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin) {
        let host = null;
        try { host = new URL(origin).host; } catch {}
        if (host !== req.headers.host) return res.status(403).json({ error: 'Origin ditolak' });
    }
    next();
});

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR));

// ==========================================
// API ROUTES
// ==========================================

// API key tidak pernah dikirim ke browser.
const publicConfig = (cfg) => ({ ...cfg, ai: { ...cfg.ai, apiKey: '' } });

app.get('/api/config', (req, res) => {
    try { res.json(publicConfig(readConfig())); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

// Hanya kolom yang memang diatur dari dashboard; sisanya tidak disentuh.
app.post('/api/config', (req, res) => {
    try {
        const cfg = readConfig();
        const { bot = {}, features = {}, welcome = {} } = req.body || {};

        for (const key of ['name', 'prefix', 'description']) {
            if (typeof bot[key] === 'string') cfg.bot[key] = bot[key].trim().slice(0, key === 'description' ? 500 : 50);
        }
        if (!cfg.bot.prefix || /\s/.test(cfg.bot.prefix) || cfg.bot.prefix.length > 3) {
            return res.status(400).json({ error: 'Prefix harus 1-3 karakter tanpa spasi' });
        }
        for (const key of Object.keys(cfg.features)) {
            if (typeof features[key] !== 'boolean') continue;
            cfg.features[key] = features[key];
            if (key === 'antilink' || key === 'antispam') cfg.moderation[key] = features[key];
        }
        if (typeof welcome.text === 'string') cfg.welcome.text = welcome.text.slice(0, 1000);

        writeConfig(cfg);
        res.json({ status: 'ok', config: publicConfig(cfg) });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/upload/:type', upload.single('image'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file' });
    const relPath = `/uploads/${req.file.filename}`;
    const cfg = readConfig();
    if (req.params.type === 'pp') cfg.bot.pp = relPath;
    if (req.params.type === 'banner-welcome') cfg.welcome.banner = relPath;
    if (req.params.type === 'banner-goodbye') cfg.goodbye.banner = relPath;
    writeConfig(cfg);
    res.json({ status: 'ok', path: relPath });
});

// Bot menulis heartbeat tiap 10 detik; kalau lebih dari 30 detik diam, dianggap offline.
function readBotStatus() {
    try {
        const s = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
        const alive = Date.now() - s.updatedAt < 30_000;
        const connected = alive && s.connected === true;
        return {
            connected,
            uptime: connected ? Math.floor((Date.now() - s.connectedAt) / 1000) : 0,
            memory: alive ? s.memory : null
        };
    } catch {
        return { connected: false, uptime: 0, memory: null };
    }
}

app.get('/api/status', (req, res) => {
    const { connected, uptime } = readBotStatus();
    res.json({ connected, uptime });
});

// STATS (Untuk halaman Dashboard)
app.get('/api/stats', (req, res) => {
    try {
        const totalMsg = db.prepare('SELECT SUM(message_count) as c FROM users').get();
        const totalGrp = db.prepare('SELECT COUNT(*) as c FROM allowed_groups').get();
        res.json({ totalMessages: totalMsg?.c || 0, totalGroups: totalGrp?.c || 0 });
    } catch (e) { res.json({ totalMessages: 0, totalGroups: 0 }); }
});

// LOGS (Untuk halaman Log Aktivitas)
app.get('/api/logs', (req, res) => {
    try {
        const logs = db.prepare('SELECT command, count, last_used FROM command_stats ORDER BY last_used DESC LIMIT 20').all();
        res.json(logs.map(l => ({
            command: l.command,
            count: l.count,
            time: l.last_used ? new Date(l.last_used).toLocaleString('id-ID') : '-'
        })));
    } catch (e) { res.json([]); }
});

// MEMORY (Untuk halaman Pengaturan Server)
app.get('/api/health/memory', (req, res) => {
    const bot = readBotStatus().memory; // memori proses bot, bukan proses dashboard
    res.json({
        rss: bot?.rss || 0,
        heap: bot?.heap || 0,
        system: {
            total: Math.round(os.totalmem() / 1024 / 1024),
            free: Math.round(os.freemem() / 1024 / 1024)
        }
    });
});

// ROLES & GROUPS
app.get('/api/roles', (req, res) => {
    const cfg = readConfig();
    res.json({ primary: { number: cfg.owner.number }, coowners: roles.listCoowners().map(r => ({ number: r.user_jid.split('@')[0] })) });
});
const isNumber = (v) => typeof v === 'string' && /^\d{8,15}$/.test(v);
const isGroupJid = (v) => typeof v === 'string' && /^[\d-]{5,40}@g\.us$/.test(v);

app.post('/api/roles/promote', (req, res) => {
    if (!isNumber(req.body.number)) return res.status(400).json({ error: 'Nomor harus 8-15 digit, contoh 628xxx' });
    try { roles.setCoowner(`${req.body.number}@s.whatsapp.net`, null); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/roles/demote', (req, res) => {
    const number = String(req.body.number || '');
    if (!/^\d+$/.test(number)) return res.status(400).json({ error: 'Nomor tidak valid' });
    try {
        roles.removeCoowner(`${number}@s.whatsapp.net`);
        roles.removeCoowner(`${number}@lid`);
        res.json({ status: 'ok' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/groups', (req, res) => {
    res.json({ groups: groupLock.listWhitelist(), total: groupLock.countWhitelist(), lockAction: readConfig().security?.lockAction || 'ignore' });
});
app.post('/api/groups/add', (req, res) => {
    if (!isGroupJid(req.body.jid)) return res.status(400).json({ error: 'JID grup tidak valid' });
    try { groupLock.addToWhitelist(req.body.jid, req.body.name, 'dashboard'); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/remove', (req, res) => {
    try { groupLock.removeFromWhitelist(req.body.jid); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/lock-action', (req, res) => {
    if (!['leave', 'ignore', 'notify'].includes(req.body.action)) return res.status(400).json({ error: 'Aksi tidak valid' });
    try {
        const cfg = readConfig();
        cfg.security.lockAction = req.body.action;
        writeConfig(cfg);
        res.json({ status: 'ok' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// Error upload (dan lainnya) dibalas sebagai JSON, bukan halaman stack trace.
app.use((err, req, res, next) => res.status(err.status || 400).json({ error: err.message }));

app.listen(PORT, HOST, () => {
    console.log(`\n🖥️  Dashboard berjalan di: http://localhost:${PORT}`);
    if (!PASSWORD) console.log('🔒 Hanya bisa diakses dari perangkat ini. Untuk akses dari luar, isi DASHBOARD_PASSWORD di .env\n');
});
