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
        'cmd:ping', 'cmd:help', 'cmd:config', 'cmd:setwelcome', 'cmd:setgoodbye', 'cmd:setbanner', 'cmd:toggle', 'cmd:setmaxwarn', 'cmd:setantilink', 'cmd:setantispam', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:resetai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:toimg', 'cmd:stext', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:waifu', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        'cmd:addtebak', 'cmd:listtebak', 'cmd:deltebak', 'cmd:tebakanime', 'cmd:tebakgambar', 'cmd:hint', 'cmd:nyerah', 'cmd:slot', 'cmd:koin', 'cmd:dadu', 'cmd:suit', 'cmd:daily', 'cmd:work', 'cmd:transfer', 'cmd:saldo', 'cmd:balance', 'cmd:lb', 'cmd:leaderboard',
        'cmd:mancing', 'cmd:nanem', 'cmd:tambang', 'cmd:dungeon', 'cmd:inventory', 'cmd:inv', 'cmd:jual',
        'cmd:shop', 'cmd:beli', 'cmd:lelang', 'cmd:bid', 'cmd:lelangaktif', 'cmd:batallelang',
        'cmd:mines', 'cmd:buka', 'cmd:cashout', 'cmd:quest', 'cmd:misi', 'cmd:bank', 'cmd:deposit', 'cmd:tarik', 'cmd:rob', 'cmd:gacha', 'cmd:pinjam', 'cmd:bayar', 'cmd:pinjaman',
        'cmd:blackjack', 'cmd:hit', 'cmd:stand', 'cmd:tebakangka', 'cmd:angka', 'cmd:rugi', 'cmd:pet', 'cmd:adopt', 'cmd:feed', 'cmd:train', 'cmd:petjual', 'cmd:rank', 'cmd:level', 'cmd:toplevel',
        'cmd:tiktok', 'cmd:ig', 'cmd:yt', 'cmd:translate', 'cmd:terjemah', 'cmd:cuaca', 'cmd:kurs', 'cmd:remind', 'cmd:antitoxic', 'cmd:antivirtex', 'cmd:antisw', 'cmd:autoreply',
        'cmd:pvp', 'cmd:harian', 'cmd:mingguan', 'cmd:jackpot', 'cmd:cerdas', 'cmd:tebakkata', 'cmd:logpelanggaran', 'cmd:antipromo', 'cmd:ytmp3', 'cmd:tts', 'cmd:ocr', 'cmd:jadwalsholat', 'cmd:quotes', 'cmd:addsoal', 'cmd:delsoal', 'cmd:listsoal', 'cmd:ban', 'cmd:unban', 'cmd:banlist',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:addrole', 'cmd:delrole', 'cmd:roles', 'cmd:myroles'
    ],
    [ROLES.PUBLIC]: [
        'cmd:ping', 'cmd:help', 'cmd:afk', 'cmd:back', 'cmd:ai', 'cmd:resetai', 'cmd:sticker', 'cmd:stiker', 'cmd:s', 'cmd:toimg', 'cmd:stext', 'cmd:hd', 'cmd:enhance', 'cmd:video', 'cmd:waifu', 'cmd:infogrup', 'cmd:member', 'cmd:spotify',
        'cmd:tebakanime', 'cmd:tebakgambar', 'cmd:hint', 'cmd:nyerah', 'cmd:slot', 'cmd:koin', 'cmd:dadu', 'cmd:suit', 'cmd:daily', 'cmd:work', 'cmd:transfer', 'cmd:saldo', 'cmd:balance', 'cmd:lb', 'cmd:leaderboard',
        'cmd:mancing', 'cmd:nanem', 'cmd:tambang', 'cmd:dungeon', 'cmd:inventory', 'cmd:inv', 'cmd:jual',
        'cmd:shop', 'cmd:beli', 'cmd:lelang', 'cmd:bid', 'cmd:lelangaktif', 'cmd:batallelang',
        'cmd:mines', 'cmd:buka', 'cmd:cashout', 'cmd:quest', 'cmd:misi', 'cmd:bank', 'cmd:deposit', 'cmd:tarik', 'cmd:rob', 'cmd:gacha', 'cmd:pinjam', 'cmd:bayar', 'cmd:pinjaman',
        'cmd:blackjack', 'cmd:hit', 'cmd:stand', 'cmd:tebakangka', 'cmd:angka', 'cmd:rugi', 'cmd:pet', 'cmd:adopt', 'cmd:feed', 'cmd:train', 'cmd:petjual', 'cmd:rank', 'cmd:level', 'cmd:toplevel',
        'cmd:tiktok', 'cmd:ig', 'cmd:yt', 'cmd:translate', 'cmd:terjemah', 'cmd:cuaca', 'cmd:kurs', 'cmd:remind', 'cmd:antitoxic', 'cmd:antivirtex', 'cmd:antisw', 'cmd:autoreply',
        'cmd:pvp', 'cmd:harian', 'cmd:mingguan', 'cmd:jackpot', 'cmd:cerdas', 'cmd:tebakkata', 'cmd:logpelanggaran', 'cmd:antipromo', 'cmd:ytmp3', 'cmd:tts', 'cmd:ocr', 'cmd:jadwalsholat', 'cmd:quotes',
        'cmd:profil', 'cmd:profile', 'cmd:stats', 'cmd:topmember', 'cmd:oldmember',
        'cmd:myroles', 'cmd:roles'
    ],
};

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

// Nomor HP asli dari sebuah JID (ID tersembunyi @lid dipetakan ke nomor lewat tabel di memori)
function numberOf(userJid) {
    const jid = normalizeJid(userJid);
    if (!jid) return '';
    const id = jidToNumber(jid);
    return (lidToNumber.get(id) || id).replace(/\D/g, '');
}

// Apakah JID ini owner utama (owner.number / owner.multi di config)? Murni di memori, TANPA query database,
// jadi aman dipanggil dari dalam fungsi SQL (better-sqlite3 melarang query lain saat sebuah query berjalan).
function isPrimaryInMemory(userJid, botConfig) {
    const num = numberOf(userJid);
    if (!num) return false;
    const ownerNum = String(botConfig?.owner?.number || '').replace(/\D/g, '');
    if (ownerNum && num === ownerNum) return true;
    const multi = Array.isArray(botConfig?.owner?.multi) ? botConfig.owner.multi : [];
    return multi.some((m) => String(m).replace(/\D/g, '') === num);
}

function getRole(userJid, botConfig) {
    const jid = normalizeJid(userJid);
    if (!jid) return ROLES.PUBLIC;

    const id = jidToNumber(jid);
    if (!numberOf(jid)) return ROLES.PUBLIC;
    if (isPrimaryInMemory(jid, botConfig)) return ROLES.PRIMARY;

    try {
        for (const a of aliasesOf(id)) {
            if (stmts.getRole.get(`${a}@s.whatsapp.net`)?.role === ROLES.COOWNER) return ROLES.COOWNER;
        }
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
    let removed = 0;
    for (const a of aliasesOf(jidToNumber(jid))) removed += stmts.delRole.run(`${a}@s.whatsapp.net`).changes;
    return removed > 0;
}

function listCoowners() {
    try { return stmts.listByRole.all(ROLES.COOWNER) || []; } catch { return []; }
}

module.exports = { rememberLid, toRealJid, useRealJids, ROLES, PERMISSIONS, getRole, isPrimaryInMemory, hasPermission, setCoowner, removeCoowner, listCoowners };