// Log pelanggaran grup (filter, anti-virtex, anti-link, anti-spam, warn manual) yang bisa dilihat admin
const { db } = require('./db');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS violations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    reason TEXT NOT NULL,
    at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_violations_group ON violations(group_jid, at DESC);`);

const q = {
    add: db.prepare('INSERT INTO violations (group_jid, user_jid, reason, at) VALUES (?, ?, ?, ?)'),
    prune: db.prepare('DELETE FROM violations WHERE at < ?'),
    recent: db.prepare('SELECT user_jid, reason, at FROM violations WHERE group_jid=? ORDER BY at DESC LIMIT ?'),
    top: db.prepare('SELECT user_jid, COUNT(*) AS n FROM violations WHERE group_jid=? AND at > ? GROUP BY user_jid ORDER BY n DESC LIMIT 5'),
    byReason: db.prepare('SELECT reason, COUNT(*) AS n FROM violations WHERE group_jid=? AND at > ? GROUP BY reason ORDER BY n DESC LIMIT 5'),
    total: db.prepare('SELECT COUNT(*) AS n FROM violations WHERE group_jid=? AND at > ?'),
};
const RETENTION_MS = 30 * 86400_000;
const WEEK_MS = 7 * 86400_000;

function log(groupJid, userJid, reason) {
    try {
        const now = Date.now();
        q.add.run(groupJid, normalizeJid(userJid), String(reason).slice(0, 80), now);
        if (Math.random() < 0.02) q.prune.run(now - RETENTION_MS);
    } catch { /* log tidak boleh mengganggu moderasi */ }
}

const wita = (t) => new Date(t + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ');

async function cmdLog(sock, msg, args, ctx, botConfig) {
    const { adminOnly } = require('./filters'); // ditunda: filters memuat moderation yang memuat modul ini
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    if (!(await adminOnly(sock, msg, botConfig))) return;
    const since = Date.now() - WEEK_MS;
    const total = q.total.get(from, since).n;
    if (!total) return sock.sendMessage(from, { text: '✅ Tidak ada pelanggaran tercatat 7 hari terakhir.' });

    const n = Math.min(15, Math.max(1, Number(args[0]) || 10));
    const recent = q.recent.all(from, n);
    const top = q.top.all(from, since);
    const reasons = q.byReason.all(from, since);
    const mentions = [...new Set([...recent, ...top].map((r) => r.user_jid))];
    const txt = `🛡️ *LOG PELANGGARAN* (7 hari: ${formatNumber(total)})\n\n`
        + `*Jenis terbanyak*\n${reasons.map((r) => `• ${r.reason}: ${r.n}x`).join('\n')}\n\n`
        + `*Pelanggar terbanyak*\n${top.map((r, i) => `${i + 1}. @${jidToNumber(r.user_jid)} — ${r.n}x`).join('\n')}\n\n`
        + `*${recent.length} terbaru* (WITA)\n${recent.map((r) => `• ${wita(r.at)} @${jidToNumber(r.user_jid)} — ${r.reason}`).join('\n')}`;
    await sock.sendMessage(from, { text: txt, mentions });
}

module.exports = { log, cmdLog };
