// .removebg: hapus latar belakang gambar memakai rembg (gratis, jalan di perangkat sendiri).
// Pasang: pip install "rembg[cpu,cli]"   (model AI diunduh otomatis saat pertama dipakai)
// Model bawaan u2netp (ringan). Hasil lebih halus: REMBG_MODEL=u2net (unduhan lebih besar, butuh RAM lebih banyak)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const logger = require('./logger');

const MAX_BYTES = 10 * 1024 * 1024;
let busy = false; // rembg berat: satu gambar dalam satu waktu

function run(input, output) {
    return new Promise((resolve, reject) => {
        execFile(process.env.REMBG_PATH || 'rembg', ['i', '-m', process.env.REMBG_MODEL || 'u2netp', input, output], { timeout: 180_000 }, (err) => (err ? reject(err) : resolve()));
    });
}

async function cmdRemoveBg(sock, msg) {
    const from = msg.key.remoteJid;
    const say = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const image = info?.quotedMessage?.imageMessage || msg.message?.imageMessage;
    if (!image) return say('❌ Kirim gambar dengan caption *.removebg*, atau reply gambar dengan *.removebg*.');
    if (Number(image.fileLength || 0) > MAX_BYTES) return say('❌ Gambar terlalu besar (maks 10 MB).');
    if (busy) return say('⏳ Masih memproses gambar lain, coba sebentar lagi.');

    busy = true;
    let dir;
    try {
        const buffer = info?.quotedMessage?.imageMessage
            ? await sock.downloadMediaMessage({ message: info.quotedMessage, key: { remoteJid: from, id: info.stanzaId, participant: info.participant } })
            : await sock.downloadMediaMessage(msg);
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rembg-'));
        const input = path.join(dir, 'in.jpg');
        const output = path.join(dir, 'out.png');
        fs.writeFileSync(input, buffer);
        await say('⏳ Menghapus latar belakang...');
        await run(input, output);
        // Dikirim sebagai dokumen supaya transparansi PNG tidak hilang
        await sock.sendMessage(from, { document: fs.readFileSync(output), mimetype: 'image/png', fileName: 'tanpa-latar.png' }, { quoted: msg });
    } catch (e) {
        logger.warn({ err: e.message }, 'removebg');
        await say(e.code === 'ENOENT'
            ? '❌ rembg belum terpasang di perangkat bot. Pasang dengan: pip install "rembg[cpu,cli]"'
            : '❌ Gagal menghapus latar belakang.');
    } finally {
        busy = false;
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
}

module.exports = { cmdRemoveBg };
