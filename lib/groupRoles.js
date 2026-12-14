const { stmts } = require('./db');
const { normalizeJid, jidToNumber } = require('./helpers');
const { isGroupAdmin } = require('./auth');
const roles = require('./roles');
const logger = require('./logger');

const MAX_ROLES_PER_GROUP = 20;
const MAX_ROLE_NAME_LENGTH = 24;

async function cmdAddRole(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    
    const sender = msg.key.participant || msg.key.remoteJid;
    const userRole = roles.getRole(sender, botConfig);
    const isAdmin = await isGroupAdmin(sock, from, normalizeJid(sender));
    
    if (!isAdmin && userRole === roles.ROLES.PUBLIC) {
        return sock.sendMessage(from, { text: '⛔ Hanya admin grup atau co-owner.' });
    }

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
    const roleName = args.filter((a) => !a.startsWith('@')).join(' ').trim();

    if (!target || !roleName) return sock.sendMessage(from, { text: '❌ Format: *.addrole @user [nama role]*' });
    if (roleName.length > MAX_ROLE_NAME_LENGTH) return sock.sendMessage(from, { text: `❌ Nama role maksimal ${MAX_ROLE_NAME_LENGTH} karakter.` });

    const targetJid = normalizeJid(target);
    const groupRoles = stmts.listGroupRoles.all(from);
    const sameName = groupRoles.find((r) => r.role_name.toLowerCase() === roleName.toLowerCase());
    if (!sameName && new Set(groupRoles.map((r) => r.role_name.toLowerCase())).size >= MAX_ROLES_PER_GROUP) return sock.sendMessage(from, { text: `❌ Maksimal ${MAX_ROLES_PER_GROUP} role per grup.` });

    const existing = stmts.listUserRoles.all(from, targetJid).find((r) => r.role_name.toLowerCase() === roleName.toLowerCase());
    if (existing) return sock.sendMessage(from, { text: `ℹ️ @${jidToNumber(targetJid)} sudah punya role *${roleName}*.`, mentions: [targetJid] });

    stmts.addGroupRole.run(from, targetJid, sameName?.role_name || roleName, '#a78bfa', normalizeJid(sender), Date.now());

    await sock.sendMessage(from, { text: `✅ Role *${roleName}* diberikan kepada @${jidToNumber(targetJid)}.`, mentions: [targetJid] });
}

async function cmdDelRole(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    
    const sender = msg.key.participant || msg.key.remoteJid;
    const userRole = roles.getRole(sender, botConfig);
    const isAdmin = await isGroupAdmin(sock, from, normalizeJid(sender));
    
    if (!isAdmin && userRole === roles.ROLES.PUBLIC) return sock.sendMessage(from, { text: '⛔ Hanya admin grup atau co-owner.' });

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
    const roleName = args.filter((a) => !a.startsWith('@')).join(' ').trim();

    if (!target || !roleName) return sock.sendMessage(from, { text: '❌ Format: *.delrole @user [nama role]*' });

    const targetJid = normalizeJid(target);
    const res = stmts.removeGroupRole.run(from, targetJid, roleName);
    
    if (res.changes === 0) return sock.sendMessage(from, { text: `ℹ️ @${jidToNumber(targetJid)} tidak punya role *${roleName}*.`, mentions: [targetJid] });

    await sock.sendMessage(from, { text: `✅ Role *${roleName}* dicabut dari @${jidToNumber(targetJid)}.`, mentions: [targetJid] });
}

async function cmdListRoles(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });

    const all = stmts.listGroupRoles.all(from);
    if (all.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada role di grup ini.' });

    const grouped = new Map();
    for (const r of all) {
        if (!grouped.has(r.role_name)) grouped.set(r.role_name, []);
        grouped.get(r.role_name).push(r);
    }

    let txt = `🎭 *DAFTAR ROLE DI GRUP* (${grouped.size} role)\n\n`;
    for (const [roleName, members] of grouped.entries()) {
        txt += `*${roleName}* (${members.length})\n`;
        for (const m of members) txt += `  • @${jidToNumber(m.user_jid)}\n`;
        txt += `\n`;
    }

    await sock.sendMessage(from, { text: txt, mentions: all.map((r) => r.user_jid) });
}

async function cmdMyRoles(sock, msg, args) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || msg.key.participant || msg.key.remoteJid;
    const targetJid = normalizeJid(target);

    const userRoles = stmts.listUserRoles.all(from, targetJid);
    if (userRoles.length === 0) return sock.sendMessage(from, { text: `🎭 @${jidToNumber(targetJid)} belum punya role.`, mentions: [targetJid] });

    let txt = `🎭 *ROLE @${jidToNumber(targetJid)}*\n\n`;
    for (const r of userRoles) txt += `• \`${r.role_name}\`\n`;

    await sock.sendMessage(from, { text: txt, mentions: [targetJid] });
}

module.exports = { cmdAddRole, cmdDelRole, cmdListRoles, cmdMyRoles };