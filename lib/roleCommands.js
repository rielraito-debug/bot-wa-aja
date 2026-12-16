const roles = require('./roles');
const { normalizeJid, jidToNumber, formatDate } = require('./helpers');

const LABEL = { coowner: 'co-owner', supervisor: 'supervisor' };
const INFO = {
    coowner: 'Mereka bisa memakai semua perintah supervisor plus sebagian perintah owner (maintenance, whitelist grup, kelola supervisor), tetapi tidak bisa restart, backup, reset uang, atau mengubah owner/co-owner.',
    supervisor: 'Mereka bisa moderasi dan mengelola grup, tetapi tidak bisa memakai perintah owner.',
};
const getTarget = (msg) => {
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    return ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
};

function makeAdd(role, cmdName) {
    return async function (sock, msg, args, ctx, botConfig) {
        const from = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;
        const target = getTarget(msg);
        if (!target) return sock.sendMessage(from, { text: `❌ Format: *.${cmdName} @user* (reply/mention)` });

        const targetJid = normalizeJid(target);
        const targetNum = jidToNumber(targetJid);
        const cur = roles.getRole(targetJid, botConfig);
        if (cur === roles.ROLES.PRIMARY) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah *owner*.`, mentions: [targetJid] });
        if (cur === role) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah *${LABEL[role]}*.`, mentions: [targetJid] });
        if (roles.RANK[cur] > roles.RANK[role]) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah *${LABEL[cur]}* (lebih tinggi). Cabut dulu dengan *.remove${cur}* kalau mau diturunkan.`, mentions: [targetJid] });

        try {
            (role === roles.ROLES.COOWNER ? roles.setCoowner : roles.setSupervisor)(targetJid, sender);
            await sock.sendMessage(from, { text: `✅ *@${targetNum}* sekarang menjadi *${LABEL[role]}*.\n\n${INFO[role]}`, mentions: [targetJid] });
        } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
    };
}

function makeRemove(role, cmdName) {
    return async function (sock, msg) {
        const from = msg.key.remoteJid;
        const target = getTarget(msg);
        if (!target) return sock.sendMessage(from, { text: `❌ Format: *.${cmdName} @user*` });
        const targetJid = normalizeJid(target);
        const targetNum = jidToNumber(targetJid);
        const ok = (role === roles.ROLES.COOWNER ? roles.removeCoowner : roles.removeSupervisor)(targetJid);
        await sock.sendMessage(from, { text: ok ? `✅ *@${targetNum}* sudah bukan ${LABEL[role]} lagi.` : `ℹ️ @${targetNum} bukan ${LABEL[role]}.`, mentions: [targetJid] });
    };
}

function makeList(role) {
    return async function (sock, msg) {
        const from = msg.key.remoteJid;
        const list = role === roles.ROLES.COOWNER ? roles.listCoowners() : roles.listSupervisors();
        if (list.length === 0) return sock.sendMessage(from, { text: `📋 Belum ada ${LABEL[role]}.` });
        let txt = `📋 *DAFTAR ${LABEL[role].toUpperCase()}* (${list.length})\n\n`;
        const mentions = [];
        list.forEach((r, i) => {
            txt += `${i + 1}. @${jidToNumber(r.user_jid)}\n   📅 ${formatDate(r.granted_at)}\n\n`;
            mentions.push(r.user_jid);
        });
        await sock.sendMessage(from, { text: txt, mentions });
    };
}

const cmdAddCoowner = makeAdd(roles.ROLES.COOWNER, 'addcoowner');
const cmdRemoveCoowner = makeRemove(roles.ROLES.COOWNER, 'removecoowner');
const cmdListCoowner = makeList(roles.ROLES.COOWNER);
const cmdAddSupervisor = makeAdd(roles.ROLES.SUPERVISOR, 'addsupervisor');
const cmdRemoveSupervisor = makeRemove(roles.ROLES.SUPERVISOR, 'removesupervisor');
const cmdListSupervisor = makeList(roles.ROLES.SUPERVISOR);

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
        [roles.ROLES.SUPERVISOR]: '🥉 Supervisor',
        [roles.ROLES.PUBLIC]: '👤 Public',
    }[role];

    await sock.sendMessage(from, { text: `*@${targetNum}* memiliki role: ${badge}`, mentions: [targetJid] });
}

module.exports = { cmdAddCoowner, cmdRemoveCoowner, cmdListCoowner, cmdAddSupervisor, cmdRemoveSupervisor, cmdListSupervisor, cmdRole };