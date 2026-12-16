// Ban per orang dan mode maintenance
const { db } = require('./db');
const roles = require('./roles');
const kv = require('./kv');
const { normalizeJid, jidToNumber } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS banned (
    user_jid TEXT PRIMARY KEY,
    reason TEXT,
    by TEXT,
    at INTEGER NOT NULL
)`);
const q = {
    get: db.prepare('SELECT * FROM banned WHERE user_jid=?'),
    add: db.prepare('INSERT OR REPLACE INTO banned (user_jid, reason, by, at) VALUES (?, ?, ?, ?)'),
    del: db.prepare('DELETE FROM banned WHERE user_jid=?'),
    all: db.prepare('SELECT * FROM banned ORDER BY at DESC'),
};

// Satu orang bisa muncul sebagai nomor HP atau LID, jadi cek semua nama miliknya
function isBanned(userJid) {
    const id = jidToNumber(normalizeJid(userJid));
    if (!id) return false;
    return roles.aliasesOf(id).some((a) => q.get.get(`${a}@s.whatsapp.net`));
}

function targetOf(msg) {
    const info = Object.values(msg.message || {}).find((v) => v?.contextInfo)?.contextInfo;
    return info?.mentionedJid?.[0] || info?.participant || null;
}

async function cmdBan(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const target = targetOf(msg);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.ban @user [alasan]* (atau reply pesannya)' });
    const jid = normalizeJid(target);
    if (roles.getRole(jid, botConfig) !== roles.ROLES.PUBLIC) return sock.sendMessage(from, { text: '❌ Owner dan co-owner tidak bisa di-ban.' });
    if (sock.user && [sock.user.id, sock.user.lid].some((j) => j && jidToNumber(j) === jidToNumber(jid))) return sock.sendMessage(from, { text: '❌ Tidak bisa mem-ban bot sendiri.' });
    const reason = args.filter((a) => !a.startsWith('@')).join(' ').slice(0, 100) || '-';
    q.add.run(jid, reason, normalizeJid(msg.key.participant || from), Date.now());
    await sock.sendMessage(from, { text: `🔨 @${jidToNumber(jid)} di-ban. Bot akan mengabaikan semua pesannya.\n📝 Alasan: ${reason}`, mentions: [target] });
}

async function cmdUnban(sock, msg) {
    const from = msg.key.remoteJid;
    const target = targetOf(msg);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.unban @user* (atau reply pesannya)' });
    let removed = 0;
    for (const a of roles.aliasesOf(jidToNumber(normalizeJid(target)))) removed += q.del.run(`${a}@s.whatsapp.net`).changes;
    await sock.sendMessage(from, { text: removed ? `✅ @${jidToNumber(target)} di-unban.` : `ℹ️ @${jidToNumber(target)} tidak sedang di-ban.`, mentions: [target] });
}

async function cmdBanList(sock, msg) {
    const rows = q.all.all();
    await sock.sendMessage(msg.key.remoteJid, {
        text: rows.length ? `🔨 *DAFTAR BAN* (${rows.length})\n\n${rows.map((r) => `• @${jidToNumber(r.user_jid)} — ${r.reason}`).join('\n')}` : '✅ Tidak ada yang di-ban.',
        mentions: rows.map((r) => r.user_jid),
    });
}

// ---------- Maintenance ----------
const DEFAULT_MAINT_MSG = '🛠️ Bot sedang maintenance. Coba lagi nanti ya.';
const maintenance = () => (kv.get('maintenance') === 'on');
const maintenanceMsg = () => kv.get('maintenance_msg') || DEFAULT_MAINT_MSG;
const noticed = new Map(); // chat -> waktu pemberitahuan terakhir (supaya tidak membalas tiap pesan)
function maintenanceNotice(chat, now = Date.now()) {
    if (now - (noticed.get(chat) || 0) < 30_000) return false;
    noticed.set(chat, now);
    if (noticed.size > 500) noticed.clear();
    return true;
}

async function cmdMaintenance(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'on') {
        kv.set('maintenance', 'on');
        const custom = args.slice(1).join(' ').trim().slice(0, 200);
        if (custom) kv.set('maintenance_msg', `🛠️ ${custom}`); else kv.del('maintenance_msg');
        return sock.sendMessage(from, { text: '🛠️ Mode maintenance *AKTIF*. Hanya owner dan co-owner yang bisa memakai bot.' });
    }
    if (sub === 'off') {
        kv.set('maintenance', 'off');
        return sock.sendMessage(from, { text: '✅ Mode maintenance *MATI*. Bot kembali normal.' });
    }
    await sock.sendMessage(from, { text: `🛠️ Maintenance: *${maintenance() ? 'AKTIF' : 'MATI'}*\nUbah: *.maintenance on [pesan]* / *.maintenance off*` });
}

module.exports = { isBanned, cmdBan, cmdUnban, cmdBanList, maintenance, maintenanceMsg, maintenanceNotice, cmdMaintenance };
