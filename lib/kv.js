// Penyimpanan kunci-nilai sederhana di SQLite (penanda hadiah, mode maintenance, kolam jackpot, dll.)
const { db } = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
const q = {
    get: db.prepare('SELECT value FROM kv WHERE key=?'),
    set: db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
    del: db.prepare('DELETE FROM kv WHERE key=?'),
    once: db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)'),
};

const get = (key, fallback = null) => q.get.get(key)?.value ?? fallback;
const set = (key, value) => { q.set.run(key, String(value)); };
const del = (key) => { q.del.run(key); };
// Tandai sekali saja: true jika baru ditandai sekarang, false jika sudah pernah
const once = (key) => q.once.run(key, '1').changes === 1;

module.exports = { get, set, del, once };
