require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const os = require('os'); // <-- Ini untuk /api/health/memory
const logger = require('../lib/logger');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PROJECT_ROOT = path.join(__dirname, '..');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const STATUS_FILE = path.join(PROJECT_ROOT, 'bot-status.json');

// Import Database untuk /api/stats dan /api/logs
const { stmts, db } = require('../lib/db'); // <-- Ini untuk /api/logs
const roles = require('../lib/roles');
const groupLock = require('../lib/groupLock');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DEFAULT_CONFIG = {
    owner: { number: process.env.OWNER_NUMBER || '', name: 'Owner' },
    bot: { name: 'Bot WA', prefix: '.', pp: '' },
    features: { ai: true, moderation: true, welcome: true, goodbye: true, sticker: true, antilink: true, antispam: true, afk: true, spotify: false, economy: true },
    moderation: { maxWarnings: 3, antilink: true, antispam: true },
    welcome: { text: 'Selamat datang @user di *@group*! 🎉', banner: '' },
    goodbye: { text: 'Sampai jumpa @user 👋', banner: '' },
    ai: { provider: 'gemini', apiKey: '', model: '' },
    security: { lockAction: process.env.LOCK_ACTION || 'ignore' }
};

if (!fs.existsSync(CONFIG_PATH)) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2));
}

const readConfig = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
const writeConfig = (cfg) => {
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, CONFIG_PATH);
};

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `${req.params.type}-${Date.now()}${path.extname(file.originalname)}`)
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static(path.join(ROOT, 'public')));
app.use('/uploads', express.static(UPLOAD_DIR));

// ==========================================
// API ROUTES
// ==========================================

app.get('/api/config', (req, res) => res.json(readConfig()));
app.post('/api/config', (req, res) => {
    try {
        const current = readConfig();
        const merged = { ...current, ...req.body };
        writeConfig(merged);
        res.json({ status: 'ok', config: merged });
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

app.get('/api/status', (req, res) => {
    if (!fs.existsSync(STATUS_FILE)) return res.json({ connected: false, uptime: 0 });
    try { res.json(JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'))); }
    catch { res.json({ connected: false, uptime: 0 }); }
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
    const m = process.memoryUsage();
    res.json({
        rss: Math.round(m.rss / 1024 / 1024),
        heap: Math.round(m.heapUsed / 1024 / 1024),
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
app.post('/api/roles/promote', (req, res) => {
    try { roles.setCoowner(`${req.body.number}@s.whatsapp.net`, null); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/roles/demote', (req, res) => {
    try { roles.removeCoowner(`${req.body.number}@s.whatsapp.net`); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/groups', (req, res) => {
    res.json({ groups: groupLock.listWhitelist(), total: groupLock.countWhitelist(), lockAction: readConfig().security?.lockAction || 'ignore' });
});
app.post('/api/groups/add', (req, res) => {
    try { groupLock.addToWhitelist(req.body.jid, req.body.name, 'dashboard'); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/remove', (req, res) => {
    try { groupLock.removeFromWhitelist(req.body.jid); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/lock-action', (req, res) => {
    try {
        const cfg = readConfig();
        if (!cfg.security) cfg.security = {};
        cfg.security.lockAction = req.body.action;
        writeConfig(cfg);
        res.json({ status: 'ok' });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.listen(PORT, () => {
    console.log(`\n🖥️  Dashboard berjalan di: http://localhost:${PORT}\n`);
});