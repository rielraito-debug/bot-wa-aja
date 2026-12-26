const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber } = require('./helpers');
const logger = require('./logger');

const ROLES = Object.freeze({
    PRIMARY: 'primary',
    COOWNER: 'coowner',       // Co-Owner: di bawah owner, sebagian perintah owner
    SUPERVISOR: 'supervisor', // Supervisor: moderasi & pengelolaan (dulu bernama Co-Owner)
    PUBLIC: 'public',
});

// Perintah fitur tambahan; yang khusus admin grup diperiksa lagi di dalam perintahnya
const EXTRA = ['cmd:tagadmin', 'cmd:lapor', 'cmd:add', 'cmd:setnamagrup', 'cmd:setdesk', 'cmd:setppgrup', 'cmd:revoke', 'cmd:accjoin', 'cmd:pin', 'cmd:hapus', 'cmd:laporan', 'cmd:setultah', 'cmd:ultah', 'cmd:antimedia', 'cmd:antistiker', 'cmd:antitagmassal', 'cmd:antiluar', 'cmd:blacklist', 'cmd:azan', 'cmd:kompres', 'cmd:resize', 'cmd:crop', 'cmd:smeme', 'cmd:wm', 'cmd:topdf', 'cmd:gabungpdf', 'cmd:pisahpdf', 'cmd:tomp3', 'cmd:potong', 'cmd:cepat', 'cmd:lambat', 'cmd:scanqr', 'cmd:shortlink', 'cmd:ceklink', 'cmd:vn2text', 'cmd:imagine', 'cmd:perbaiki', 'cmd:caption', 'cmd:karakter', 'cmd:aireply', 'cmd:kbbi', 'cmd:wiki', 'cmd:berita', 'cmd:emas', 'cmd:resi'];

const PERMISSIONS = {
    [ROLES.PRIMARY]: ['*'],
    [ROLES.SUPERVISOR]: [
        'config:welcome', 'config:goodbye', 'config:banner', 'config:features', 'config:moderation',
        'cmd:warn', 'cmd:resetwarn', 'cmd:warnlist', 'cmd:kick', 'cmd:promote', 'cmd:demote', 'cmd:tagall', 'cmd:hidetag', 'cmd:open', 'cmd:close', 'cmd:linkgrup',
        'cmd:ping', 'cmd:help', 'cmd:config', 'cmd:setwelcome', 'cmd:setgoodbye', 'cmd:setbanner', 'cmd:toggle', 'cmd:setmaxwarn', 'cmd:setantilink', 'cmd:setantispam', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:resetai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:toimg', 'cmd:stext', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:waifu', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        
        
        'cmd:rank', 'cmd:level', 'cmd:toplevel',
        'cmd:tiktok', 'cmd:ig', 'cmd:yt', 'cmd:translate', 'cmd:terjemah', 'cmd:cuaca', 'cmd:kurs', 'cmd:remind', 'cmd:antitoxic', 'cmd:antivirtex', 'cmd:antisw', 'cmd:autoreply',
        'cmd:logpelanggaran', 'cmd:antipromo', 'cmd:ytmp3', 'cmd:tts', 'cmd:ocr', 'cmd:jadwalsholat', 'cmd:quotes', 'cmd:ban', 'cmd:unban', 'cmd:banlist',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:addrole', 'cmd:delrole', 'cmd:roles', 'cmd:myroles',
        'cmd:verifikasi', 'cmd:antidelete', 'cmd:mute', 'cmd:unmute', 'cmd:rules', 'cmd:setrules', 'cmd:kickinactive', 'cmd:jadwalgrup', 'cmd:rangkum', 'cmd:qr', 'cmd:gempa', 'cmd:note', 'cmd:todo', 'cmd:polling', 'cmd:vote', 'cmd:absen', 'cmd:hadir',
        ...EXTRA,
    ],
    [ROLES.PUBLIC]: [
        'cmd:ping', 'cmd:help', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:resetai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:toimg', 'cmd:stext', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:waifu', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        
        
        'cmd:rank', 'cmd:level', 'cmd:toplevel',
        'cmd:tiktok', 'cmd:ig', 'cmd:yt', 'cmd:translate', 'cmd:terjemah', 'cmd:cuaca', 'cmd:kurs', 'cmd:remind', 'cmd:antitoxic', 'cmd:antivirtex', 'cmd:antisw', 'cmd:autoreply',
        'cmd:logpelanggaran', 'cmd:antipromo', 'cmd:ytmp3', 'cmd:tts', 'cmd:ocr', 'cmd:jadwalsholat', 'cmd:quotes',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:myroles', 'cmd:roles',
        'cmd:verifikasi', 'cmd:antidelete', 'cmd:mute', 'cmd:unmute', 'cmd:rules', 'cmd:setrules', 'cmd:kickinactive', 'cmd:jadwalgrup', 'cmd:rangkum', 'cmd:qr', 'cmd:gempa', 'cmd:note', 'cmd:todo', 'cmd:polling', 'cmd:vote', 'cmd:absen', 'cmd:hadir',
        ...EXTRA,
    ],
};

// Co-Owner = semua hak Supervisor + sebagian perintah yang dulu khusus owner.
// Tetap khusus owner: restart, backup, setlockaction, kelola Co-Owner, dan pengaturan dashboard.
const COOWNER_EXTRA = [
    'cmd:maintenance', 'cmd:afklist', 'cmd:botstats', 'cmd:listgroups', 'cmd:addgroup', 'cmd:removegroup',
    'cmd:listcoowner', 'cmd:addsupervisor', 'cmd:removesupervisor', 'cmd:listsupervisor',
];
PERMISSIONS[ROLES.COOWNER] = [...PERMISSIONS[ROLES.SUPERVISOR], ...COOWNER_EXTRA];

const RANK = Object.freeze({ [ROLES.PUBLIC]: 0, [ROLES.SUPERVISOR]: 1, [ROLES.COOWNER]: 2, [ROLES.PRIMARY]: 3 });

// Migrasi sekali jalan: role "coowner" lama otomatis menjadi "supervisor"
try {
    db.exec('CREATE TABLE IF NOT EXISTS role_migrations (name TEXT PRIMARY KEY)');
    if (!db.prepare("SELECT 1 FROM role_migrations WHERE name='supervisor_rename'").get()) {
        db.transaction(() => {
            db.prepare("UPDATE roles SET role='supervisor' WHERE role='coowner'").run();
            db.prepare("INSERT INTO role_migrations (name) VALUES ('supervisor_rename')").run();
        })();
    }
} catch (e) { logger.error({ err: e.message }, 'migrasi role gagal'); }

// WhatsApp bisa mengirim ID tersembunyi (@lid) alih-alih nomor HP.
// Pemetaan disimpan di database supaya tetap dikenali setelah bot restart.
const lidToNumber = new Map();
try { for (const r of stmts.allLids.all()) lidToNumber.set(r.lid, r.pn); } catch (e) {}

function rememberLid(jid, altJid) {
    if (!jid?.endsWith('@lid')) return;
    const lid = jidToNumber(jid);
    const pn = altJid?.endsWith('@s.whatsapp.net') ? jidToNumber(altJid) : null;
    if (lidToNumber.has(lid) && (!pn || lidToNumber.get(lid) === pn)) return;
    // Satu akun WhatsApp = satu LID. Pemetaan yang bentrok (LID lain sudah memakai nomor ini, atau LID ini sudah
    // terhubung ke nomor lain) ditolak supaya uang/role orang lain tidak ikut tertukar. Rapikan lewat scripts/lid-fix.js.
    if (pn) {
        const pemilik = lidToNumber.get(lid);
        let bentrok = pemilik && pemilik !== pn ? `LID ${lid} sudah terhubung ke ${pemilik}` : null;
        if (!bentrok) for (const [other, p] of lidToNumber) if (p === pn && other !== lid) { bentrok = `nomor ${pn} sudah dipakai LID ${other}`; break; }
        if (bentrok) { logger.warn({ lid, pn }, `Pemetaan LID bentrok diabaikan: ${bentrok}`); return; }
    }
    lidToNumber.set(lid, pn || lidToNumber.get(lid) || null);
    try { stmts.saveLid.run(lid, pn); } catch (e) {}
}

// Kunci database selalu "<angka>@s.whatsapp.net". Saat dikirim ke WhatsApp (mention/kick),
// angka yang sebenarnya LID harus dikembalikan ke "@lid".
function toRealJid(jid) {
    if (typeof jid !== 'string' || !jid.endsWith('@s.whatsapp.net')) return jid;
    const id = jidToNumber(jid);
    return lidToNumber.has(id) ? `${id}@lid` : jid;
}

function useRealJids(sock) {
    const send = sock.sendMessage.bind(sock);
    sock.sendMessage = (jid, content, ...rest) => send(jid, content?.mentions ? { ...content, mentions: content.mentions.map(toRealJid) } : content, ...rest);
    const update = sock.groupParticipantsUpdate.bind(sock);
    sock.groupParticipantsUpdate = (jid, participants, action) => update(jid, participants.map(toRealJid), action);
}

// Semua angka milik orang yang sama (nomor HP dan LID)
function aliasesOf(id) {
    const num = lidToNumber.get(id) || id;
    let lids = [];
    try { lids = stmts.lidsByPn.all(num).map((r) => r.lid); } catch (e) {}
    return [...new Set([id, num, ...lids])];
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

    let best = ROLES.PUBLIC;
    try {
        for (const a of aliasesOf(id)) {
            const r = stmts.getRole.get(`${a}@s.whatsapp.net`)?.role;
            if (r in RANK && RANK[r] > RANK[best] && r !== ROLES.PRIMARY) best = r;
        }
    } catch (e) {}

    return best;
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

function setRole(userJid, role, grantedBy) {
    if (role !== ROLES.COOWNER && role !== ROLES.SUPERVISOR) throw new Error('Role tidak valid.');
    const jid = normalizeJid(userJid);
    if (!jid) throw new Error('JID tidak valid.');
    const grantorJid = normalizeJid(grantedBy) || null;
    stmts.setRole.run(jid, role, grantorJid, Date.now());
    return jid;
}

// Hapus role (hanya jika role-nya cocok dengan onlyRole, bila diisi)
function removeRole(userJid, onlyRole = null) {
    const jid = normalizeJid(userJid);
    if (!jid) return false;
    let removed = 0;
    for (const a of aliasesOf(jidToNumber(jid))) {
        const key = `${a}@s.whatsapp.net`;
        const row = stmts.getRole.get(key);
        if (row && (!onlyRole || row.role === onlyRole)) removed += stmts.delRole.run(key).changes;
    }
    return removed > 0;
}

const listRole = (role) => { try { return stmts.listByRole.all(role) || []; } catch { return []; } };

const setCoowner = (u, by) => setRole(u, ROLES.COOWNER, by);
const setSupervisor = (u, by) => setRole(u, ROLES.SUPERVISOR, by);
const removeCoowner = (u) => removeRole(u, ROLES.COOWNER);
const removeSupervisor = (u) => removeRole(u, ROLES.SUPERVISOR);
const listCoowners = () => listRole(ROLES.COOWNER);
const listSupervisors = () => listRole(ROLES.SUPERVISOR);

module.exports = { rememberLid, toRealJid, useRealJids, ROLES, RANK, PERMISSIONS, getRole, hasPermission, setRole, removeRole, setCoowner, setSupervisor, removeCoowner, removeSupervisor, listCoowners, listSupervisors };