// Pengaturan akses bot: daftar blokir (.ban) dan mode maintenance
const { db } = require('./db');
const roles = require('./roles');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS banned_users (
    user_jid TEXT PRIMARY KEY,
    reason TEXT,
    banned_at INTEGER NOT NULL,
    banned_by TEXT
);
CREATE TABLE IF NOT EXISTS bot_flags (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);`);

const q = {
    add: db.prepare('INSERT OR REPLACE INTO banned_users (user_jid, reason, banned_at, banned_by) VALUES (?, ?, ?, ?)'),
    del: db.prepare('DELETE FROM banned_users WHERE user_jid=?'),
    all: db.prepare('SELECT * FROM banned_users ORDER BY banned_at DESC'),
    getFlag: db.prepare('SELECT value FROM bot_flags WHERE key=?'),
    setFlag: db.prepare('INSERT INTO bot_flags (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
};

let banned = new Set(q.all.all().map((r) => r.user_jid));
const isBanned = (jid) => banned.has(normalizeJid(jid));

function readMaint() {
    try { return JSON.parse(q.getFlag.get('maintenance')?.value || 'null') || { on: false }; } catch { return { on: false }; }
}
let maint = readMaint();
const maintenance = () => maint;

const noticeAt = new Map(); // chat -> kapan pemberitahuan maintenance terakhir dikirim
function maintenanceNotice(chat) {
    const now = Date.now();
    if (now - (noticeAt.get(chat) || 0) < 60_000) return null;
    noticeAt.set(chat, now);
    return `🛠️ *Bot sedang maintenance.*\n${maint.msg || 'Coba lagi beberapa saat lagi.'}`;
}
setInterval(() => { const now = Date.now(); for (const [k, t] of noticeAt) if (now - t > 120_000) noticeAt.delete(k); }, 120_000).unref();

const reply = (sock, msg, text, mentions = []) => sock.sendMessage(msg.key.remoteJid, { text, mentions });

function targetOf(msg) {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const raw = info?.mentionedJid?.[0] || info?.participant;
    return raw ? { raw, jid: normalizeJid(raw) } : null;
}

async function cmdBan(sock, msg, args, ctx, botConfig) {
    const t = targetOf(msg);
    if (!t) return reply(sock, msg, '❌ Format: *.ban @user [alasan]* (atau reply pesannya)');
    if (t.jid === normalizeJid(sock.user?.id)) return reply(sock, msg, '🤖 Bot tidak bisa memblokir dirinya sendiri.');
    if (roles.getRole(t.jid, botConfig) !== roles.ROLES.PUBLIC) return reply(sock, msg, '⛔ Owner, co-owner, dan supervisor tidak bisa diblokir.');
    const reason = args.filter((a) => !a.startsWith('@')).join(' ').trim().slice(0, 100) || 'tanpa alasan';
    q.add.run(t.jid, reason, Date.now(), normalizeJid(ctx.sender));
    banned.add(t.jid);
    await reply(sock, msg, `🚫 @${jidToNumber(t.jid)} diblokir. Bot akan mengabaikannya.\n📌 Alasan: ${reason}`, [t.raw]);
}

async function cmdUnban(sock, msg) {
    const t = targetOf(msg);
    if (!t) return reply(sock, msg, '❌ Format: *.unban @user* (atau reply pesannya)');
    const ok = q.del.run(t.jid).changes > 0;
    banned.delete(t.jid);
    await reply(sock, msg, ok ? `✅ @${jidToNumber(t.jid)} dibuka blokirnya.` : '❌ Orang itu tidak ada di daftar blokir.', [t.raw]);
}

async function cmdBanList(sock, msg) {
    const rows = q.all.all();
    if (!rows.length) return reply(sock, msg, '📋 Daftar blokir kosong.');
    const txt = rows.slice(0, 30).map((r, i) => `${i + 1}. @${jidToNumber(r.user_jid)} — ${r.reason || '-'}`).join('\n');
    await reply(sock, msg, `🚫 *DAFTAR BLOKIR* (${formatNumber(rows.length)})\n\n${txt}`, rows.slice(0, 30).map((r) => r.user_jid));
}

async function cmdMaintenance(sock, msg, args) {
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'on') {
        maint = { on: true, msg: args.slice(1).join(' ').trim().slice(0, 200) };
        q.setFlag.run('maintenance', JSON.stringify(maint));
        return reply(sock, msg, '🛠️ Mode maintenance *AKTIF*. Hanya owner, co-owner, dan supervisor yang bisa memakai bot.');
    }
    if (sub === 'off') {
        maint = { on: false };
        q.setFlag.run('maintenance', JSON.stringify(maint));
        return reply(sock, msg, '✅ Mode maintenance *MATI*. Bot kembali normal.');
    }
    await reply(sock, msg, `🛠️ Maintenance: *${maint.on ? 'AKTIF' : 'MATI'}*\nUbah: *.maintenance on [pesan]* atau *.maintenance off*`);
}

module.exports = { isBanned, maintenance, maintenanceNotice, cmdBan, cmdUnban, cmdBanList, cmdMaintenance };
