const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatDate, formatNumber } = require('./helpers');
const logger = require('./logger');
const roles = require('./roles');
const { cardImage } = require('./menu');
const items = require('./items');

function trackMessage(msg) {
    try {
        const groupJid = msg.key.remoteJid;
        if (!groupJid?.endsWith('@g.us')) return;
        const sender = msg.key.participant || msg.key.remoteJid;
        if (!sender) return;

        const jid = normalizeJid(sender);
        if (!jid) return;

        stmts.upsertMember.run(groupJid, jid, Date.now(), Date.now());
        const m = msg.message;
        if (!m) return;

        if (m.audioMessage) stmts.incVN.run(Date.now(), groupJid, jid);
        else if (m.stickerMessage) stmts.incSticker.run(Date.now(), groupJid, jid);
        else if (m.imageMessage || m.videoMessage || m.documentMessage) {
            stmts.incMedia.run(Date.now(), groupJid, jid);
            stmts.incMessage.run(Date.now(), groupJid, jid);
        } else stmts.incMessage.run(Date.now(), groupJid, jid);
    } catch (e) {
        logger.debug({ err: e.message }, 'trackMessage error');
    }
}

function trackJoin(groupJid, userJid) {
    try {
        const jid = normalizeJid(userJid);
        if (!jid) return;
        stmts.upsertMember.run(groupJid, jid, Date.now(), Date.now());
    } catch (e) {
        logger.debug({ err: e.message }, 'trackJoin error');
    }
}

function formatDays(ms) {
    const days = Math.floor(ms / (24 * 60 * 60 * 1000));
    if (days === 0) {
        const hours = Math.floor(ms / (60 * 60 * 1000));
        if (hours === 0) return `${Math.floor(ms / 60000)} menit`;
        return `${hours} jam`;
    }
    const years = Math.floor(days / 365);
    const remDays = days % 365;
    if (years > 0) return `${years} tahun ${remDays} hari`;
    return `${days} hari`;
}

// Foto profil WA saat ini. null kalau tidak ada atau disembunyikan lewat privasi.
async function profilePicture(sock, jids) {
    for (const jid of new Set(jids.filter(Boolean))) {
        try {
            const url = await sock.profilePictureUrl(jid, 'image');
            if (url) return url;
        } catch {}
    }
    return null;
}

// Pengganti kalau pengguna tidak punya foto: PP bot di WA, lalu gambar kartu menu
async function botPicture(sock, botConfig) {
    const botJid = sock.user?.id && `${sock.user.id.split('@')[0].split(':')[0]}@s.whatsapp.net`;
    const url = await profilePicture(sock, [botJid]);
    return url ? { url } : cardImage(botConfig);
}

async function cmdProfile(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || sender;
    const targetJid = normalizeJid(target);
    const targetNum = jidToNumber(targetJid);

    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Perintah ini hanya untuk grup.' });

    let groupName = 'grup ini', memberCount = 0, meta = null;
    try { meta = await sock.groupMetadata(from); groupName = meta?.subject || groupName; memberCount = meta?.participants?.length || 0; } catch {}

    const member = stmts.getMember.get(from, targetJid);
    const economy = stmts.getEconomy.get(targetJid);
    const groupRoles = stmts.listUserRoles.all(from, targetJid);
    const roleBadges = groupRoles.map((r) => `\`${r.role_name}\``).join(' ') || '_Tidak ada role_';

    const botRole = roles.getRole(targetJid, botConfig);
    const botRoleBadge = { [roles.ROLES.PRIMARY]: '👑 Primary Owner', [roles.ROLES.COOWNER]: '🥈 Co-Owner', [roles.ROLES.SUPERVISOR]: '🛡️ Supervisor', [roles.ROLES.PUBLIC]: '👤 Public' }[botRole];

    let groupAdminBadge = '';
    if (meta) {
        const p = meta.participants.find((x) => x.id === targetJid || x.id.split('@')[0] === targetNum);
        if (p?.admin === 'superadmin') groupAdminBadge = '👑 Super Admin';
        else if (p?.admin === 'admin') groupAdminBadge = '🛡️ Admin Grup';
    }

    const joinedAt = member?.joined_at || Date.now();
    const daysInGroup = formatDays(Date.now() - joinedAt);

    const invRows = stmts.listInventory.all(targetJid);
    const enrichedInv = invRows.map((r) => ({ ...r, meta: items.getItemMeta(r.item_id) })).filter((r) => r.meta);
    enrichedInv.sort((a, b) => items.TIERS[b.meta.tier].order - items.TIERS[a.meta.tier].order || b.meta.value - a.meta.value);
    const priciestItem = enrichedInv[0];
    const cheapestItem = enrichedInv[enrichedInv.length - 1];
    const itemBlock = enrichedInv.length
        ? `🎒 *Total item:* ${enrichedInv.length} jenis\n🏆 *Termahal/langka:* ${items.TIERS[priciestItem.meta.tier].emoji} ${priciestItem.meta.name}${cheapestItem.meta.id !== priciestItem.meta.id ? `\n🔹 *Termurah:* ${cheapestItem.meta.name}` : ''}`
        : `🎒 *Inventory:* kosong`;

    const txt = `╭━━━「 👤 *PROFIL USER* 」━━━╮\n\n📛 *Nama:* @${targetNum}\n🏷️ *Role bot:* ${botRoleBadge}\n${groupAdminBadge ? `🛡️ *Status grup:* ${groupAdminBadge}\n` : ''}🎭 *Role grup:* ${roleBadges}\n\n╭━━━「 📊 *STATISTIK GRUP* 」━━━╮\n\n📅 *Di grup:* ${daysInGroup}\n💬 *Total pesan:* ${formatNumber(member?.message_count || 0)}\n🎤 *Voice note:* ${formatNumber(member?.vn_count || 0)}\n🖼️ *Stiker:* ${formatNumber(member?.sticker_count || 0)}\n📎 *Media:* ${formatNumber(member?.media_count || 0)}\n⏰ *Terakhir aktif:* ${member?.last_active ? formatDate(member.last_active) : '-'}\n\n╭━━━「 💰 *EKONOMI* 」━━━╮\n\n💰 *Saldo:* ${formatNumber(economy?.balance || 0)} koin\n🔥 *Streak daily:* ${economy?.daily_streak || 0} hari\n📈 *Total earned:* ${formatNumber(economy?.total_earned || 0)} koin\n${itemBlock}\n\n╰━━━━━━━━━━━━━━━━━━━━━━╯`;

    const mentioned = ctxInfo?.mentionedJid?.[0];
    const altJid = mentioned ? null : msg.key.participantAlt;
    const pp = await profilePicture(sock, [target, altJid, targetJid]);
    const image = pp ? { url: pp } : await botPicture(sock, botConfig);
    if (image) {
        try { return await sock.sendMessage(from, { image, caption: txt, mentions: [targetJid] }); } catch {}
    }
    await sock.sendMessage(from, { text: txt, mentions: [targetJid] });
}

async function cmdTopMember(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    const rows = stmts.topMembers.all(from, 10);
    if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada data member.' });

    let txt = `🏆 *TOP 10 MEMBER AKTIF*\n\n`;
    const mentions = [];
    rows.forEach((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
        txt += `${medal} @${jidToNumber(r.user_jid)} — *${r.message_count}* pesan (🎤${r.vn_count} 🖼️${r.sticker_count})\n`;
        mentions.push(r.user_jid);
    });
    await sock.sendMessage(from, { text: txt, mentions });
}

async function cmdOldMember(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    const rows = stmts.oldestMembers.all(from, 10);
    if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada data member.' });

    let txt = `📅 *10 MEMBER TERLAMA DI GRUP*\n\n`;
    const mentions = [];
    rows.forEach((r, i) => {
        txt += `${i + 1}. @${jidToNumber(r.user_jid)} — *${formatDays(Date.now() - r.joined_at)}*\n`;
        mentions.push(r.user_jid);
    });
    await sock.sendMessage(from, { text: txt, mentions });
}

module.exports = { trackMessage, trackJoin, cmdProfile, cmdTopMember, cmdOldMember, profilePicture, botPicture };