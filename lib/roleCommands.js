const roles = require('./roles');
const { normalizeJid, jidToNumber, formatDate } = require('./helpers');

async function cmdAddCoowner(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;

    if (!target) return sock.sendMessage(from, { text: `❌ Format: *.addcoowner @user* (reply/mention)` });

    const targetJid = normalizeJid(target);
    const targetNum = jidToNumber(targetJid);

    const currentRole = roles.getRole(targetJid, botConfig);
    if (currentRole === roles.ROLES.PRIMARY) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah *primary owner*.`, mentions: [targetJid] });
    if (currentRole === roles.ROLES.COOWNER) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah *co-owner*.`, mentions: [targetJid] });

    try {
        roles.setCoowner(targetJid, sender);
        await sock.sendMessage(from, {
            text: `✅ *@${targetNum}* sekarang menjadi *co-owner*.\n\nMereka bisa config bot terbatas, tetapi tidak bisa restart bot atau ubah owner.`,
            mentions: [targetJid],
        });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdRemoveCoowner(sock, msg, args) {
    const from = msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;

    if (!target) return sock.sendMessage(from, { text: `❌ Format: *.removecoowner @user*` });
    const targetJid = normalizeJid(target);
    const targetNum = jidToNumber(targetJid);

    if (roles.removeCoowner(targetJid)) {
        await sock.sendMessage(from, { text: `✅ *@${targetNum}* sudah bukan co-owner lagi.`, mentions: [targetJid] });
    } else {
        await sock.sendMessage(from, { text: `ℹ️ @${targetNum} bukan co-owner.`, mentions: [targetJid] });
    }
}

async function cmdListCoowner(sock, msg) {
    const from = msg.key.remoteJid;
    const list = roles.listCoowners();

    if (list.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada co-owner.' });

    let txt = `📋 *DAFTAR CO-OWNER* (${list.length})\n\n`;
    const mentions = [];
    list.forEach((r, i) => {
        txt += `${i + 1}. @${jidToNumber(r.user_jid)}\n   📅 ${formatDate(r.granted_at)}\n\n`;
        mentions.push(r.user_jid);
    });
    await sock.sendMessage(from, { text: txt, mentions });
}

async function cmdRole(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    let target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant || msg.key.participant || msg.key.remoteJid;

    const targetJid = normalizeJid(target);
    const targetNum = jidToNumber(targetJid);
    const role = roles.getRole(targetJid, botConfig);

    const badge = {
        [roles.ROLES.PRIMARY]: '👑 Primary Owner',
        [roles.ROLES.COOWNER]: '🥈 Co-Owner',
        [roles.ROLES.PUBLIC]: '👤 Public',
    }[role];

    await sock.sendMessage(from, { text: `*@${targetNum}* memiliki role: ${badge}`, mentions: [targetJid] });
}

module.exports = { cmdAddCoowner, cmdRemoveCoowner, cmdListCoowner, cmdRole };