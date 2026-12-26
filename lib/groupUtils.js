const { jidToNumber } = require('./helpers');
const { isGroupAdmin, isBotAdmin, isOwner } = require('./auth');
const { stmts } = require('./db');

async function requireAdmin(sock, msg, groupJid, sender, botConfig) {
    if (!groupJid.endsWith('@g.us')) {
        await sock.sendMessage(groupJid, { text: '❌ Hanya untuk grup.' });
        return false;
    }
    if (isOwner(sender, botConfig)) return true;
    const ok = await isGroupAdmin(sock, groupJid, sender);
    if (!ok) {
        await sock.sendMessage(groupJid, { text: '⛔ Kamu harus admin grup.' });
        return false;
    }
    return true;
}

async function requireBotAdmin(sock, groupJid) {
    const ok = await isBotAdmin(sock, groupJid);
    if (!ok) {
        await sock.sendMessage(groupJid, { text: '⛔ Bot harus menjadi admin grup untuk perintah ini.' });
    }
    return ok;
}

// WhatsApp tidak melempar error saat aksi ditolak; hasilnya ada di status per peserta
async function updateParticipant(sock, groupJid, target, action) {
    const [res] = (await sock.groupParticipantsUpdate(groupJid, [target], action)) || [];
    if (res && res.status !== '200') throw new Error(`ditolak WhatsApp (status ${res.status})`);
}

async function cmdTagAll(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;

    const meta = await sock.groupMetadata(groupJid);
    const note = args.join(' ') || 'Pengumuman';
    let txt = `📢 *${note}*\n\n`;
    const mentions = [];
    for (const p of meta.participants) {
        txt += `• @${jidToNumber(p.id)}\n`;
        mentions.push(p.id);
    }
    await sock.sendMessage(groupJid, { text: txt, mentions });
}

// Tag semua member tanpa menampilkan daftar nama. Teks diambil utuh (baris baru tetap) atau dari pesan yang di-reply.
async function cmdHideTag(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    const raw = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const q = info?.quotedMessage;
    const quoted = q?.conversation || q?.extendedTextMessage?.text || q?.imageMessage?.caption || q?.videoMessage?.caption || '';
    const text = (raw.replace(/^\S+\s*/, '') || quoted).trim();
    if (!text) return sock.sendMessage(groupJid, { text: '❌ Format: *.hidetag [pesan]* atau reply pesan teks dengan *.hidetag*' });
    const meta = await sock.groupMetadata(groupJid);
    await sock.sendMessage(groupJid, { text, mentions: meta.participants.map((p) => p.id) });
}

async function cmdInfoGroup(sock, msg) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid.endsWith('@g.us')) {
        return sock.sendMessage(groupJid, { text: '❌ Hanya untuk grup.' });
    }
    const meta = await sock.groupMetadata(groupJid);
    const adminCount = meta.participants.filter((p) => p.admin).length;
    const txt =
        `📋 *INFO GRUP*\n\n` +
        `📛 Nama: ${meta.subject}\n` +
        `🆔 ID: ${meta.id}\n` +
        `👥 Total member: ${meta.participants.length}\n` +
        `👑 Admin: ${adminCount}\n` +
        `📝 Deskripsi: ${meta.desc || '-'}\n` +
        `📅 Dibuat: ${meta.creation ? new Date(meta.creation * 1000).toLocaleString('id-ID') : '-'}`;
    await sock.sendMessage(groupJid, { text: txt });
}

async function cmdMemberList(sock, msg) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid.endsWith('@g.us')) {
        return sock.sendMessage(groupJid, { text: '❌ Hanya untuk grup.' });
    }
    const meta = await sock.groupMetadata(groupJid);
    const admins = meta.participants.filter((p) => p.admin);
    const members = meta.participants.filter((p) => !p.admin);

    let txt = `👥 *DAFTAR MEMBER* (${meta.participants.length})\n\n👑 *Admin (${admins.length})*\n`;
    admins.forEach((p, i) => (txt += `${i + 1}. @${jidToNumber(p.id)}\n`));
    txt += `\n👤 *Member (${members.length})*\n`;
    members.slice(0, 60).forEach((p, i) => (txt += `${i + 1}. @${jidToNumber(p.id)}\n`));
    if (members.length > 60) txt += `... dan ${members.length - 60} lainnya.\n`;

    await sock.sendMessage(groupJid, {
        text: txt,
        mentions: [...admins, ...members.slice(0, 60)].map((p) => p.id),
    });
}

async function cmdKick(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
    if (!target) {
        return sock.sendMessage(groupJid, { text: '❌ Mention user atau reply pesan yang akan di-kick.' });
    }
    const reason = args.filter((a) => !a.startsWith('@')).join(' ') || 'tanpa alasan';
    try {
        await updateParticipant(sock, groupJid, target, 'remove');
        stmts.logKick.run(groupJid, target, reason, Date.now());
        await sock.sendMessage(groupJid, {
            text: `🚪 @${jidToNumber(target)} telah dikeluarkan.\n📌 Alasan: ${reason}`,
            mentions: [target],
        });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal kick: ${e.message}` });
    }
}

async function cmdPromote(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;

    const target = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!target) return sock.sendMessage(groupJid, { text: '❌ Mention user.' });

    try {
        await updateParticipant(sock, groupJid, target, 'promote');
        await sock.sendMessage(groupJid, {
            text: `👑 @${jidToNumber(target)} sekarang admin.`,
            mentions: [target],
        });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal: ${e.message}` });
    }
}

async function cmdDemote(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;

    const target = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid?.[0];
    if (!target) return sock.sendMessage(groupJid, { text: '❌ Mention user.' });

    try {
        await updateParticipant(sock, groupJid, target, 'demote');
        await sock.sendMessage(groupJid, {
            text: `📉 @${jidToNumber(target)} bukan lagi admin.`,
            mentions: [target],
        });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal: ${e.message}` });
    }
}

async function cmdLinkGroup(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;
    try {
        const code = await sock.groupInviteCode(groupJid);
        await sock.sendMessage(groupJid, {
            text: `🔗 *Link Undangan Grup:*\nhttps://chat.whatsapp.com/${code}`,
        });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal: ${e.message}` });
    }
}

async function cmdSetGroupOpen(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;
    try {
        await sock.groupSettingUpdate(groupJid, 'not_announcement');
        await sock.sendMessage(groupJid, { text: '🔓 Grup dibuka. Semua member bisa kirim pesan.' });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal: ${e.message}` });
    }
}

async function cmdSetGroupClose(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await requireAdmin(sock, msg, groupJid, sender, botConfig))) return;
    if (!(await requireBotAdmin(sock, groupJid))) return;
    try {
        await sock.groupSettingUpdate(groupJid, 'announcement');
        await sock.sendMessage(groupJid, { text: '🔒 Grup ditutup. Hanya admin yang bisa kirim pesan.' });
    } catch (e) {
        await sock.sendMessage(groupJid, { text: `❌ Gagal: ${e.message}` });
    }
}

module.exports = {
    cmdTagAll, cmdHideTag, cmdInfoGroup, cmdMemberList, cmdKick, cmdPromote, cmdDemote, cmdLinkGroup, cmdSetGroupOpen, cmdSetGroupClose
};