const sharp = require('sharp');
const { downloadMedia } = require('./helpers');
const logger = require('./logger');

sharp.cache(false);
sharp.concurrency(1);

const MAX_DIM = 512;
const MAX_INPUT_SIZE = 8 * 1024 * 1024;

async function imageToSticker(inputBuffer) {
    if (!inputBuffer || inputBuffer.length === 0) throw new Error('Buffer kosong.');
    if (inputBuffer.length > MAX_INPUT_SIZE) throw new Error('Gambar terlalu besar (max 8MB).');

    try {
        return await sharp(inputBuffer)
            .resize(MAX_DIM, MAX_DIM, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .webp({ quality: 80, effort: 4 })
            .toBuffer();
    } catch (e) {
        throw new Error(`Gagal membuat stiker: ${e.message}`);
    }
}

async function cmdSticker(sock, msg, args, ctx, botConfig) {
    if (!botConfig?.features?.sticker) return sock.sendMessage(msg.key.remoteJid, { text: '⚠️ Fitur stiker dinonaktifkan.' });

    const from = msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = ctxInfo?.quotedMessage;
    const imageMessage = quoted?.imageMessage || msg.message?.imageMessage;

    if (!imageMessage) return sock.sendMessage(from, { text: '❌ Kirim gambar dengan caption *.sticker* atau reply gambar dengan *.sticker*' });

    try {
        await sock.sendMessage(from, { text: '🎨 Sedang membuat stiker...' });

        let buffer;
        if (quoted) {
            buffer = await downloadMedia(sock, {
                message: quoted,
                key: { remoteJid: from, id: ctxInfo.stanzaId, participant: ctxInfo.participant },
            });
        } else {
            buffer = await downloadMedia(sock, msg);
        }

        const stickerBuf = await imageToSticker(buffer);
        await sock.sendMessage(from, { sticker: stickerBuf });
    } catch (e) {
        logger.error({ err: e.message }, 'Sticker error');
        await sock.sendMessage(from, { text: `❌ Gagal membuat stiker: ${e.message}` });
    }
}

module.exports = { imageToSticker, cmdSticker };