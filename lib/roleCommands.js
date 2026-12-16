const roles = require('./roles');
const { normalizeJid, jidToNumber, formatDate } = require('./helpers');

const R = roles.ROLES;
const LABEL = { [R.PRIMARY]: '👑 Owner', [R.COOWNER]: '🥈 Co-Owner', [R.SUPERVISOR]: '🛡️ Supervisor', [R.PUBLIC]: '👤 Member' };
const targetOf = (msg) => {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    return info?.mentionedJid?.[0] || info?.participant;
};

// Tambah role. Pemanggil harus Owner (Co-Owner) atau Owner/Co-Owner (Supervisor) — dijaga lewat izin perintah.
function addCommand(role, cmdName, desc) {
    return async (sock, msg, args, ctx, botConfig) => {
        const from = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;
        const target = targetOf(msg);
        if (!target) return sock.sendMessage(from, { text: `❌ Format: *.${cmdName} @user* (reply/mention)` });
        const targetJid = normalizeJid(target);
        const targetNum = jidToNumber(targetJid);
        const cur = roles.getRole(targetJid, botConfig);
        if (cur === R.PRIMARY) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} adalah *owner*.`, mentions: [targetJid] });
        if (cur === role) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah ${LABEL[role]}.`, mentions: [targetJid] });
        if (roles.RANK[cur] > roles.RANK[role]) return sock.sendMessage(from, { text: `ℹ️ @${targetNum} sudah ${LABEL[cur]} (lebih tinggi dari ${LABEL[role]}).`, mentions: [targetJid] });
        try {
            roles.setRole(targetJid, role, sender);
            await sock.sendMessage(from, { text: `✅ *@${targetNum}* sekarang menjadi ${LABEL[role]}.\n\n${desc}`, mentions: [targetJid] });
        } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
    };
}

function removeCommand(role, cmdName) {
    return async (sock, msg) => {
        const from = msg.key.remoteJid;
        const target = targetOf(msg);
        if (!target) return sock.sendMessage(from, { text: `❌ Format: *.${cmdName} @user*` });
        const targetJid = normalizeJid(target);
        const targetNum = jidToNumber(targetJid);
        const ok = roles.removeRole(targetJid, role);
        await sock.sendMessage(from, { text: ok ? `✅ *@${targetNum}* sudah bukan ${LABEL[role]} lagi.` : `ℹ️ @${targetNum} bukan ${LABEL[role]}.`, mentions: [targetJid] });
    };
}

function listCommand(role) {
    return async (sock, msg) => {
        const from = msg.key.remoteJid;
        const list = role === R.COOWNER ? roles.listCoowners() : roles.listSupervisors();
        if (!list.length) return sock.sendMessage(from, { text: `📋 Belum ada ${LABEL[role]}.` });
        let txt = `📋 *DAFTAR ${LABEL[role].toUpperCase()}* (${list.length})\n\n`;
        list.forEach((r, i) => { txt += `${i + 1}. @${jidToNumber(r.user_jid)}\n   📅 ${formatDate(r.granted_at)}\n\n`; });
        await sock.sendMessage(from, { text: txt, mentions: list.map((r) => r.user_jid) });
    };
}

const cmdAddCoowner = addCommand(R.COOWNER, 'addcoowner', 'Co-Owner bisa mengelola Supervisor, whitelist grup, dan maintenance, tetapi tidak bisa restart bot, backup, reset ekonomi, atau mengubah owner.');
const cmdRemoveCoowner = removeCommand(R.COOWNER, 'removecoowner');
const cmdListCoowner = listCommand(R.COOWNER);
const cmdAddSupervisor = addCommand(R.SUPERVISOR, 'addsupervisor', 'Supervisor bisa memakai perintah moderasi & pengelolaan grup.');
const cmdRemoveSupervisor = removeCommand(R.SUPERVISOR, 'removesupervisor');
const cmdListSupervisor = listCommand(R.SUPERVISOR);

async function cmdRole(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const target = info?.mentionedJid?.[0] || info?.participant || msg.key.participant || msg.key.remoteJid;
    const targetJid = normalizeJid(target);
    const role = roles.getRole(targetJid, botConfig);
    await sock.sendMessage(from, { text: `*@${jidToNumber(targetJid)}* memiliki role: ${LABEL[role]}`, mentions: [targetJid] });
}

module.exports = { cmdAddCoowner, cmdRemoveCoowner, cmdListCoowner, cmdAddSupervisor, cmdRemoveSupervisor, cmdListSupervisor, cmdRole };
