// .rvo — reply pesan "sekali lihat" (view once), bot mengirim ulang medianya sebagai gambar/video biasa
const logger = require('./logger');

const MAX_BYTES = 30 * 1024 * 1024;

// Lapisan pembungkus view-once (nama bergantung versi WhatsApp)
function unwrapViewOnce(quoted) {
    return quoted?.viewOnceMessageV2?.message || quoted?.viewOnceMessage?.message || quoted?.viewOnceMessageV2Extension?.message || null;
}

async function cmdRvo(sock, msg) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage;
    const inner = unwrapViewOnce(quoted);
    const kind = inner?.imageMessage ? 'imageMessage' : inner?.videoMessage ? 'videoMessage' : null;
    if (!kind) return sock.sendMessage(from, { text: '❌ Reply pesan *sekali lihat* (foto/video) dengan *.rvo*' });
    try {
        const media = inner[kind];
        const buffer = await sock.downloadMediaMessage({
            message: { [kind]: media },
            key: { remoteJid: from, id: info.stanzaId, participant: info.participant },
        });
        if (!buffer?.length) throw new Error('Media kosong');
        if (buffer.length > MAX_BYTES) throw new Error('Media terlalu besar (maks 30MB).');
        const caption = media.caption || '';
        const content = kind === 'imageMessage' ? { image: buffer, caption } : { video: buffer, caption };
        await sock.sendMessage(from, content, { quoted: msg });
    } catch (e) {
        logger.error({ err: String(e.message).slice(0, 200) }, 'rvo gagal');
        await sock.sendMessage(from, { text: `❌ Gagal mengambil media: ${String(e.message).slice(0, 100)}\nMedia sekali lihat kadang tidak bisa diunduh bot (sudah kedaluwarsa atau tidak diteruskan WhatsApp ke perangkat tertaut).` });
    }
}

module.exports = { cmdRvo, unwrapViewOnce };
