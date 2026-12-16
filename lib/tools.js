// Alat kecil: .qr (jadwal sholat, tts, dan ocr memakai modul lain: utilitas.js dan ocr.js)
const logger = require('./logger');

// ---------- QR ----------
async function cmdQr(sock, msg, args) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const text = (args.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.qr [teks atau link]* (atau reply pesan).' });
    if (text.length > 500) return sock.sendMessage(from, { text: '❌ Teks terlalu panjang (maks 500 karakter).' });
    try {
        const image = await require('qrcode').toBuffer(text, { width: 512, margin: 2 });
        await sock.sendMessage(from, { image, caption: '🔳 QR Code' }, { quoted: msg });
    } catch (e) {
        logger.warn({ err: e.message }, 'qr gagal');
        await sock.sendMessage(from, { text: '❌ Gagal membuat QR.' });
    }
}

module.exports = { cmdQr };
