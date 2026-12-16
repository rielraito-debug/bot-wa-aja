// Alat kecil: .jadwalsholat, .qr, .tts, .ocr
const { askVision } = require('./ai');
const { jidToNumber } = require('./helpers');
const logger = require('./logger');

const UA = { 'User-Agent': 'Mozilla/5.0' };

// ---------- Jadwal sholat ----------
async function cmdJadwalSholat(sock, msg, args) {
    const from = msg.key.remoteJid;
    const city = args.join(' ').replace(/[^\p{L}\p{N} .-]/gu, '').trim().slice(0, 40);
    if (!city) return sock.sendMessage(from, { text: '❌ Format: *.jadwalsholat [kota]*\nContoh: .jadwalsholat Samarinda' });
    try {
        const res = await fetch(`https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(city)}&country=Indonesia&method=20`, { signal: AbortSignal.timeout(15_000), headers: UA });
        const json = await res.json();
        if (!res.ok || json.code !== 200 || !json.data?.timings) return sock.sendMessage(from, { text: `❌ Jadwal untuk *${city}* tidak ditemukan.` });
        const t = json.data.timings;
        const clean = (v) => String(v).split(' ')[0];
        await sock.sendMessage(from, {
            text: `🕌 *JADWAL SHOLAT ${city.toUpperCase()}*\n📅 ${json.data.date?.readable || 'hari ini'}\n\n`
                + `🌙 Subuh: *${clean(t.Fajr)}*\n🌅 Terbit: *${clean(t.Sunrise)}*\n☀️ Dzuhur: *${clean(t.Dhuhr)}*\n🌤️ Ashar: *${clean(t.Asr)}*\n🌇 Maghrib: *${clean(t.Maghrib)}*\n🌃 Isya: *${clean(t.Isha)}*\n\n`
                + `_Waktu setempat${json.data.meta?.timezone ? ` (${json.data.meta.timezone})` : ''}, metode Kemenag RI._`,
        });
    } catch (e) {
        logger.warn({ err: e.message }, 'jadwalsholat gagal');
        await sock.sendMessage(from, { text: '❌ Gagal mengambil jadwal sholat. Coba lagi nanti.' });
    }
}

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

// ---------- TTS ----------
const TTS_LANGS = new Set(['id', 'en', 'ja', 'ko', 'ar', 'es', 'fr', 'de', 'ru', 'pt', 'hi', 'th', 'vi', 'ms', 'tr', 'it', 'nl', 'jw', 'su']);

async function cmdTts(sock, msg, args) {
    const from = msg.key.remoteJid;
    const rest = [...args];
    let lang = 'id';
    if (rest.length && TTS_LANGS.has(rest[0].toLowerCase())) lang = rest.shift().toLowerCase();
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const text = (rest.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.tts [kode bahasa] [teks]*\nContoh: .tts halo semuanya\nContoh: .tts en good morning\nTanpa kode bahasa = Indonesia. Bisa juga reply pesan.' });
    if (text.length > 200) return sock.sendMessage(from, { text: '❌ Teks terlalu panjang (maks 200 karakter).' });
    try {
        const res = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&q=${encodeURIComponent(text)}`, { signal: AbortSignal.timeout(15_000), headers: UA });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const audio = Buffer.from(await res.arrayBuffer());
        if (audio.length < 200) throw new Error('audio kosong');
        await sock.sendMessage(from, { audio, mimetype: 'audio/mpeg', ptt: true }, { quoted: msg });
    } catch (e) {
        logger.warn({ err: e.message }, 'tts gagal');
        await sock.sendMessage(from, { text: '❌ Gagal membuat suara. Coba lagi nanti.' });
    }
}

// ---------- OCR (lewat AI vision) ----------
const OCR_COOLDOWN_MS = 20_000;
const OCR_MAX_BYTES = 5 * 1024 * 1024;
const ocrLast = new Map();
setInterval(() => { const now = Date.now(); for (const [k, t] of ocrLast) if (now - t > OCR_COOLDOWN_MS) ocrLast.delete(k); }, 60_000).unref();

function findImage(msg) {
    if (msg.message?.imageMessage) return { image: msg.message.imageMessage, target: msg };
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const image = info?.quotedMessage?.imageMessage;
    if (!image) return null;
    return { image, target: { key: { remoteJid: msg.key.remoteJid, id: info.stanzaId, participant: info.participant, fromMe: false }, message: { imageMessage: image } } };
}

async function cmdOcr(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const say = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    const found = findImage(msg);
    if (!found) return say('❌ Kirim gambar dengan caption *.ocr* atau reply gambar dengan *.ocr*.');
    if (Number(found.image.fileLength || 0) > OCR_MAX_BYTES) return say('❌ Gambar terlalu besar (maks 5 MB).');
    const wait = OCR_COOLDOWN_MS - (Date.now() - (ocrLast.get(sender) || 0));
    if (wait > 0) return say(`⏳ Tunggu *${Math.ceil(wait / 1000)} detik* lagi.`);

    ocrLast.set(sender, Date.now());
    try {
        const buf = await sock.downloadMediaMessage(found.target);
        if (!buf?.length || buf.length > OCR_MAX_BYTES) return say('❌ Gambar kosong atau terlalu besar (maks 5 MB).');
        const prompt = 'Salin semua teks yang terlihat pada gambar ini apa adanya, urut dari atas ke bawah, tanpa komentar atau tambahan. Jika tidak ada teks, balas persis: TIDAK ADA TEKS.';
        const text = await (opts.vision || askVision)(buf, found.image.mimetype || 'image/jpeg', prompt, botConfig.ai);
        if (/^TIDAK ADA TEKS\.?$/i.test(text.trim())) return say('ℹ️ Tidak ada teks yang terbaca di gambar itu.');
        await say(`🔎 *HASIL OCR*\n\n${text.slice(0, 3500)}`);
    } catch (e) {
        ocrLast.delete(sender);
        logger.warn({ err: e.message }, 'ocr gagal');
        await say(`❌ OCR gagal: ${e.message}`);
    }
}

module.exports = { cmdJadwalSholat, cmdQr, cmdTts, cmdOcr, findImage };
