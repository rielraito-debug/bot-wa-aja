const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDate } = require('./helpers');
const { isOwner, isCoownerOrHigher, isGroupAdmin } = require('./auth');
const roles = require('./roles');
const logger = require('./logger');

const DEFAULT_ACTION = process.env.LOCK_ACTION || 'ignore'; // sama dengan bot, dashboard, dan .env.example
const SLEEP_BETWEEN_LEAVES_MS = 2000;

let whitelistCache = new Set();
let cacheLoadedAt = 0;
const CACHE_TTL_MS = 30_000;

function reloadCache() {
    try {
        const rows = stmts.listAllowedGroups.all();
        whitelistCache = new Set(rows.map((r) => r.group_jid));
        cacheLoadedAt = Date.now();
    } catch (e) {
        logger.error({ err: e.message }, 'reloadCache error');
    }
}

setInterval(reloadCache, CACHE_TTL_MS).unref();
reloadCache();

function isWhitelisted(groupJid) {
    if (!groupJid) return false;
    if (!groupJid.endsWith('@g.us')) return true; 
    if (Date.now() - cacheLoadedAt > CACHE_TTL_MS) reloadCache();
    return whitelistCache.has(groupJid);
}

function addToWhitelist(groupJid, name, addedBy, notes = '') {
    if (!groupJid || !groupJid.endsWith('@g.us')) throw new Error('JID grup tidak valid.');
    stmts.addAllowedGroup.run(groupJid, name || null, addedBy ? normalizeJid(addedBy) : null, Date.now(), notes || null);
    whitelistCache.add(groupJid);
}

function removeFromWhitelist(groupJid) {
    if (!groupJid) return false;
    const res = stmts.removeAllowedGroup.run(groupJid);
    whitelistCache.delete(groupJid);
    return res.changes > 0;
}

function listWhitelist() { return stmts.listAllowedGroups.all(); }
function countWhitelist() { return stmts.countAllowedGroups.get()?.total || 0; }

async function notifyOwner(sock, text, botConfig) {
    try {
        const ownerNum = botConfig?.owner?.number;
        if (!ownerNum || !sock) return;
        const ownerJid = `${String(ownerNum).replace(/\D/g, '')}@s.whatsapp.net`;
        await sock.sendMessage(ownerJid, { text });
    } catch (e) {}
}

async function handleLockedGroup(sock, groupJid, groupName, botConfig, source = 'event') {
    if (!groupJid || !groupJid.endsWith('@g.us') || isWhitelisted(groupJid)) return;
    const lockAction = botConfig?.security?.lockAction || DEFAULT_ACTION;

    await notifyOwner(sock, `🚨 *GRUP TIDAK DIIZINKAN*\n\n📛 Nama: *${groupName || '(tanpa nama)'}*\n🆔 JID: ${groupJid}\n📌 Sumber: ${source}\n⚙️ Aksi: *${lockAction.toUpperCase()}*\n\nUntuk mengizinkan, kirim:\n.addgroup ${groupJid}`, botConfig);

    if (lockAction === 'leave') {
        try {
            await sock.sendMessage(groupJid, { text: `🔒 *BOT TIDAK DIIZINKAN DI GRUP INI*\n\nGrup ini belum di-whitelist oleh owner bot. Bot akan keluar secara otomatis.` }).catch(() => {});
            await new Promise((r) => setTimeout(r, 1500));
            await sock.groupLeave(groupJid);
        } catch (e) {}
    } else if (lockAction === 'notify') {
        await sock.sendMessage(groupJid, { text: `🔒 *BOT DALAM MODE TERKUNCI*\n\nGrup ini tidak ada di whitelist owner. Bot tidak akan merespon perintah apapun di sini.` }).catch(() => {});
    }
    return true;
}

async function scanOnConnect(sock, botConfig) {
    try {
        const groups = await sock.groupFetchAllParticipating();
        const groupJids = Object.keys(groups || {});
        for (const g of Object.values(groups || {})) for (const p of g.participants || []) roles.rememberLid(p.id, p.phoneNumber);
        reloadCache();

        const locked = [];
        for (const groupJid of groupJids) {
            if (!isWhitelisted(groupJid)) locked.push({ jid: groupJid, name: groups[groupJid]?.subject || '(tanpa nama)' });
        }

        if (locked.length === 0) return { cleaned: 0, total: groupJids.length };

        const lockAction = botConfig?.security?.lockAction || DEFAULT_ACTION;
        if (lockAction === 'leave') {
            await notifyOwner(sock, `🚨 *SCAN GRUP: ${locked.length} GRUP TIDAK DIIZINKAN*\n\n` + locked.slice(0, 10).map((g, i) => `${i + 1}. *${g.name}*\n   ${g.jid}`).join('\n\n') + `\n\n⚙️ Bot akan keluar dari grup-grup tersebut.`, botConfig);
            for (const g of locked) {
                await handleLockedGroup(sock, g.jid, g.name, botConfig, 'scan-on-connect');
                await new Promise((r) => setTimeout(r, SLEEP_BETWEEN_LEAVES_MS));
            }
        }
        return { cleaned: locked.length, total: groupJids.length };
    } catch (e) {
        return { cleaned: 0, total: 0, error: e.message };
    }
}

async function cmdAddGroup(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!isCoownerOrHigher(sender, botConfig)) return sock.sendMessage(from, { text: '⛔ Hanya owner bot.' });

    const argJid = args[0]?.trim();
    if (!argJid && from.endsWith('@g.us')) {
        try {
            const meta = await sock.groupMetadata(from);
            addToWhitelist(from, meta?.subject || '(tanpa nama)', sender, 'Via WA');
            return sock.sendMessage(from, { text: `✅ *GRUP DI-WHITELIST*\n📛 ${meta?.subject || '-'}\n🆔 ${from}` });
        } catch (e) { return sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
    }
    if (argJid && argJid.endsWith('@g.us')) {
        try {
            const meta = await sock.groupMetadata(argJid);
            addToWhitelist(argJid, meta?.subject || '(tanpa nama)', sender, 'Via WA');
            return sock.sendMessage(from, { text: `✅ *GRUP DI-WHITELIST*\n📛 ${meta?.subject || '-'}\n🆔 ${argJid}` });
        } catch (e) { return sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
    }
    return sock.sendMessage(from, { text: `❌ Format: *.addgroup [JID]* atau jalankan di dalam grup.` });
}

async function cmdRemoveGroup(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!isCoownerOrHigher(sender, botConfig)) return sock.sendMessage(from, { text: '⛔ Hanya owner bot.' });

    const targetJid = args[0]?.trim() || (from.endsWith('@g.us') ? from : null);
    if (!targetJid) return sock.sendMessage(from, { text: '❌ Format: *.removegroup [JID]*' });

    if (removeFromWhitelist(targetJid)) {
        await sock.sendMessage(from, { text: `✅ *GRUP DIHAPUS DARI WHITELIST*\n🆔 ${targetJid}\nBot akan berhenti bekerja setelah restart.` });
    } else {
        await sock.sendMessage(from, { text: `ℹ️ Grup *${targetJid}* tidak ada di whitelist.` });
    }
}

async function cmdListGroups(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!isCoownerOrHigher(sender, botConfig)) return sock.sendMessage(from, { text: '⛔ Hanya owner bot.' });

    const list = listWhitelist();
    if (list.length === 0) return sock.sendMessage(from, { text: `📋 *Belum ada grup di whitelist.*` });

    let txt = `📋 *WHITELIST GRUP* (${list.length})\n\n`;
    list.slice(0, 30).forEach((g, i) => {
        txt += `${i + 1}. *${g.name || '(tanpa nama)'}*\n   📅 ${formatDate(g.added_at)}\n   🆔 ${g.group_jid}\n\n`;
    });
    if (list.length > 30) txt += `... dan ${list.length - 30} lainnya.\n`;
    await sock.sendMessage(from, { text: txt });
}

async function cmdLockStatus(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: `🔒 *STATUS LOCK*\nMode: *${botConfig?.security?.lockAction || DEFAULT_ACTION}*\nTotal di-whitelist: *${countWhitelist()}*` });

    const whitelisted = isWhitelisted(from);
    const lockAction = botConfig?.security?.lockAction || DEFAULT_ACTION;
    let meta = null;
    try { meta = await sock.groupMetadata(from); } catch {}

    const statusIcon = whitelisted ? '✅' : '🔒';
    const statusText = whitelisted ? 'DIIZINKAN' : `TIDAK DIIZINKAN (${lockAction.toUpperCase()})`;

    await sock.sendMessage(from, { text: `${statusIcon} *STATUS LOCK GRUP INI*\n\n📛 Nama: ${meta?.subject || '-'}\n🆔 JID: ${from}\n🔐 Status: *${statusText}*\n\n⚙️ Mode global: *${lockAction.toUpperCase()}*\n📋 Total di-whitelist: *${countWhitelist()}*` });
}

async function cmdSetLockAction(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!isOwner(sender, botConfig)) return sock.sendMessage(from, { text: '⛔ Hanya owner bot.' });

    const action = (args[0] || '').toLowerCase();
    if (!['leave', 'ignore', 'notify'].includes(action)) return sock.sendMessage(from, { text: `❌ Format: *.setlockaction [leave|ignore|notify]*` });

    try {
        const fs = require('fs');
        const path = require('path');
        const CONFIG_PATH = path.join(__dirname, '..', 'dashboard', 'config.json');
        const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
        if (!cfg.security) cfg.security = {};
        cfg.security.lockAction = action;
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
        await sock.sendMessage(from, { text: `✅ Mode auto-lock: *${action.toUpperCase()}*` });
    } catch (e) {
        await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` });
    }
}

module.exports = {
    isWhitelisted, addToWhitelist, removeFromWhitelist, listWhitelist, countWhitelist, reloadCache, handleLockedGroup, scanOnConnect, cmdAddGroup, cmdRemoveGroup, cmdListGroups, cmdLockStatus, cmdSetLockAction
};