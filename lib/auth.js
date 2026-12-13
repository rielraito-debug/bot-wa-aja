const { jidToNumber } = require('./helpers');
const roles = require('./roles');

let cachedOwners = new Set();

function reloadOwners(botConfig) {
    cachedOwners.clear();
    const ownerNum = botConfig?.owner?.number;
    if (ownerNum) cachedOwners.add(String(ownerNum).replace(/\D/g, ''));
    const multi = botConfig?.owner?.multi || [];
    for (const num of multi) {
        if (num) cachedOwners.add(String(num).replace(/\D/g, ''));
    }
}

function isOwner(jid, botConfig) {
    return roles.getRole(jid, botConfig) === roles.ROLES.PRIMARY;
}

function isPrimaryOwner(jid, botConfig) {
    return roles.getRole(jid, botConfig) === roles.ROLES.PRIMARY;
}

function isCoownerOrHigher(jid, botConfig) {
    const role = roles.getRole(jid, botConfig);
    return role === roles.ROLES.PRIMARY || role === roles.ROLES.COOWNER;
}

function canDo(jid, permission, botConfig) {
    const role = roles.getRole(jid, botConfig);
    return roles.hasPermission(role, permission);
}

async function isGroupAdmin(sock, groupJid, userJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);
        const participant = meta.participants.find(
            (p) => p.id === userJid || p.id.split('@')[0] === userJid.split('@')[0]
        );
        if (!participant) return false;
        return participant.admin === 'admin' || participant.admin === 'superadmin';
    } catch { return false; }
}

async function isBotAdmin(sock, groupJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);
        const botId = sock.user?.id;
        if (!botId) return false;
        const botNum = botId.split('@')[0].split(':')[0];
        const bot = meta.participants.find((p) => p.id.split('@')[0].split(':')[0] === botNum);
        if (!bot) return false;
        return bot.admin === 'admin' || bot.admin === 'superadmin';
    } catch { return false; }
}

module.exports = { reloadOwners, isOwner, isPrimaryOwner, isCoownerOrHigher, canDo, isGroupAdmin, isBotAdmin };