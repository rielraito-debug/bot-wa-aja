// Bantuan membaca pesan: media yang dikirim / di-reply, teks utuh, dan target pengguna
const { unwrapMessage, extractText, normalizeJid } = require('./helpers');

const KINDS = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', documentMessage: 'document', stickerMessage: 'sticker' };
const MAX_BYTES = 16 * 1024 * 1024;

const contextOf = (msg) => Object.values(msg.message || {}).find((v) => v?.contextInfo)?.contextInfo;

function quotedOf(msg) {
    const info = contextOf(msg);
    return info?.quotedMessage ? unwrapMessage(info.quotedMessage) : null;
}

function quotedKey(msg, sock) {
    const info = contextOf(msg);
    if (!info?.stanzaId) return null;
    const bot = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => j.split('@')[0].split(':')[0]);
    const fromMe = bot.includes(String(info.participant || '').split('@')[0].split(':')[0]);
    return { remoteJid: msg.key.remoteJid, id: info.stanzaId, participant: info.participant, fromMe };
}

// Media dari pesan yang di-reply, atau dari pesan itu sendiri
function mediaOf(sock, msg, ...want) {
    for (const [message, quoted] of [[quotedOf(msg), true], [msg.message, false]]) {
        const key = message && Object.keys(KINDS).find((k) => message[k] && want.includes(KINDS[k]));
        if (!key) continue;
        const node = message[key];
        return {
            kind: KINDS[key], node, mime: (node.mimetype || '').split(';')[0],
            async download() {
                if (Number(node.fileLength || 0) > MAX_BYTES) throw new Error('file terlalu besar (maks 16 MB)');
                const k = quoted ? quotedKey(msg, sock) : msg.key;
                const buf = await sock.downloadMediaMessage(quoted ? { message, key: k } : msg);
                if (buf.length > MAX_BYTES) throw new Error('file terlalu besar (maks 16 MB)');
                return buf;
            },
        };
    }
    return null;
}

const quotedText = (msg) => extractText({ message: quotedOf(msg) });

// Teks setelah nama perintah, baris baru tetap utuh; kalau kosong pakai teks yang di-reply
function bodyOf(msg) {
    const raw = extractText(msg).trim().replace(/^\S+\s*/, '');
    return (raw || quotedText(msg)).trim();
}

// Target dari mention, reply, atau nomor yang diketik
function targetOf(msg, args = []) {
    const info = contextOf(msg);
    const jid = info?.mentionedJid?.[0] || info?.participant;
    if (jid) return jid;
    let num = args.join('').replace(/\D/g, '');
    if (num.startsWith('0')) num = `62${num.slice(1)}`;
    return num.length >= 8 && num.length <= 15 ? normalizeJid(`${num}@s.whatsapp.net`) : null;
}

const reply = (sock, msg, text, extra = {}) => sock.sendMessage(msg.key.remoteJid, { text, ...extra }, { quoted: msg });

module.exports = { contextOf, quotedOf, quotedKey, mediaOf, quotedText, bodyOf, targetOf, reply };
