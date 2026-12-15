const sharp = require('sharp');
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('./logger');

const exec = promisify(execFile);
sharp.cache(false);
sharp.concurrency(1);

const MAX_DIM = 512;
const MAX_INPUT_SIZE = 8 * 1024 * 1024;
const MAX_VIDEO_SEC = 10;
const MAX_ANIM_BYTES = 1_000_000; // batas stiker animasi WhatsApp ±1 MB
let busy = 0; // ffmpeg berat di HP: satu proses saja dalam satu waktu

async function imageToSticker(inputBuffer) {
    if (!inputBuffer || inputBuffer.length === 0) throw new Error('Buffer kosong.');
    if (inputBuffer.length > MAX_INPUT_SIZE) throw new Error('Gambar terlalu besar (max 8MB).');

    try {
        return await sharp(inputBuffer)
            .resize(MAX_DIM, MAX_DIM, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 80, effort: 4 })
            .toBuffer();
    } catch (e) {
        throw new Error(`Gagal membuat stiker: ${e.message}`);
    }
}

async function withTmp(fn) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stk-'));
    try { return await fn(dir); } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}

async function ffmpeg(args) {
    try {
        await exec('ffmpeg', ['-y', '-loglevel', 'error', ...args], { timeout: 90_000 });
    } catch (e) {
        if (e.code === 'ENOENT') throw new Error('ffmpeg belum terpasang. Di Termux: pkg install ffmpeg');
        throw new Error('ffmpeg gagal memproses media');
    }
}

// Video/GIF → stiker animasi (maks 8 detik, 512px, di bawah ±1 MB)
async function videoToSticker(buffer) {
    if (buffer.length > 15 * 1024 * 1024) throw new Error('Video terlalu besar (max 15MB).');
    return withTmp(async (dir) => {
        const input = path.join(dir, 'in.mp4');
        const output = path.join(dir, 'out.webp');
        fs.writeFileSync(input, buffer);
        const vf = 'fps=12,scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000';
        for (const q of [55, 35, 20]) {
            await ffmpeg(['-i', input, '-t', '8', '-vf', vf, '-an', '-c:v', 'libwebp', '-loop', '0', '-q:v', String(q), '-fps_mode', 'passthrough', output]);
            const out = fs.readFileSync(output);
            if (out.length <= MAX_ANIM_BYTES) return out;
        }
        throw new Error('Hasil stiker terlalu besar. Coba video yang lebih pendek.');
    });
}

// Stiker → gambar PNG, atau MP4 kalau stikernya animasi
async function stickerToImage(buffer, animated) {
    if (!animated) return { image: await sharp(buffer).png().toBuffer() };
    return withTmp(async (dir) => {
        const gif = path.join(dir, 'in.gif');
        const mp4 = path.join(dir, 'out.mp4');
        fs.writeFileSync(gif, await sharp(buffer, { animated: true }).gif().toBuffer());
        await ffmpeg(['-i', gif, '-movflags', 'faststart', '-pix_fmt', 'yuv420p', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', mp4]);
        return { video: fs.readFileSync(mp4) };
    });
}

// ---------- Teks → stiker ----------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const COLORS = ['#ff4d6d', '#ffb703', '#06d6a0', '#4cc9f0', '#b388ff', '#ffffff', '#ff9f1c'];

// Bagi teks ke baris-baris pendek (maks `width` karakter per baris)
function wrap(text, width) {
    const lines = [];
    for (const para of text.split('\n')) {
        let line = '';
        for (const word of para.split(/\s+/).filter(Boolean)) {
            let w = word;
            while (w.length > width) { if (line) { lines.push(line); line = ''; } lines.push(w.slice(0, width)); w = w.slice(width); }
            if (!line) line = w;
            else if ((line + ' ' + w).length <= width) line += ' ' + w;
            else { lines.push(line); line = w; }
        }
        lines.push(line);
    }
    return lines.filter((l, i, a) => l || (i > 0 && i < a.length - 1));
}

async function textToSticker(text) {
    const clean = text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim();
    if (!clean) throw new Error('Teks kosong.');
    // Makin pendek teks, makin besar hurufnya
    const width = clean.length <= 12 ? 8 : clean.length <= 40 ? 14 : 20;
    const lines = wrap(clean, width).slice(0, 8);
    const size = Math.floor(Math.min(150, 460 / Math.max(...lines.map((l) => l.length), 1) * 1.7, 440 / lines.length / 1.15));
    const lineH = size * 1.15;
    const top = (MAX_DIM - lineH * lines.length) / 2 + size * 0.85;
    const color = COLORS[Math.floor(Math.random() * COLORS.length)];
    const tspans = lines.map((l, i) => `<text x="256" y="${(top + i * lineH).toFixed(1)}" text-anchor="middle">${esc(l)}</text>`).join('');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><g font-family="Arial, Helvetica, sans-serif" font-weight="bold" font-size="${size}" fill="${color}" stroke="#000" stroke-width="${Math.max(4, size / 9)}" stroke-linejoin="round" paint-order="stroke">${tspans}</g></svg>`;
    return sharp(Buffer.from(svg)).webp({ quality: 90 }).toBuffer();
}

// ---------- Perintah ----------
function mediaOf(msg) {
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = ctxInfo?.quotedMessage;
    const m = quoted || msg.message || {};
    return { ctxInfo, quoted, image: m.imageMessage, video: m.videoMessage, sticker: m.stickerMessage };
}

function download(sock, msg, from, { ctxInfo, quoted }) {
    return quoted
        ? sock.downloadMediaMessage({ message: quoted, key: { remoteJid: from, id: ctxInfo.stanzaId, participant: ctxInfo.participant } })
        : sock.downloadMediaMessage(msg);
}

function gate(sock, msg, botConfig) {
    if (botConfig?.features?.sticker) return true;
    sock.sendMessage(msg.key.remoteJid, { text: '⚠️ Fitur stiker dinonaktifkan.' });
    return false;
}

async function cmdSticker(sock, msg, args, ctx, botConfig) {
    if (!gate(sock, msg, botConfig)) return;
    const from = msg.key.remoteJid;
    const media = mediaOf(msg);
    const video = media.video;
    if (!media.image && !video) return sock.sendMessage(from, { text: '❌ Kirim gambar/video/GIF dengan caption *.sticker* atau reply-nya dengan *.sticker*\nVideo maksimal 10 detik.' });
    if (video && (video.seconds || 0) > MAX_VIDEO_SEC) return sock.sendMessage(from, { text: `❌ Video terlalu panjang. Maksimal ${MAX_VIDEO_SEC} detik.` });
    if (video && busy) return sock.sendMessage(from, { text: '⏳ Bot sedang membuat stiker animasi lain. Coba lagi sebentar.' });

    if (video) busy++;
    try {
        await sock.sendMessage(from, { text: video ? '🎞️ Membuat stiker animasi...' : '🎨 Sedang membuat stiker...' });
        const buffer = await download(sock, msg, from, media);
        await sock.sendMessage(from, { sticker: video ? await videoToSticker(buffer) : await imageToSticker(buffer) });
    } catch (e) {
        logger.error({ err: e.message }, 'Sticker error');
        await sock.sendMessage(from, { text: `❌ Gagal membuat stiker: ${e.message}` });
    } finally {
        if (video) busy--;
    }
}

async function cmdToImg(sock, msg, args, ctx, botConfig) {
    if (!gate(sock, msg, botConfig)) return;
    const from = msg.key.remoteJid;
    const media = mediaOf(msg);
    if (!media.sticker) return sock.sendMessage(from, { text: '❌ Reply sebuah stiker dengan *.toimg*' });
    const animated = !!media.sticker.isAnimated;
    if (animated && busy) return sock.sendMessage(from, { text: '⏳ Bot sedang memproses media lain. Coba lagi sebentar.' });

    if (animated) busy++;
    try {
        const out = await stickerToImage(await download(sock, msg, from, media), animated);
        if (out.video) await sock.sendMessage(from, { video: out.video, gifPlayback: true, mimetype: 'video/mp4', caption: '✅ Stiker → video' }, { quoted: msg });
        else await sock.sendMessage(from, { image: out.image, caption: '✅ Stiker → gambar' }, { quoted: msg });
    } catch (e) {
        logger.error({ err: e.message }, 'toimg error');
        await sock.sendMessage(from, { text: `❌ Gagal mengubah stiker: ${e.message}` });
    } finally {
        if (animated) busy--;
    }
}

async function cmdStext(sock, msg, args, ctx, botConfig) {
    if (!gate(sock, msg, botConfig)) return;
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    // Dari teks asli supaya baris baru tidak hilang
    const body = String(ctx?.text || '').slice((ctx?.prefix || '.').length).trim().replace(/^\S+\s*/, '');
    const text = (body || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.stext [teks]*\nContoh: .stext halo semua\nBisa juga reply pesan teks dengan *.stext*.' });
    if (text.length > 120) return sock.sendMessage(from, { text: '❌ Teks maksimal 120 karakter.' });
    try {
        await sock.sendMessage(from, { sticker: await textToSticker(text) });
    } catch (e) {
        logger.error({ err: e.message }, 'stext error');
        await sock.sendMessage(from, { text: `❌ Gagal membuat stiker teks: ${e.message}` });
    }
}

module.exports = { imageToSticker, videoToSticker, stickerToImage, textToSticker, cmdSticker, cmdToImg, cmdStext };
