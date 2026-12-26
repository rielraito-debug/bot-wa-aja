require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const express = require('express');
const multer = require('multer');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const logger = require('../lib/logger');

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const PROJECT_ROOT = path.join(__dirname, '..');
const CONFIG_PATH = process.env.DASHBOARD_CONFIG_PATH || path.join(ROOT, 'config.json');
const UPLOAD_DIR = process.env.DASHBOARD_UPLOAD_DIR || path.join(ROOT, 'uploads');
const STATUS_FILE = process.env.BOT_STATUS_PATH || path.join(PROJECT_ROOT, 'bot-status.json');
const LOG_DIR = process.env.BOT_LOG_DIR || path.join(PROJECT_ROOT, 'logs');
const PKG = (() => { try { return require('../package.json'); } catch { return {}; } })();

const { stmts, db } = require('../lib/db');
const roles = require('../lib/roles');
const groupLock = require('../lib/groupLock');
const { THRESHOLDS } = require('../lib/autoMaintenance');
const { CATEGORIES, COMMANDS } = require('../lib/commandCatalog');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ==========================================
// CONFIG
// ==========================================
const DEFAULT_CONFIG = {
    owner: { number: process.env.OWNER_NUMBER || '', name: 'Owner' },
    bot: {
        name: 'Bot WA', prefix: '.', pp: '',
        description: 'Bot WhatsApp serbaguna dengan fitur lengkap!',
        mode: 'public', cooldown: 3, language: 'id',
    },
    features: {
        ai: true, moderation: true, welcome: true, goodbye: true, sticker: true, video: true,
        antilink: true, antispam: true, afk: true, spotify: false, economy: true,
    },
    moderation: { maxWarnings: 3, antilink: true, antispam: true },
    welcome: { text: 'Selamat datang @user di *@group*! 🎉', banner: '' },
    goodbye: { text: 'Sampai jumpa @user 👋', banner: '' },
    ai: { provider: 'gemini', apiKey: '', model: '' },
    security: { lockAction: process.env.LOCK_ACTION || 'ignore' },
};

const FEATURE_KEYS = Object.keys(DEFAULT_CONFIG.features);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, patch) {
    const out = isPlainObject(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch || {})) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v;
    }
    return out;
}

function readRawConfig() {
    try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); }
    catch (e) {
        if (e.code !== 'ENOENT') logger.error({ err: e.message }, 'config.json rusak, memakai default');
        return {};
    }
}

function writeConfig(cfg) {
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, CONFIG_PATH);
}

if (!fs.existsSync(CONFIG_PATH)) writeConfig(DEFAULT_CONFIG);

// Config lengkap (default + isi file). Yang benar-benar dipakai bot untuk anti-link/anti-spam
// adalah moderation.*, jadi itu yang ditampilkan sebagai status toggle.
function readConfig() {
    const cfg = deepMerge(DEFAULT_CONFIG, readRawConfig());
    cfg.features.antilink = !!cfg.moderation.antilink;
    cfg.features.antispam = !!cfg.moderation.antispam;
    return cfg;
}

function publicConfig(cfg) {
    const out = JSON.parse(JSON.stringify(cfg));
    out.ai.apiKeySet = !!cfg.ai.apiKey;
    out.ai.apiKey = '';
    return out;
}

const str = (v, min, max, label) => {
    if (typeof v !== 'string') throw new Error(`${label} harus berupa teks.`);
    const t = v.trim();
    if (t.length < min || t.length > max) throw new Error(`${label} harus ${min === max ? max : `${min}-${max}`} karakter.`);
    return t;
};
const int = (v, min, max, label) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${label} harus angka bulat ${min}-${max}.`);
    return n;
};
const oneOf = (v, list, label) => {
    if (!list.includes(v)) throw new Error(`${label} tidak valid.`);
    return v;
};

// Hanya field yang dikenal yang boleh diubah lewat API (whitelist + validasi)
function buildPatch(body) {
    if (!isPlainObject(body)) throw new Error('Body harus berupa objek JSON.');
    const patch = {};
    const put = (section, key, value) => { (patch[section] ||= {})[key] = value; };

    const b = body.bot;
    if (isPlainObject(b)) {
        if ('name' in b) put('bot', 'name', str(b.name, 1, 32, 'Nama bot'));
        if ('description' in b) {
            if (typeof b.description !== 'string' || b.description.length > 200) throw new Error('Deskripsi maksimal 200 karakter.');
            put('bot', 'description', b.description.trim());
        }
        if ('prefix' in b) {
            const p = str(b.prefix, 1, 3, 'Prefix');
            if (/\s/.test(p)) throw new Error('Prefix tidak boleh mengandung spasi.');
            put('bot', 'prefix', p);
        }
        if ('mode' in b) put('bot', 'mode', oneOf(b.mode, ['public', 'self'], 'Mode bot'));
        if ('cooldown' in b) put('bot', 'cooldown', int(b.cooldown, 0, 60, 'Jeda command'));
        if ('language' in b) put('bot', 'language', oneOf(b.language, ['id'], 'Bahasa'));
    }

    const o = body.owner;
    if (isPlainObject(o) && 'number' in o) {
        const digits = String(o.number ?? '').replace(/\D/g, '');
        if (digits && (digits.length < 8 || digits.length > 15)) throw new Error('Nomor owner harus 8-15 digit (format 628xxx).');
        put('owner', 'number', digits);
    }

    const f = body.features;
    if (isPlainObject(f)) {
        for (const k of FEATURE_KEYS) {
            if (k in f) {
                if (typeof f[k] !== 'boolean') throw new Error(`Fitur ${k} harus true/false.`);
                put('features', k, f[k]);
            }
        }
    }

    const m = body.moderation;
    if (isPlainObject(m) && 'maxWarnings' in m) put('moderation', 'maxWarnings', int(m.maxWarnings, 1, 20, 'Maks. peringatan'));

    for (const sec of ['welcome', 'goodbye']) {
        const w = body[sec];
        if (isPlainObject(w) && 'text' in w) {
            if (typeof w.text !== 'string' || w.text.length > 1000) throw new Error(`Teks ${sec} maksimal 1000 karakter.`);
            put(sec, 'text', w.text);
        }
    }

    const a = body.ai;
    if (isPlainObject(a)) {
        if ('provider' in a) put('ai', 'provider', oneOf(a.provider, ['gemini', 'openai'], 'Penyedia AI'));
        if ('model' in a) {
            if (typeof a.model !== 'string' || a.model.length > 80) throw new Error('Nama model maksimal 80 karakter.');
            put('ai', 'model', a.model.trim());
        }
        if (a.clearApiKey === true) put('ai', 'apiKey', '');
        else if (typeof a.apiKey === 'string' && a.apiKey.trim()) {
            if (a.apiKey.trim().length > 300) throw new Error('API key terlalu panjang.');
            put('ai', 'apiKey', a.apiKey.trim());
        }
    }

    const s = body.security;
    if (isPlainObject(s) && 'lockAction' in s) put('security', 'lockAction', oneOf(s.lockAction, ['leave', 'ignore', 'notify'], 'Aksi grup tak dikenal'));

    return patch;
}

function applyPatch(patch) {
    const merged = deepMerge(readRawConfig(), patch);
    // Bot membaca moderation.antilink/antispam; jaga agar selalu sama dengan toggle fitur
    if (patch.features) {
        merged.moderation = merged.moderation || {};
        if ('antilink' in patch.features) merged.moderation.antilink = patch.features.antilink;
        if ('antispam' in patch.features) merged.moderation.antispam = patch.features.antispam;
    }
    writeConfig(merged);
    return readConfig();
}

// ==========================================
// HELPERS
// ==========================================
const safeAll = (sql, params = []) => { try { return db.prepare(sql).all(...params); } catch { return []; } };
const safeGet = (sql, params = [], fallback = {}) => { try { return db.prepare(sql).get(...params) || fallback; } catch { return fallback; } };
// Tampilkan nomor HP asli, bukan angka LID
const num = (jid) => {
    const id = String(jid || '').split('@')[0].split(':')[0];
    return safeGet('SELECT pn FROM lid_map WHERE lid=?', [id]).pn || id;
};

function readStatus() {
    const base = { state: 'offline', connected: false, alive: false, uptime: 0, botNumber: '', botName: '', version: PKG.version || '1.0.0', rss: 0, heapUsed: 0, heapTotal: 0, external: 0, pid: null, heartbeatAge: null };
    try {
        const s = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf-8'));
        const age = Date.now() - (s.updatedAt || 0);
        // Heartbeat bot ditulis tiap 5 detik. Jika sudah basi, berarti proses bot mati.
        const alive = age < 20000;
        const connected = !!s.connected && alive;
        const startedAt = s.startedAt || (Date.now() - (s.uptime || 0) * 1000);
        return {
            ...base, ...s, alive, connected, heartbeatAge: age,
            state: connected ? 'online' : alive ? 'connecting' : 'offline',
            uptime: alive ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : 0,
        };
    } catch { return base; }
}

function readTail(file, maxBytes) {
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        const start = Math.max(0, size - maxBytes);
        const buf = Buffer.alloc(size - start);
        fs.readSync(fd, buf, 0, buf.length, start);
        const lines = buf.toString('utf-8').split('\n');
        if (start > 0) lines.shift(); // baris pertama bisa terpotong
        return lines;
    } finally { fs.closeSync(fd); }
}

const LEVELS = { 10: 'trace', 20: 'debug', 30: 'info', 40: 'warn', 50: 'error', 60: 'fatal' };
function readSystemLogs({ level = 'all', q = '', limit = 200 }) {
    const days = [0, 1].map((d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10));
    const items = [];
    for (const day of days) {
        const file = path.join(LOG_DIR, `bot-${day}.log`);
        if (!fs.existsSync(file)) continue;
        for (const line of readTail(file, 400 * 1024)) {
            if (!line.trim()) continue;
            let j; try { j = JSON.parse(line); } catch { continue; }
            const lv = LEVELS[j.level] || String(j.level || 'info');
            const { level: _l, time, msg, ...rest } = j;
            items.push({ time: time || null, level: lv, msg: msg || '', extra: Object.keys(rest).length ? JSON.stringify(rest).slice(0, 300) : '' });
        }
        if (items.length >= limit * 2) break;
    }
    const wanted = { info: ['info'], warn: ['warn'], error: ['error', 'fatal'], debug: ['debug', 'trace'] }[level];
    const needle = String(q).toLowerCase();
    return items
        .filter((i) => (!wanted || wanted.includes(i.level)) && (!needle || `${i.msg} ${i.extra}`.toLowerCase().includes(needle)))
        .sort((a, b) => String(b.time).localeCompare(String(a.time)))
        .slice(0, limit);
}

// ==========================================
// MIDDLEWARE
// ==========================================
app.disable('x-powered-by');

// Header pengaman, dan tolak permintaan ubah data yang berasal dari situs lain (CSRF)
app.use((req, res, next) => {
    res.set({ 'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
    const origin = req.headers.origin;
    if (origin && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        let host = null;
        try { host = new URL(origin).host; } catch {}
        if (host !== req.headers.host) return res.status(403).json({ error: 'Asal permintaan ditolak.' });
    }
    next();
});

// Proteksi password opsional: set DASHBOARD_PASSWORD (dan DASHBOARD_USER) di .env
const DASH_USER = process.env.DASHBOARD_USER || 'admin';
const DASH_PASS = process.env.DASHBOARD_PASSWORD || '';
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
// Anti tebak password: 5 kali salah, alamat itu dikunci 15 menit
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60_000;
const fails = new Map();
if (DASH_PASS) {
    app.use((req, res, next) => {
        const ip = req.socket.remoteAddress;
        let entry = fails.get(ip);
        if (entry && Date.now() > entry.until) { fails.delete(ip); entry = null; }
        if (entry && entry.count >= MAX_FAILS) return res.status(429).send('Terlalu banyak percobaan. Coba lagi dalam 15 menit.');
        const h = req.headers.authorization || '';
        if (h.startsWith('Basic ')) {
            const decoded = Buffer.from(h.slice(6), 'base64').toString('utf-8');
            const i = decoded.indexOf(':');
            if (i > -1 && same(decoded.slice(0, i), DASH_USER) && same(decoded.slice(i + 1), DASH_PASS)) { fails.delete(ip); return next(); }
            fails.set(ip, { count: (entry?.count || 0) + 1, until: Date.now() + LOCK_MS });
            logger.warn({ ip }, 'Login dashboard gagal');
        }
        res.set('WWW-Authenticate', 'Basic realm="WA Bot Panel", charset="UTF-8"');
        res.status(401).send('Autentikasi diperlukan.');
    });
}

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(ROOT, 'public'), { maxAge: '1h' }));
app.use('/uploads', express.static(UPLOAD_DIR));

const UPLOAD_TARGETS = { pp: ['bot', 'pp'], 'banner-welcome': ['welcome', 'banner'], 'banner-goodbye': ['goodbye', 'banner'] };
const IMAGE_EXT = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const upload = multer({
    storage: multer.diskStorage({
        destination: (req, file, cb) => cb(null, UPLOAD_DIR),
        filename: (req, file, cb) => cb(null, `${req.params.type}-${Date.now()}${IMAGE_EXT[file.mimetype] || '.img'}`),
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (!UPLOAD_TARGETS[req.params.type]) return cb(new Error('Tipe upload tidak dikenal.'));
        if (!IMAGE_EXT[file.mimetype]) return cb(new Error('File harus gambar (JPG, PNG, WEBP, atau GIF).'));
        cb(null, true);
    },
});

// ==========================================
// API: CONFIG
// ==========================================
app.get('/api/config', (req, res) => res.json(publicConfig(readConfig())));

app.post('/api/config', (req, res) => {
    let patch;
    try { patch = buildPatch(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    try { res.json({ status: 'ok', config: publicConfig(applyPatch(patch)) }); }
    catch (e) { logger.error({ err: e.message }, 'Gagal simpan config'); res.status(500).json({ error: e.message }); }
});

app.post('/api/upload/:type', (req, res) => {
    upload.single('image')(req, res, (err) => {
        if (err) return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'Ukuran gambar maksimal 5 MB.' : err.message });
        if (!req.file) return res.status(400).json({ error: 'Tidak ada file yang diunggah.' });
        try {
            const [section, key] = UPLOAD_TARGETS[req.params.type];
            const raw = readRawConfig();
            const old = raw[section]?.[key];
            const relPath = `/uploads/${req.file.filename}`;
            writeConfig(deepMerge(raw, { [section]: { [key]: relPath } }));
            if (old && old.startsWith('/uploads/')) fs.unlink(path.join(UPLOAD_DIR, path.basename(old)), () => {});
            res.json({ status: 'ok', path: relPath });
        } catch (e) { res.status(500).json({ error: e.message }); }
    });
});

// ==========================================
// API: STATUS, STATS, HEALTH
// ==========================================
app.get('/api/status', (req, res) => res.json(readStatus()));

app.get('/api/stats', (req, res) => {
    const c = (sql, k = 'c') => safeGet(sql, [], {})[k] || 0;
    res.json({
        totalMessages: c('SELECT SUM(message_count) AS c FROM users'),
        totalUsers: c('SELECT COUNT(*) AS c FROM users'),
        totalGroups: c('SELECT COUNT(*) AS c FROM allowed_groups'),
        totalCommands: c('SELECT SUM(count) AS c FROM command_stats'),
        activeWarnings: c('SELECT COUNT(*) AS c FROM warnings WHERE count > 0'),
        totalKicks: c('SELECT COUNT(*) AS c FROM kick_log'),
        afkNow: c('SELECT COUNT(*) AS c FROM afk'),
        coowners: roles.listCoowners().length,
        supervisors: roles.listSupervisors().length,
    });
});

app.get('/api/stats/detail', (req, res) => {
    const nowHour = Math.floor(Date.now() / 3600000);
    const rows = Object.fromEntries(stmts.hourlySince.all(nowHour - 23).map((r) => [r.hour_ts, r]));
    const hourly = Array.from({ length: 24 }, (_, i) => {
        const h = nowHour - 23 + i;
        return { hour_ts: h, messages: rows[h]?.messages || 0, commands: rows[h]?.commands || 0 };
    });
    res.json({
        hourly,
        topCommands: safeAll('SELECT command, count FROM command_stats ORDER BY count DESC LIMIT 10'),
        topMembers: safeAll(`SELECT user_jid, SUM(message_count) AS messages, SUM(vn_count) AS vn, SUM(sticker_count) AS stickers, SUM(media_count) AS media
            FROM group_members GROUP BY user_jid ORDER BY messages DESC LIMIT 10`).map((r) => ({ number: num(r.user_jid), messages: r.messages, vn: r.vn, stickers: r.stickers, media: r.media }))
    });
});

// Riwayat RAM bot (36 sampel x 5 dtk = 3 menit) agar grafik trafik langsung terisi saat halaman dibuka
const RAM_HISTORY = [];
function sampleRam() {
    const st = readStatus();
    RAM_HISTORY.push({ t: Date.now(), rss: st.alive ? st.rss : null });
    if (RAM_HISTORY.length > 36) RAM_HISTORY.shift();
}
const ramTimer = setInterval(sampleRam, 5000);
ramTimer.unref();
sampleRam();

function healthSnapshot() {
    const st = readStatus();
    const m = process.memoryUsage();
    const total = Math.round(os.totalmem() / 1048576);
    const free = Math.round(os.freemem() / 1048576);
    const rss = st.alive ? st.rss : 0;
    let level = 'normal';
    if (rss >= THRESHOLDS.CRITICAL_MB) level = 'critical';
    else if (rss >= THRESHOLDS.MEDIUM_MB) level = 'medium';
    else if (rss >= THRESHOLDS.SOFT_MB) level = 'soft';
    return {
        bot: { alive: st.alive, rss, heapUsed: st.alive ? st.heapUsed : 0, heapTotal: st.alive ? st.heapTotal : 0, external: st.alive ? st.external : 0, pid: st.pid, heartbeatAge: st.heartbeatAge },
        dashboard: { rss: Math.round(m.rss / 1048576), heapUsed: Math.round(m.heapUsed / 1048576), heapTotal: Math.round(m.heapTotal / 1048576), pid: process.pid, uptime: Math.round(process.uptime()) },
        system: { total, free, used: total - free },
        thresholds: { soft: THRESHOLDS.SOFT_MB, medium: THRESHOLDS.MEDIUM_MB, critical: THRESHOLDS.CRITICAL_MB },
        level,
        history: RAM_HISTORY.map((h) => h.rss),
        load: os.loadavg().map((n) => Math.round(n * 100) / 100),
        cpus: os.cpus().length,
        osUptime: Math.round(os.uptime()),
        platform: `${os.type()} ${os.release()}`,
        arch: os.arch(),
        node: process.version,
        port: Number(PORT),
    };
}
app.get('/api/health', (req, res) => res.json(healthSnapshot()));
// Kompatibilitas endpoint lama
app.get('/api/health/memory', (req, res) => {
    const h = healthSnapshot();
    res.json({ rss: h.bot.rss, heap: h.bot.heapUsed, system: { total: h.system.total, free: h.system.free } });
});

// ==========================================
// API: COMMANDS, LOGS, ABOUT
// ==========================================
function accessOf(cmd) {
    if (cmd.ownerOnly) return 'owner';
    const perm = `cmd:${cmd.name}`;
    if (roles.PERMISSIONS[roles.ROLES.PUBLIC].includes(perm)) return 'public';
    if (roles.PERMISSIONS[roles.ROLES.SUPERVISOR].includes(perm)) return 'supervisor';
    if (roles.PERMISSIONS[roles.ROLES.COOWNER].includes(perm)) return 'coowner';
    return 'owner';
}

app.get('/api/commands', (req, res) => {
    const usage = Object.fromEntries(safeAll('SELECT command, count FROM command_stats').map((r) => [r.command, r.count]));
    res.json({
        prefix: readConfig().bot.prefix,
        categories: CATEGORIES,
        commands: COMMANDS.map((c) => ({
            name: c.name, aliases: c.aliases || [], category: c.category, desc: c.desc, usage: c.usage,
            access: accessOf(c), groupOnly: !!c.groupOnly, needsGroupAdmin: !!c.needsGroupAdmin,
            uses: [c.name, ...(c.aliases || [])].reduce((n, k) => n + (usage[k] || 0), 0),
        })),
    });
});

app.get('/api/logs/system', (req, res) => {
    try {
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 200, 1), 500);
        res.json({ logs: readSystemLogs({ level: String(req.query.level || 'all'), q: String(req.query.q || '').slice(0, 100), limit }) });
    } catch (e) { res.json({ logs: [] }); }
});

app.get('/api/logs/commands', (req, res) => {
    res.json(safeAll('SELECT command, count, last_used FROM command_stats ORDER BY last_used DESC LIMIT 50')
        .map((l) => ({ command: l.command, count: l.count, lastUsed: l.last_used || null })));
});
app.get('/api/logs', (req, res) => { // kompatibilitas endpoint lama
    res.json(safeAll('SELECT command, count, last_used FROM command_stats ORDER BY last_used DESC LIMIT 20')
        .map((l) => ({ command: l.command, count: l.count, time: l.last_used ? new Date(l.last_used).toLocaleString('id-ID') : '-' })));
});

app.get('/api/logs/moderation', (req, res) => {
    const names = Object.fromEntries(groupLock.listWhitelist().map((g) => [g.group_jid, g.name]));
    const grp = (jid) => names[jid] || jid;
    res.json({
        kicks: safeAll('SELECT group_jid, user_jid, reason, kicked_at FROM kick_log ORDER BY kicked_at DESC LIMIT 50')
            .map((r) => ({ group: grp(r.group_jid), number: num(r.user_jid), reason: r.reason || '-', at: r.kicked_at })),
        warnings: safeAll('SELECT group_jid, user_jid, count, updated_at FROM warnings WHERE count > 0 ORDER BY updated_at DESC LIMIT 50')
            .map((r) => ({ group: grp(r.group_jid), number: num(r.user_jid), count: r.count, at: r.updated_at })),
    });
});

app.get('/api/about', (req, res) => {
    const deps = Object.fromEntries(['express', 'better-sqlite3', '@kaze012/ichigo-baileys', 'sharp', 'pino', 'multer', '@google/generative-ai', 'openai']
        .map((k) => [k, (PKG.dependencies?.[k] || '').replace(/^[\^~]/, '')]).filter(([, v]) => v));
    const set = (k) => !!process.env[k];
    res.json({
        name: PKG.name || 'wa-bot', version: PKG.version || '1.0.0', description: PKG.description || '',
        node: process.version, deps, repo: 'https://github.com/rielraito-debug/bot-wa-aja',
        passwordProtected: !!DASH_PASS,
        env: {
            LOCK_ACTION: process.env.LOCK_ACTION || null,
            RATE_LIMIT_MS: process.env.RATE_LIMIT_MS || '3000 (bawaan)',
            ANTISPAM: `${process.env.ANTISPAM_THRESHOLD || 10} pesan / ${process.env.ANTISPAM_WINDOW_SEC || 10} detik`,
            MEMORY: `${THRESHOLDS.SOFT_MB} / ${THRESHOLDS.MEDIUM_MB} / ${THRESHOLDS.CRITICAL_MB} MB`,
            spotifyConfigured: set('SPOTIFY_CLIENT_ID') && set('SPOTIFY_CLIENT_SECRET') && set('SPOTIFY_REDIRECT_URI'),
            replicateConfigured: set('REPLICATE_API_TOKEN'),
        },
    });
});

// ==========================================
// API: ROLES & GROUPS
// ==========================================
const NUMBER_RE = /^\d{8,15}$/;
const GROUP_RE = /^[\w.-]+@g\.us$/;

// Unduh backup database (gzip). Berisi data semua pengguna, jadi hanya aktif bila dashboard diberi password.
app.get('/api/backup/download', async (req, res) => {
    if (!DASH_PASS) return res.status(403).json({ error: 'Unduh backup dimatikan: isi DASHBOARD_PASSWORD di .env lalu restart dashboard.' });
    try {
        const { buffer, fileName } = await require('../lib/backup').makeBackup();
        res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${fileName}"`, 'Content-Length': buffer.length, 'Cache-Control': 'no-store' });
        res.send(buffer);
    } catch (e) {
        logger.error({ err: e.message }, 'Unduh backup gagal');
        res.status(500).json({ error: 'Gagal membuat backup.' });
    }
});

app.get('/api/roles', (req, res) => {
    const cfg = readConfig();
    res.json({
        primary: { number: cfg.owner.number },
        coowners: roles.listCoowners().map((r) => ({ number: num(r.user_jid), grantedAt: r.granted_at })),
        supervisors: roles.listSupervisors().map((r) => ({ number: num(r.user_jid), grantedAt: r.granted_at })),
    });
});
app.post('/api/roles/promote', (req, res) => {
    const number = String(req.body?.number || '').replace(/\D/g, '');
    if (!NUMBER_RE.test(number)) return res.status(400).json({ error: 'Nomor tidak valid (format 628xxx, 8-15 digit).' });
    if (number === String(readConfig().owner.number).replace(/\D/g, '')) return res.status(400).json({ error: 'Nomor ini sudah menjadi Owner utama.' });
    const role = req.body?.role === 'supervisor' ? 'supervisor' : 'coowner';
    const cur = roles.getRole(`${number}@s.whatsapp.net`, readConfig());
    if (roles.RANK[cur] >= roles.RANK[role] && cur === role) return res.status(400).json({ error: 'Nomor ini sudah memiliki role tersebut.' });
    if (roles.RANK[cur] > roles.RANK[role]) return res.status(400).json({ error: 'Nomor ini sudah memiliki role yang lebih tinggi.' });
    try { roles.setRole(`${number}@s.whatsapp.net`, role, null); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/roles/demote', (req, res) => {
    const number = String(req.body?.number || '').replace(/\D/g, '');
    if (!NUMBER_RE.test(number)) return res.status(400).json({ error: 'Nomor tidak valid.' });
    try { res.json({ status: 'ok', removed: roles.removeRole(`${number}@s.whatsapp.net`, req.body?.role === 'supervisor' ? 'supervisor' : 'coowner') }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/groups', (req, res) => {
    res.json({
        groups: groupLock.listWhitelist().map((g) => ({ jid: g.group_jid, name: g.name || null, addedAt: g.added_at, notes: g.notes || null })),
        total: groupLock.countWhitelist(),
        lockAction: readConfig().security.lockAction,
    });
});
app.post('/api/groups/add', (req, res) => {
    const jid = String(req.body?.jid || '').trim();
    const name = String(req.body?.name || '').trim().slice(0, 80);
    if (!GROUP_RE.test(jid)) return res.status(400).json({ error: 'JID grup harus berakhiran @g.us.' });
    try { groupLock.addToWhitelist(jid, name || null, 'dashboard', 'Via dashboard'); res.json({ status: 'ok' }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/remove', (req, res) => {
    const jid = String(req.body?.jid || '').trim();
    if (!GROUP_RE.test(jid)) return res.status(400).json({ error: 'JID grup tidak valid.' });
    try { res.json({ status: 'ok', removed: groupLock.removeFromWhitelist(jid) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
});
app.post('/api/groups/lock-action', (req, res) => {
    try {
        const patch = buildPatch({ security: { lockAction: req.body?.action } });
        applyPatch(patch);
        res.json({ status: 'ok' });
    } catch (e) { res.status(400).json({ error: e.message }); }
});

// ==========================================
// FALLBACKS
// ==========================================
app.use('/api', (req, res) => res.status(404).json({ error: 'Endpoint tidak ditemukan.' }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    logger.error({ err: err.message }, 'Dashboard error');
    res.status(err.status || 500).json({ error: err.type === 'entity.parse.failed' ? 'JSON tidak valid.' : 'Terjadi kesalahan pada server.' });
});

if (require.main === module) {
    // Bawaan: hanya bisa dibuka dari perangkat ini. Akses jaringan butuh DASHBOARD_HOST dan password.
    const HOST = (DASH_PASS && process.env.DASHBOARD_HOST) || '127.0.0.1';
    app.listen(PORT, HOST, () => {
        console.log(`\n🖥️  Dashboard berjalan di: http://localhost:${PORT}`);
        if (!DASH_PASS) console.log('⚠️  Dashboard belum diproteksi. Set DASHBOARD_PASSWORD di .env agar hanya kamu yang bisa membukanya.\n');
        else console.log(`🔒 Proteksi password aktif (user: ${DASH_USER})\n`);
    });
}

module.exports = app;
