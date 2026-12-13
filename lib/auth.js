const { findParticipant } = require('./helpers');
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
        return !!findParticipant(meta, userJid)?.admin;
    } catch { return false; }
}

async function isBotAdmin(sock, groupJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);
        const bot = findParticipant(meta, sock.user?.id) || findParticipant(meta, sock.user?.lid);
        return !!bot?.admin;
    } catch { return false; }
}

// ID member sesuai format grup (LID/nomor) untuk aksi kick/promote/demote.
async function participantId(sock, groupJid, jid) {
    try {
        return findParticipant(await sock.groupMetadata(groupJid), jid)?.id || jid;
    } catch { return jid; }
}

module.exports = { reloadOwners, isOwner, isPrimaryOwner, isCoownerOrHigher, canDo, isGroupAdmin, isBotAdmin, participantId };