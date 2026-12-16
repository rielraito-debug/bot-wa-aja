// Log pelanggaran grup (filter kata kasar, anti-virtex, anti-link, anti-spam, anti-promosi) yang bisa dilihat admin
const { db } = require('./db');
const { jidToNumber, normalizeJid } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS violations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    reason TEXT NOT NULL,
    detail TEXT,
    at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_violations_group ON violations(group_jid, at DESC);`);
const q = {
    add: db.prepare('INSERT INTO violations (group_jid, user_jid, reason, detail, at) VALUES (?, ?, ?, ?, ?)'),
    recent: db.prepare('SELECT * FROM violations WHERE group_jid=? ORDER BY id DESC LIMIT ?'),
    byUser: db.prepare('SELECT reason, COUNT(*) AS n FROM violations WHERE group_jid=? GROUP BY reason ORDER BY n DESC'),
    prune: db.prepare('DELETE FROM violations WHERE at < ?'),
};
const KEEP_MS = 90 * 24 * 3600 * 1000;

function log(groupJid, userJid, reason, detail = '') {
    try {
        q.add.run(groupJid, normalizeJid(userJid), String(reason).slice(0, 80), String(detail || '').replace(/\s+/g, ' ').slice(0, 120), Date.now());
        if (Math.random() < 0.02) q.prune.run(Date.now() - KEEP_MS); // bersih-bersih sesekali
    } catch {}
}

const fmtTime = (ts) => new Date(ts + 8 * 3600_000).toISOString().slice(5, 16).replace('T', ' ');

async function cmdPelanggaran(sock, msg, args) {
    const from = msg.key.remoteJid;
    const n = Math.min(30, Math.max(1, parseInt(args[0], 10) || 10));
    const rows = q.recent.all(from, n);
    if (!rows.length) return sock.sendMessage(from, { text: '✅ Belum ada pelanggaran tercatat di grup ini.' });
    const summary = q.byUser.all(from).map((r) => `${r.reason}: ${r.n}`).join(' • ');
    const lines = rows.map((r) => `• ${fmtTime(r.at)} @${jidToNumber(r.user_jid)} — ${r.reason}${r.detail ? ` _("${r.detail.slice(0, 40)}")_` : ''}`);
    await sock.sendMessage(from, {
        text: `🚨 *LOG PELANGGARAN* (${rows.length} terbaru)\n\n${lines.join('\n')}\n\n📊 Total per jenis: ${summary}`,
        mentions: [...new Set(rows.map((r) => r.user_jid))],
    });
}

module.exports = { log, cmdPelanggaran };
