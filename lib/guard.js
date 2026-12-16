// Penjaga grup: verifikasi member baru, anti-delete, dan .mute. Pengaturan disimpan di tabel group_flags.
const { db } = require('./db');
const auth = require('./auth');
const { normalizeJid, jidToNumber, extractText } = require('./helpers');
const logger = require('./logger');
const autoMaintenance = require('./autoMaintenance');

db.exec(`
CREATE TABLE IF NOT EXISTS group_flags (
    group_jid TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (group_jid, key)
);
CREATE TABLE IF NOT EXISTS verify_pending (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    code TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (group_jid, user_jid)
);
CREATE TABLE IF NOT EXISTS mutes (
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    until INTEGER NOT NULL,
    PRIMARY KEY (group_jid, user_jid)
);`);

const q = {
    getFlag: db.prepare('SELECT value FROM group_flags WHERE group_jid=? AND key=?'),
    setFlag: db.prepare('INSERT INTO group_flags (group_jid, key, value) VALUES (?, ?, ?) ON CONFLICT(group_jid, key) DO UPDATE SET value=excluded.value'),
    delFlag: db.prepare('DELETE FROM group_flags WHERE group_jid=? AND key=?'),
    addVerify: db.prepare('INSERT OR REPLACE INTO verify_pending (group_jid, user_jid, code, expires_at) VALUES (?, ?, ?, ?)'),
    getVerify: db.prepare('SELECT * FROM verify_pending WHERE group_jid=? AND user_jid=?'),
    delVerify: db.prepare('DELETE FROM verify_pending WHERE group_jid=? AND user_jid=?'),
    expiredVerify: db.prepare('SELECT * FROM verify_pending WHERE expires_at <= ?'),
    graceVerify: db.prepare('UPDATE verify_pending SET expires_at = MAX(expires_at, ?)'),
    setMute: db.prepare('INSERT OR REPLACE INTO mutes (group_jid, user_jid, until) VALUES (?, ?, ?)'),
    getMute: db.prepare('SELECT until FROM mutes WHERE group_jid=? AND user_jid=?'),
    delMute: db.prepare('DELETE FROM mutes WHERE group_jid=? AND user_jid=?'),
    pruneMutes: db.prepare('DELETE FROM mutes WHERE until <= ?'),
};

const getFlag = (group, key) => q.getFlag.get(group, key)?.value ?? null;
const setFlag = (group, key, value) => q.setFlag.run(group, key, String(value));
const delFlag = (group, key) => q.delFlag.run(group, key);

const VERIFY_MS = 3 * 60_000;
const MUTE_DEFAULT_MIN = 10;
const MUTE_MAX_MIN = 24 * 60;

const senderOf = (msg) => msg.key.participant || msg.key.remoteJid;
const targetOf = (msg) => {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    return info?.mentionedJid?.[0] || info?.participant || null;
};

// Owner atau admin grup
async function isAdminOrOwner(sock, groupJid, userJid, botConfig) {
    if (auth.isOwner(normalizeJid(userJid), botConfig)) return true;
    return auth.isGroupAdmin(sock, groupJid, userJid);
}

// Cek hak admin untuk perintah; membalas penolakan bila perlu
async function requireAdmin(sock, msg, botConfig) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid.endsWith('@g.us')) { await sock.sendMessage(groupJid, { text: '❌ Hanya untuk grup.' }); return false; }
    if (await isAdminOrOwner(sock, groupJid, senderOf(msg), botConfig)) return true;
    await sock.sendMessage(groupJid, { text: '⛔ Kamu harus admin grup.' });
    return false;
}

function parseOnOff(arg) {
    const a = String(arg || '').toLowerCase();
    return ['on', 'aktif', 'nyala'].includes(a) ? 'on' : ['off', 'mati', 'nonaktif'].includes(a) ? 'off' : null;
}

// ---------- Verifikasi member baru ----------
async function cmdVerifikasi(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, botConfig))) return;
    const mode = parseOnOff(args[0]);
    if (!mode) {
        return sock.sendMessage(from, { text: `🔐 *VERIFIKASI MEMBER BARU*\nStatus: *${getFlag(from, 'verify') === 'on' ? 'AKTIF' : 'MATI'}*\n\nMember baru harus mengirim kode angka dalam 3 menit, kalau tidak dikeluarkan otomatis (bot harus admin).\n\n*.verifikasi on* / *.verifikasi off*` });
    }
    setFlag(from, 'verify', mode);
    await sock.sendMessage(from, { text: mode === 'on' ? '🔐 Verifikasi member baru *AKTIF*. Pastikan bot adalah admin grup supaya bisa mengeluarkan yang tidak verifikasi.' : '🔓 Verifikasi member baru *MATI*.' });
}

async function onJoin(sock, groupJid, userJid, rng = Math.random) {
    if (getFlag(groupJid, 'verify') !== 'on') return false;
    const code = String(1000 + Math.floor(rng() * 9000));
    q.addVerify.run(groupJid, normalizeJid(userJid), code, Date.now() + VERIFY_MS);
    await sock.sendMessage(groupJid, { text: `🔐 *VERIFIKASI*\n@${jidToNumber(userJid)}, ketik angka *${code}* di grup ini dalam 3 menit. Kalau tidak, kamu akan dikeluarkan otomatis.`, mentions: [userJid] });
    return true;
}

const onLeave = (groupJid, userJid) => { q.delVerify.run(groupJid, normalizeJid(userJid)); };

// Dipanggil untuk tiap pesan grup. Mengembalikan true bila pesan itu adalah kode verifikasi yang benar.
async function checkVerify(sock, msg, text) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid.endsWith('@g.us') || !text) return false;
    const user = normalizeJid(senderOf(msg));
    const row = q.getVerify.get(groupJid, user);
    if (!row || text.trim() !== row.code) return false;
    q.delVerify.run(groupJid, user);
    await sock.sendMessage(groupJid, { text: `✅ @${jidToNumber(user)} berhasil verifikasi. Selamat bergabung!`, mentions: [senderOf(msg)] });
    return true;
}

// Keluarkan member yang tidak verifikasi sampai batas waktu
async function sweepVerify(sock, now = Date.now()) {
    for (const row of q.expiredVerify.all(now)) {
        q.delVerify.run(row.group_jid, row.user_jid);
        try {
            if (!(await auth.isBotAdmin(sock, row.group_jid))) {
                await sock.sendMessage(row.group_jid, { text: `⚠️ @${jidToNumber(row.user_jid)} tidak verifikasi, tapi bot bukan admin sehingga tidak bisa mengeluarkannya.`, mentions: [row.user_jid] });
                continue;
            }
            const [res] = (await sock.groupParticipantsUpdate(row.group_jid, [row.user_jid], 'remove')) || [];
            if (res && res.status !== '200') throw new Error(`status ${res.status}`);
            await sock.sendMessage(row.group_jid, { text: `🚪 @${jidToNumber(row.user_jid)} dikeluarkan karena tidak verifikasi.`, mentions: [row.user_jid] });
        } catch (e) {
            logger.warn({ err: e.message, group: row.group_jid }, 'kick verifikasi gagal');
        }
    }
}

// ---------- Mute ----------
async function cmdMute(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, botConfig))) return;
    const raw = targetOf(msg);
    const target = normalizeJid(raw);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.mute @user [menit]* (atau reply pesannya). Bawaan 10 menit, maks 24 jam.' });
    if (await isAdminOrOwner(sock, from, raw, botConfig)) return sock.sendMessage(from, { text: '❌ Admin dan owner tidak bisa di-mute.' });
    const n = Number(args.find((a) => /^\d+$/.test(a)));
    const minutes = Number.isInteger(n) && n > 0 ? Math.min(n, MUTE_MAX_MIN) : MUTE_DEFAULT_MIN;
    q.setMute.run(from, target, Date.now() + minutes * 60_000);
    const botAdmin = await auth.isBotAdmin(sock, from);
    await sock.sendMessage(from, { text: `🔇 @${jidToNumber(target)} di-mute *${minutes} menit*. Pesannya akan dihapus otomatis.${botAdmin ? '' : '\n⚠️ Bot belum admin, jadi belum bisa menghapus pesan.'}`, mentions: [raw] });
}

async function cmdUnmute(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, botConfig))) return;
    const raw = targetOf(msg);
    const target = normalizeJid(raw);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.unmute @user* (atau reply pesannya).' });
    const n = q.delMute.run(from, target).changes;
    await sock.sendMessage(from, { text: n ? `🔊 @${jidToNumber(target)} tidak lagi di-mute.` : `ℹ️ @${jidToNumber(target)} memang tidak sedang di-mute.`, mentions: [raw] });
}

function isMuted(groupJid, userJid, now = Date.now()) {
    const key = normalizeJid(userJid);
    const row = q.getMute.get(groupJid, key);
    if (!row) return false;
    if (row.until <= now) { q.delMute.run(groupJid, key); return false; }
    return true;
}

// ---------- Anti-delete ----------
const cache = new Map(); // "grup:idPesan" -> { sender, text, kind, ts }
const CACHE_MAX = 1500;
const CACHE_TTL_MS = 60 * 60_000;
const KINDS = { imageMessage: 'gambar', videoMessage: 'video', stickerMessage: 'stiker', audioMessage: 'audio/VN', documentMessage: 'dokumen', contactMessage: 'kontak', locationMessage: 'lokasi' };

async function cmdAntiDelete(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, botConfig))) return;
    const mode = parseOnOff(args[0]);
    if (!mode) return sock.sendMessage(from, { text: `🗑️ *ANTI-DELETE*\nStatus: *${getFlag(from, 'antidelete') === 'on' ? 'AKTIF' : 'MATI'}*\n\nBila aktif, pesan yang dihapus ditampilkan lagi di grup (hanya teks / jenis medianya). Pesan disimpan di memori maksimal 1 jam.\n\n*.antidelete on* / *.antidelete off*` });
    setFlag(from, 'antidelete', mode);
    if (mode === 'off') for (const k of cache.keys()) if (k.startsWith(`${from}:`)) cache.delete(k);
    await sock.sendMessage(from, { text: mode === 'on' ? '🗑️ Anti-delete *AKTIF*.' : '✅ Anti-delete *MATI*.' });
}

function remember(msg, text) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid?.endsWith('@g.us') || !msg.key.id || getFlag(groupJid, 'antidelete') !== 'on') return;
    const kind = Object.keys(msg.message || {}).map((k) => KINDS[k]).find(Boolean) || null;
    cache.set(`${groupJid}:${msg.key.id}`, { sender: senderOf(msg), text: String(text || extractText(msg) || '').slice(0, 500), kind, ts: Date.now() });
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
}

// true bila pesan ini adalah pesan "hapus" (sudah ditangani, tidak perlu diproses lagi)
async function onRevoke(sock, msg) {
    const pm = msg.message?.protocolMessage;
    if (!pm || !(pm.type === 0 || pm.type === 'REVOKE')) return false;
    const groupJid = msg.key.remoteJid;
    if (!groupJid?.endsWith('@g.us') || msg.key.fromMe) return true;
    const id = pm.key?.id;
    const entry = id ? cache.get(`${groupJid}:${id}`) : null;
    if (!entry) return true;
    cache.delete(`${groupJid}:${id}`);
    if (getFlag(groupJid, 'antidelete') !== 'on') return true;
    const deleter = senderOf(msg);
    const byOther = normalizeJid(deleter) !== normalizeJid(entry.sender);
    const body = entry.text ? entry.text : '';
    const media = entry.kind ? `[${entry.kind}]` : '';
    const mentions = [entry.sender, ...(byOther ? [deleter] : [])];
    await sock.sendMessage(groupJid, {
        text: `🗑️ *Pesan dihapus*\n👤 @${jidToNumber(entry.sender)}${byOther ? ` (dihapus oleh @${jidToNumber(deleter)})` : ''}\n💬 ${[media, body].filter(Boolean).join(' ') || '(kosong)'}`,
        mentions,
    });
    return true;
}

// ---------- Pewaktu ----------
let timers = [];
function start(getSock) {
    if (timers.length) return;
    const now = Date.now();
    q.graceVerify.run(now + VERIFY_MS); // bot baru menyala: beri waktu penuh, jangan langsung menendang
    timers.push(setInterval(() => {
        const sock = getSock();
        if (sock) sweepVerify(sock).catch((e) => logger.error({ err: e.message }, 'sweepVerify'));
        try { q.pruneMutes.run(Date.now()); } catch {}
        const t = Date.now();
        for (const [k, v] of cache) if (t - v.ts > CACHE_TTL_MS) cache.delete(k);
    }, 20_000));
    timers.forEach((t) => t.unref());
}
autoMaintenance.registerCleanup('antidelete-cache', (level) => { if (level !== 'soft') cache.clear(); });

module.exports = {
    getFlag, setFlag, delFlag, parseOnOff, isAdminOrOwner, requireAdmin,
    cmdVerifikasi, onJoin, onLeave, checkVerify, sweepVerify,
    cmdMute, cmdUnmute, isMuted,
    cmdAntiDelete, remember, onRevoke, start, VERIFY_MS,
};
