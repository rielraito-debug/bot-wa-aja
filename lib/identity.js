// WhatsApp kini sering memakai LID (xxx@lid), bukan nomor HP. Modul ini
// menerjemahkan LID ke nomor supaya owner, saldo, warn, dll. tetap konsisten.
const { normalizeJid } = require('./helpers');

async function resolvePn(sock, jid) {
    if (!jid || !jid.endsWith('@lid')) return jid;
    try {
        const pn = await sock.signalRepository?.lidMapping?.getPNForLID(jid);
        return pn ? normalizeJid(pn) : jid;
    } catch {
        return jid;
    }
}

async function prepareMessage(sock, msg, normalizeContent) {
    const content = (normalizeContent ? normalizeContent(msg.message) : msg.message) || msg.message;
    const { key } = msg;
    const native = key.participant || key.remoteJid;
    const alt = key.participant ? key.participantAlt : key.remoteJidAlt;
    const senderJid = normalizeJid(alt && !alt.endsWith('@lid') ? alt : await resolvePn(sock, native));

    const message = { ...content };
    for (const [type, value] of Object.entries(message)) {
        const info = value?.contextInfo;
        if (!info) continue;
        const contextInfo = { ...info };
        if (info.mentionedJid) contextInfo.mentionedJid = await Promise.all(info.mentionedJid.map((j) => resolvePn(sock, j)));
        if (info.participant) contextInfo.participant = await resolvePn(sock, info.participant);
        message[type] = { ...value, contextInfo };
    }
    return { ...msg, message, senderJid };
}

module.exports = { resolvePn, prepareMessage };
