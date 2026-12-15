const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'bot.db'));
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');
db.pragma('cache_size = -2000');

// ============================================================
// SCHEMA — 19 TABEL
// ============================================================
db.exec(`
-- 1. warnings
CREATE TABLE IF NOT EXISTS warnings (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (group_jid, user_jid)
);

-- 2. afk
CREATE TABLE IF NOT EXISTS afk (
    user_jid TEXT NOT NULL,
    group_jid TEXT NOT NULL DEFAULT '__global__',
    reason TEXT NOT NULL,
    since INTEGER NOT NULL,
    PRIMARY KEY (user_jid, group_jid)
);

-- 3. blacklist
CREATE TABLE IF NOT EXISTS blacklist (
    user_jid TEXT PRIMARY KEY,
    reason TEXT,
    added_by TEXT,
    added_at INTEGER NOT NULL
);

-- 4. kick_log
CREATE TABLE IF NOT EXISTS kick_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    reason TEXT,
    kicked_at INTEGER NOT NULL
);

-- 5. command_stats
CREATE TABLE IF NOT EXISTS command_stats (
    command TEXT PRIMARY KEY,
    count INTEGER NOT NULL DEFAULT 0,
    last_used INTEGER
);

-- 6. users
CREATE TABLE IF NOT EXISTS users (
    user_jid TEXT PRIMARY KEY,
    first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0
);

-- 7. group_settings
CREATE TABLE IF NOT EXISTS group_settings (
    group_jid TEXT PRIMARY KEY,
    settings TEXT NOT NULL DEFAULT '{}'
);

-- 8. kv
CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT
);

-- 9. roles (Multi-Role)
CREATE TABLE IF NOT EXISTS roles (
    user_jid TEXT PRIMARY KEY,
    role TEXT NOT NULL DEFAULT 'coowner',
    granted_by TEXT,
    granted_at INTEGER NOT NULL
);

-- 10. group_members (Stats)
CREATE TABLE IF NOT EXISTS group_members (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    message_count INTEGER NOT NULL DEFAULT 0,
    vn_count INTEGER NOT NULL DEFAULT 0,
    sticker_count INTEGER NOT NULL DEFAULT 0,
    media_count INTEGER NOT NULL DEFAULT 0,
    last_active INTEGER,
    PRIMARY KEY (group_jid, user_jid)
);

-- 11. economy
CREATE TABLE IF NOT EXISTS economy (
    user_jid TEXT PRIMARY KEY,
    balance INTEGER NOT NULL DEFAULT 0,
    bank INTEGER NOT NULL DEFAULT 0,
    last_daily INTEGER,
    daily_streak INTEGER NOT NULL DEFAULT 0,
    last_work INTEGER,
    total_earned INTEGER NOT NULL DEFAULT 0,
    total_spent INTEGER NOT NULL DEFAULT 0
);

-- 12. inventory
CREATE TABLE IF NOT EXISTS inventory (
    user_jid TEXT NOT NULL,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_jid, item_id)
);

-- 13. cooldowns
CREATE TABLE IF NOT EXISTS cooldowns (
    user_jid TEXT NOT NULL,
    action TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (user_jid, action)
);

-- 14. group_roles (Discord-style)
CREATE TABLE IF NOT EXISTS group_roles (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    role_name TEXT NOT NULL,
    color TEXT DEFAULT '#a78bfa',
    assigned_by TEXT,
    assigned_at INTEGER NOT NULL,
    PRIMARY KEY (group_jid, user_jid, role_name)
);

-- 15. allowed_groups (Auto-Lock)
CREATE TABLE IF NOT EXISTS allowed_groups (
    group_jid TEXT PRIMARY KEY,
    name TEXT,
    added_by TEXT,
    added_at INTEGER NOT NULL,
    notes TEXT
);

-- 16. activity_hourly (statistik dashboard: pesan & perintah per jam)
CREATE TABLE IF NOT EXISTS activity_hourly (
    hour_ts INTEGER PRIMARY KEY,
    messages INTEGER NOT NULL DEFAULT 0,
    commands INTEGER NOT NULL DEFAULT 0
);

-- 17. lid_map (ID tersembunyi WhatsApp @lid -> nomor HP)
CREATE TABLE IF NOT EXISTS lid_map (
    lid TEXT PRIMARY KEY,
    pn TEXT
);

-- 18. auctions (sistem lelang item)
CREATE TABLE IF NOT EXISTS auctions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    seller_jid TEXT NOT NULL,
    item_id TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    start_price INTEGER NOT NULL,
    current_bid INTEGER NOT NULL,
    current_bidder TEXT,
    ends_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    created_at INTEGER NOT NULL
);

-- 19. shop_stock (jumlah terjual per item shop; batas stok ada di lib/items.js)
CREATE TABLE IF NOT EXISTS shop_stock (
    item_id TEXT PRIMARY KEY,
    sold INTEGER NOT NULL DEFAULT 0 CHECK (sold >= 0)
);

-- INDEXES
CREATE INDEX IF NOT EXISTS idx_warnings_group ON warnings(group_jid);
CREATE INDEX IF NOT EXISTS idx_afk_user ON afk(user_jid);
CREATE INDEX IF NOT EXISTS idx_kick_group ON kick_log(group_jid);
CREATE INDEX IF NOT EXISTS idx_roles_role ON roles(role);
CREATE INDEX IF NOT EXISTS idx_gm_group ON group_members(group_jid);
CREATE INDEX IF NOT EXISTS idx_gm_user ON group_members(user_jid);
CREATE INDEX IF NOT EXISTS idx_economy_balance ON economy(balance DESC);
CREATE INDEX IF NOT EXISTS idx_group_roles_group ON group_roles(group_jid);
CREATE INDEX IF NOT EXISTS idx_allowed_groups_added ON allowed_groups(added_at DESC);
CREATE INDEX IF NOT EXISTS idx_auctions_status_ends ON auctions(status, ends_at);
CREATE INDEX IF NOT EXISTS idx_auctions_group_status ON auctions(group_jid, status);
`);

// Versi lama menyimpan warning otomatis dengan kunci "@lid" sedangkan .warn/.resetwarn memakai
// "@s.whatsapp.net", sehingga hitungannya terpisah. Gabungkan data lama itu sekali.
db.transaction(() => {
    db.exec(`
        INSERT OR IGNORE INTO lid_map (lid) SELECT substr(user_jid, 1, instr(user_jid, '@') - 1) FROM warnings WHERE user_jid LIKE '%@lid';
        INSERT INTO warnings (group_jid, user_jid, count, updated_at)
            SELECT group_jid, replace(user_jid, '@lid', '@s.whatsapp.net'), count, updated_at FROM warnings WHERE user_jid LIKE '%@lid'
            ON CONFLICT(group_jid, user_jid) DO UPDATE SET count = count + excluded.count, updated_at = max(updated_at, excluded.updated_at);
        DELETE FROM warnings WHERE user_jid LIKE '%@lid';
    `);
})();

// ============================================================
// PREPARED STATEMENTS
// ============================================================
const stmts = {
    // ---- lid_map ----
    saveLid: db.prepare('INSERT INTO lid_map (lid, pn) VALUES (?, ?) ON CONFLICT(lid) DO UPDATE SET pn = COALESCE(excluded.pn, pn)'),
    allLids: db.prepare('SELECT lid, pn FROM lid_map'),
    lidsByPn: db.prepare('SELECT lid FROM lid_map WHERE pn=?'),

    // ---- warnings ----
    getWarn: db.prepare('SELECT count FROM warnings WHERE group_jid=? AND user_jid=?'),
    incWarn: db.prepare(`
        INSERT INTO warnings (group_jid, user_jid, count, updated_at)
        VALUES (?, ?, 1, ?)
        ON CONFLICT(group_jid, user_jid) DO UPDATE SET
            count = count + 1, updated_at = excluded.updated_at
    `),
    resetWarn: db.prepare('DELETE FROM warnings WHERE group_jid=? AND user_jid=?'),
    listWarns: db.prepare('SELECT user_jid, count FROM warnings WHERE group_jid=? ORDER BY count DESC'),

    // ---- afk ----
    setAfk: db.prepare(`
        INSERT INTO afk (user_jid, group_jid, reason, since)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_jid, group_jid) DO UPDATE SET
            reason = excluded.reason, since = excluded.since
    `),
    getAfkGlobal: db.prepare('SELECT * FROM afk WHERE user_jid=? AND group_jid=?'),
    getAfkAny: db.prepare('SELECT * FROM afk WHERE user_jid=? ORDER BY since DESC LIMIT 1'),
    delAfk: db.prepare('DELETE FROM afk WHERE user_jid=? AND group_jid=?'),
    delAfkAll: db.prepare('DELETE FROM afk WHERE user_jid=?'),
    listAfk: db.prepare('SELECT * FROM afk ORDER BY since ASC'),

    // ---- blacklist ----
    addBlack: db.prepare('INSERT OR REPLACE INTO blacklist (user_jid, reason, added_by, added_at) VALUES (?, ?, ?, ?)'),
    delBlack: db.prepare('DELETE FROM blacklist WHERE user_jid=?'),
    getBlack: db.prepare('SELECT * FROM blacklist WHERE user_jid=?'),
    listBlack: db.prepare('SELECT * FROM blacklist ORDER BY added_at DESC'),

    // ---- kick_log ----
    logKick: db.prepare('INSERT INTO kick_log (group_jid, user_jid, reason, kicked_at) VALUES (?, ?, ?, ?)'),
    recentKicks: db.prepare('SELECT * FROM kick_log WHERE group_jid=? ORDER BY kicked_at DESC LIMIT 20'),

    // ---- command_stats ----
    bumpCommand: db.prepare(`
        INSERT INTO command_stats (command, count, last_used) VALUES (?, 1, ?)
        ON CONFLICT(command) DO UPDATE SET count = count + 1, last_used = excluded.last_used
    `),
    getStats: db.prepare('SELECT * FROM command_stats ORDER BY count DESC LIMIT 20'),
    totalCommands: db.prepare('SELECT SUM(count) as c FROM command_stats'),

    // ---- users ----
    bumpUser: db.prepare(`
        INSERT INTO users (user_jid, first_seen, last_seen, message_count) VALUES (?, ?, ?, 1)
        ON CONFLICT(user_jid) DO UPDATE SET last_seen = excluded.last_seen, message_count = message_count + 1
    `),
    getUser: db.prepare('SELECT * FROM users WHERE user_jid=?'),
    totalUsers: db.prepare('SELECT COUNT(*) as c FROM users'),

    // ---- group_settings ----
    getGroupSettings: db.prepare('SELECT settings FROM group_settings WHERE group_jid=?'),
    setGroupSettings: db.prepare(`
        INSERT INTO group_settings (group_jid, settings) VALUES (?, ?)
        ON CONFLICT(group_jid) DO UPDATE SET settings = excluded.settings
    `),

    // ---- kv ----
    getKv: db.prepare('SELECT value FROM kv WHERE key=?'),
    setKv: db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)'),
    delKv: db.prepare('DELETE FROM kv WHERE key=?'),

    // ---- roles ----
    setRole: db.prepare(`
        INSERT INTO roles (user_jid, role, granted_by, granted_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_jid) DO UPDATE SET
            role = excluded.role, granted_by = excluded.granted_by, granted_at = excluded.granted_at
    `),
    getRole: db.prepare('SELECT * FROM roles WHERE user_jid=?'),
    delRole: db.prepare('DELETE FROM roles WHERE user_jid=?'),
    listByRole: db.prepare('SELECT * FROM roles WHERE role=? ORDER BY granted_at DESC'),

    // ---- group_members ----
    upsertMember: db.prepare(`
        INSERT INTO group_members (group_jid, user_jid, joined_at, message_count, vn_count, sticker_count, media_count, last_active)
        VALUES (?, ?, ?, 0, 0, 0, 0, ?)
        ON CONFLICT(group_jid, user_jid) DO NOTHING
    `),
    getMember: db.prepare('SELECT * FROM group_members WHERE group_jid=? AND user_jid=?'),
    incMessage: db.prepare(`
        UPDATE group_members SET message_count = message_count + 1, last_active = ?
        WHERE group_jid=? AND user_jid=?
    `),
    incVN: db.prepare(`
        UPDATE group_members SET vn_count = vn_count + 1, last_active = ?
        WHERE group_jid=? AND user_jid=?
    `),
    incSticker: db.prepare(`
        UPDATE group_members SET sticker_count = sticker_count + 1, last_active = ?
        WHERE group_jid=? AND user_jid=?
    `),
    incMedia: db.prepare(`
        UPDATE group_members SET media_count = media_count + 1, last_active = ?
        WHERE group_jid=? AND user_jid=?
    `),
    topMembers: db.prepare(`
        SELECT user_jid, message_count, vn_count, sticker_count FROM group_members
        WHERE group_jid=? ORDER BY message_count DESC LIMIT ?
    `),
    oldestMembers: db.prepare(`
        SELECT user_jid, joined_at FROM group_members
        WHERE group_jid=? ORDER BY joined_at ASC LIMIT ?
    `),

    // ---- economy ----
    getEconomy: db.prepare('SELECT * FROM economy WHERE user_jid=?'),
    createEconomy: db.prepare('INSERT OR IGNORE INTO economy (user_jid) VALUES (?)'),
    addBalance: db.prepare(`
        UPDATE economy SET balance = balance + ?, total_earned = total_earned + ? WHERE user_jid=?
    `),
    subBalance: db.prepare(`
        UPDATE economy SET balance = balance - ?, total_spent = total_spent + ? WHERE user_jid=?
    `),
    setDaily: db.prepare(`
        UPDATE economy SET last_daily=?, daily_streak=?, balance=balance+?, total_earned=total_earned+?
        WHERE user_jid=?
    `),
    setWork: db.prepare(`
        UPDATE economy SET last_work=?, balance=balance+?, total_earned=total_earned+? WHERE user_jid=?
    `),
    topEconomy: db.prepare('SELECT user_jid, balance FROM economy ORDER BY balance DESC LIMIT ?'),

    // ---- inventory ----
    addItem: db.prepare(`
        INSERT INTO inventory (user_jid, item_id, quantity) VALUES (?, ?, ?)
        ON CONFLICT(user_jid, item_id) DO UPDATE SET quantity = quantity + excluded.quantity
    `),
    removeItem: db.prepare(`
        UPDATE inventory SET quantity = quantity - ? WHERE user_jid=? AND item_id=?
    `),
    getItem: db.prepare('SELECT * FROM inventory WHERE user_jid=? AND item_id=?'),
    listInventory: db.prepare('SELECT * FROM inventory WHERE user_jid=? AND quantity > 0 ORDER BY item_id'),

    // ---- shop_stock ----
    getStockSold: db.prepare('SELECT sold FROM shop_stock WHERE item_id=?'),
    allStockSold: db.prepare('SELECT item_id, sold FROM shop_stock'),
    addStockSold: db.prepare(`
        INSERT INTO shop_stock (item_id, sold) VALUES (?, ?)
        ON CONFLICT(item_id) DO UPDATE SET sold = sold + excluded.sold
    `),

    // ---- cooldowns ----
    getCooldown: db.prepare('SELECT * FROM cooldowns WHERE user_jid=? AND action=?'),
    setCooldown: db.prepare('INSERT OR REPLACE INTO cooldowns (user_jid, action, expires_at) VALUES (?, ?, ?)'),
    delCooldown: db.prepare('DELETE FROM cooldowns WHERE user_jid=? AND action=?'),

    // ---- group_roles ----
    addGroupRole: db.prepare(`
        INSERT OR REPLACE INTO group_roles (group_jid, user_jid, role_name, color, assigned_by, assigned_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `),
    removeGroupRole: db.prepare('DELETE FROM group_roles WHERE group_jid=? AND user_jid=? AND role_name=? COLLATE NOCASE'),
    listUserRoles: db.prepare('SELECT * FROM group_roles WHERE group_jid=? AND user_jid=?'),
    listGroupRoles: db.prepare('SELECT * FROM group_roles WHERE group_jid=? ORDER BY assigned_at ASC'),

    // ---- allowed_groups ----
    addAllowedGroup: db.prepare(`
        INSERT OR REPLACE INTO allowed_groups (group_jid, name, added_by, added_at, notes)
        VALUES (?, ?, ?, ?, ?)
    `),
    removeAllowedGroup: db.prepare('DELETE FROM allowed_groups WHERE group_jid=?'),
    getAllowedGroup: db.prepare('SELECT * FROM allowed_groups WHERE group_jid=?'),
    listAllowedGroups: db.prepare('SELECT * FROM allowed_groups ORDER BY added_at DESC'),
    countAllowedGroups: db.prepare('SELECT COUNT(*) as total FROM allowed_groups'),

    // ---- activity_hourly ----
    bumpHourMessage: db.prepare(`
        INSERT INTO activity_hourly (hour_ts, messages, commands) VALUES (?, 1, 0)
        ON CONFLICT(hour_ts) DO UPDATE SET messages = messages + 1
    `),
    bumpHourCommand: db.prepare(`
        INSERT INTO activity_hourly (hour_ts, messages, commands) VALUES (?, 0, 1)
        ON CONFLICT(hour_ts) DO UPDATE SET commands = commands + 1
    `),
    hourlySince: db.prepare('SELECT hour_ts, messages, commands FROM activity_hourly WHERE hour_ts >= ? ORDER BY hour_ts ASC'),
    pruneHourly: db.prepare('DELETE FROM activity_hourly WHERE hour_ts < ?'),

    // ---- auctions ----
    createAuction: db.prepare(`
        INSERT INTO auctions (group_jid, seller_jid, item_id, quantity, start_price, current_bid, current_bidder, ends_at, status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 'active', ?)
    `),
    getAuction: db.prepare('SELECT * FROM auctions WHERE id=?'),
    listActiveAuctionsInGroup: db.prepare(`SELECT * FROM auctions WHERE group_jid=? AND status='active' ORDER BY ends_at ASC`),
    listExpiredActive: db.prepare(`SELECT * FROM auctions WHERE status='active' AND ends_at<=?`),
    placeBid: db.prepare('UPDATE auctions SET current_bid=?, current_bidder=?, ends_at=? WHERE id=?'),
    closeAuction: db.prepare('UPDATE auctions SET status=? WHERE id=?'),
};

// Buang data statistik per jam yang lebih tua dari 30 hari
try { stmts.pruneHourly.run(Math.floor(Date.now() / 3600000) - 24 * 30); } catch {}

// ============================================================
// GRACEFUL SHUTDOWN
// ============================================================
process.on('SIGINT', () => {
    try { db.close(); } catch {}
    process.exit(0);
});
process.on('SIGTERM', () => {
    try { db.close(); } catch {}
    process.exit(0);
});

module.exports = { db, stmts };