const { stmts } = require('./db');
const { normalizeJid, jidToNumber } = require('./helpers');
const logger = require('./logger');

const ROLES = Object.freeze({
    PRIMARY: 'primary',
    COOWNER: 'coowner',
    PUBLIC: 'public',
});

const PERMISSIONS = {
    [ROLES.PRIMARY]: ['*'],
    [ROLES.COOWNER]: [
        'config:welcome', 'config:goodbye', 'config:banner', 'config:features', 'config:moderation',
        'cmd:warn', 'cmd:resetwarn', 'cmd:warnlist', 'cmd:kick', 'cmd:promote', 'cmd:demote', 'cmd:tagall', 'cmd:open', 'cmd:close', 'cmd:linkgrup',
        'cmd:ping', 'cmd:help', 'cmd:config', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:resetai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        'cmd:daily', 'cmd:work', 'cmd:transfer', 'cmd:saldo', 'cmd:balance', 'cmd:lb', 'cmd:leaderboard',
        'cmd:mancing', 'cmd:nanem', 'cmd:tambang', 'cmd:inventory', 'cmd:inv', 'cmd:jual',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:addrole', 'cmd:delrole', 'cmd:roles', 'cmd:myroles'
    ],
    [ROLES.PUBLIC]: [
        'cmd:ping', 'cmd:help', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        'cmd:daily', 'cmd:work', 'cmd:transfer', 'cmd:saldo', 'cmd:balance', 'cmd:lb', 'cmd:leaderboard',
        'cmd:mancing', 'cmd:nanem', 'cmd:tambang', 'cmd:inventory', 'cmd:inv', 'cmd:jual',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:myroles', 'cmd:roles'
    ],
};

// WhatsApp bisa mengirim ID tersembunyi (@lid) alih-alih nomor HP
const lidToNumber = new Map();
function rememberLid(jid, altJid) {
    if (jid?.endsWith('@lid') && altJid?.endsWith('@s.whatsapp.net')) lidToNumber.set(jidToNumber(jid), jidToNumber(altJid));
}

function getRole(userJid, botConfig) {
    const jid = normalizeJid(userJid);
    if (!jid) return ROLES.PUBLIC;

    const id = jidToNumber(jid);
    const num = (lidToNumber.get(id) || id).replace(/\D/g, '');
    if (!num) return ROLES.PUBLIC;

    const ownerNum = String(botConfig?.owner?.number || '').replace(/\D/g, '');
    if (ownerNum && num === ownerNum) return ROLES.PRIMARY;

    const multi = Array.isArray(botConfig?.owner?.multi) ? botConfig.owner.multi : [];
    for (const m of multi) {
        if (String(m).replace(/\D/g, '') === num) return ROLES.PRIMARY;
    }

    try {
        const row = stmts.getRole.get(jid);
        if (row?.role === ROLES.COOWNER) return ROLES.COOWNER;
    } catch (e) {}

    return ROLES.PUBLIC;
}

function hasPermission(role, permission) {
    if (role === ROLES.PRIMARY) return true;
    const perms = PERMISSIONS[role] || PERMISSIONS[ROLES.PUBLIC];
    if (perms.includes('*')) return true;
    if (perms.includes(permission)) return true;
    const [scope] = permission.split(':');
    if (perms.includes(`${scope}:*`)) return true;
    return false;
}

function setCoowner(userJid, grantedBy) {
    const jid = normalizeJid(userJid);
    if (!jid) throw new Error('JID tidak valid.');
    const grantorJid = normalizeJid(grantedBy) || null;
    stmts.setRole.run(jid, ROLES.COOWNER, grantorJid, Date.now());
    return jid;
}

function removeCoowner(userJid) {
    const jid = normalizeJid(userJid);
    if (!jid) return false;
    const res = stmts.delRole.run(jid);
    return res.changes > 0;
}

function listCoowners() {
    try { return stmts.listByRole.all(ROLES.COOWNER) || []; } catch { return []; }
}

module.exports = { rememberLid, ROLES, PERMISSIONS, getRole, hasPermission, setCoowner, removeCoowner, listCoowners };