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

// Owner atau Co-Owner (Supervisor TIDAK termasuk)
function isCoownerOrHigher(jid, botConfig) {
    const role = roles.getRole(jid, botConfig);
    return role === roles.ROLES.PRIMARY || role === roles.ROLES.COOWNER;
}

function canDo(jid, permission, botConfig) {
    const role = roles.getRole(jid, botConfig);
    return roles.hasPermission(role, permission);
}

// Anggota grup bisa dikenali lewat nomor HP atau ID tersembunyi (@lid), jadi cocokkan semuanya
function findParticipant(meta, ...jids) {
    const wanted = new Set(jids.filter(Boolean).map(jidToNumber));
    return meta.participants.find((p) => [p.id, p.jid, p.phoneNumber, p.lid].some((j) => j && wanted.has(jidToNumber(j))));
}

async function isGroupAdmin(sock, groupJid, userJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);
        const participant = findParticipant(meta, userJid);
        if (!participant) return false;
        return participant.admin === 'admin' || participant.admin === 'superadmin';
    } catch { return false; }
}

async function isBotAdmin(sock, groupJid) {
    try {
        const meta = await sock.groupMetadata(groupJid);
        const bot = findParticipant(meta, sock.user?.id, sock.user?.lid, sock.authState?.creds?.me?.lid);
        if (!bot) return false;
        return bot.admin === 'admin' || bot.admin === 'superadmin';
    } catch { return false; }
}

module.exports = { findParticipant, reloadOwners, isOwner, isPrimaryOwner, isCoownerOrHigher, canDo, isGroupAdmin, isBotAdmin };