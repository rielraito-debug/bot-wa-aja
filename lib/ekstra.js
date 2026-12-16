// Utilitas ringan: jadwal sholat, kutipan, teks jadi suara (TTS), dan baca teks dari gambar (OCR)
const { dayKey } = require('./periode');
const { LANGS } = require('./utilitas');
const logger = require('./logger');

async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

// ---------- Jadwal sholat (data Kemenag lewat api.myquran.com) ----------
async function jadwalSholat(kota, fetchJson = getJson, now = Date.now()) {
    const search = await fetchJson(`https://api.myquran.com/v2/sholat/kota/cari/${encodeURIComponent(kota)}`);
    const city = search?.data?.[0];
    if (!city?.id) return null;
    const [y, m, d] = dayKey(now).split('-');
    const res = await fetchJson(`https://api.myquran.com/v2/sholat/jadwal/${city.id}/${y}/${m}/${d}`);
    const j = res?.data?.jadwal;
    if (!j) throw new Error('data jadwal kosong');
    return { kota: city.lokasi || kota, tanggal: j.tanggal || `${d}-${m}-${y}`, j };
}

async function cmdJadwalSholat(sock, msg, args, ctx, cfg, fetchJson = getJson) {
    const from = msg.key.remoteJid;
    const kota = args.join(' ').trim().slice(0, 40);
    if (!kota) return sock.sendMessage(from, { text: '❌ Format: *.jadwalsholat [kota]*\nContoh: .jadwalsholat makassar' });
    try {
        const r = await jadwalSholat(kota, fetchJson);
        if (!r) return sock.sendMessage(from, { text: `❌ Kota *${kota}* tidak ditemukan. Coba nama kota/kabupaten lain.` });
        const { j } = r;
        await sock.sendMessage(from, {
            text: `🕌 *JADWAL SHOLAT*\n📍 ${r.kota}\n📅 ${r.tanggal}\n\n`
                + `🌙 Imsak   : ${j.imsak}\n🌅 Subuh   : *${j.subuh}*\n☀️ Terbit  : ${j.terbit}\n🌤️ Dhuha   : ${j.dhuha}\n`
                + `🕛 Dzuhur  : *${j.dzuhur}*\n🌇 Ashar   : *${j.ashar}*\n🌆 Maghrib : *${j.maghrib}*\n🌃 Isya    : *${j.isya}*\n\n_Waktu setempat. Sumber: Kemenag RI._`,
        });
    } catch (e) {
        logger.warn({ err: e.message }, 'jadwal sholat gagal');
        await sock.sendMessage(from, { text: '❌ Gagal mengambil jadwal sholat. Coba lagi sebentar.' });
    }
}

// ---------- Kutipan ----------
const QUOTES = [
    'Mulai saja dulu, sempurnakan sambil jalan.', 'Capek itu tanda kamu sedang bergerak maju.', 'Satu langkah kecil setiap hari lebih baik daripada menunggu lompatan besar.',
    'Gagal bukan akhir, itu cuma data untuk percobaan berikutnya.', 'Yang penting bukan seberapa cepat, tapi tidak berhenti.', 'Hari ini susah, besok belum tentu. Tetap lanjut.',
    'Rezeki tidak akan tertukar, usaha tidak akan mengkhianati.', 'Tenang, kamu tidak terlambat. Kamu sedang di jalurmu sendiri.', 'Jangan bandingkan bab satu hidupmu dengan bab sepuluh hidup orang lain.',
    'Kebiasaan kecil yang konsisten mengalahkan semangat besar yang sebentar.', 'Istirahat itu bagian dari perjalanan, bukan tanda menyerah.', 'Bersyukur membuat yang cukup terasa lebih dari cukup.',
    'Orang yang berani bertanya hanya malu sebentar; yang tidak bertanya bingung selamanya.', 'Rencana tanpa tindakan hanyalah angan-angan.', 'Kerjakan sekarang, nanti kamu berterima kasih pada dirimu sendiri.',
    'Sabar itu bukan menunggu, tapi tetap baik selagi menunggu.', 'Kamu lebih kuat dari yang kamu kira, dan lebih mampu dari yang kamu takutkan.', 'Mimpi besar dimulai dari bangun pagi.',
    'Bukan soal siapa yang paling pintar, tapi siapa yang mau terus belajar.', 'Setiap ahli dulu pernah jadi pemula yang bingung.', 'Kalau lelah, istirahatlah. Jangan berhenti.',
    'Senyum itu gratis, tapi nilainya mahal.', 'Hal baik datang pada mereka yang tidak berhenti mencoba.', 'Hidup bukan tentang menunggu badai reda, tapi belajar menari di tengah hujan.',
    'Jujur itu mungkin tidak populer, tapi selalu bisa dipercaya.', 'Jangan takut lambat, takutlah kalau diam di tempat.', 'Ilmu itu seperti api: makin dibagi makin terang.',
    'Fokus pada progres, bukan kesempurnaan.', 'Teman yang baik adalah yang mengingatkan saat kamu lupa dan mendukung saat kamu ragu.', 'Percaya prosesnya, hasil akan menyusul.',
];
async function cmdQuotes(sock, msg, args, ctx, cfg, rng = Math.random) {
    await sock.sendMessage(msg.key.remoteJid, { text: `💬 *QUOTES*\n\n_"${QUOTES[Math.floor(rng() * QUOTES.length)]}"_` });
}

// ---------- TTS ----------
const TTS_MAX = 200;
async function ttsBuffer(text, lang, fetchFn = fetch) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`;
    const res = await fetchFn(url, { signal: AbortSignal.timeout(20_000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 200) throw new Error('audio kosong');
    return buf;
}
async function cmdTts(sock, msg, args, ctx, cfg, fetchFn) {
    const from = msg.key.remoteJid;
    const info = Object.values(msg.message || {}).find((v) => v?.contextInfo)?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    let lang = 'id';
    const rest = [...args];
    if (rest[0] && LANGS.has(rest[0].toLowerCase()) && (rest.length > 1 || quoted)) lang = rest.shift().toLowerCase();
    const text = (rest.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.tts [bahasa] teks* (atau reply pesan)\nContoh: .tts halo semuanya\nContoh: .tts en good morning' });
    if (text.length > TTS_MAX) return sock.sendMessage(from, { text: `❌ Teks terlalu panjang (${text.length}). Maksimal ${TTS_MAX} huruf.` });
    try {
        const audio = await ttsBuffer(text, lang, fetchFn);
        await sock.sendMessage(from, { audio, mimetype: 'audio/mpeg', ptt: true }, { quoted: msg });
    } catch (e) {
        logger.warn({ err: e.message }, 'tts gagal');
        await sock.sendMessage(from, { text: '❌ Gagal membuat suara. Coba lagi sebentar.' });
    }
}

// ---------- OCR (memakai Gemini; butuh API key Gemini di dashboard → tab AI) ----------
async function ocrImage(buffer, mime, ai, GenAI) {
    const genAI = new GenAI(ai.apiKey);
    const model = genAI.getGenerativeModel({ model: ai.model || 'gemini-3.8-flash' });
    const result = await model.generateContent([
        { inlineData: { data: buffer.toString('base64'), mimeType: mime || 'image/jpeg' } },
        'Salin semua teks yang terlihat pada gambar ini apa adanya, tanpa komentar tambahan. Jika tidak ada teks sama sekali, jawab persis: TIDAK_ADA_TEKS',
    ]);
    return result.response.text().trim();
}
async function cmdOcr(sock, msg, args, ctx, botConfig, GenAI) {
    const from = msg.key.remoteJid;
    const ai = botConfig?.ai || {};
    if (ai.provider !== 'gemini' || !ai.apiKey) return sock.sendMessage(from, { text: '❌ OCR memakai Gemini. Atur provider *Gemini* dan API key di dashboard → tab AI.' });
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage;
    const image = quoted?.imageMessage || msg.message?.imageMessage;
    if (!image) return sock.sendMessage(from, { text: '❌ Kirim gambar dengan caption *.ocr* atau reply gambar dengan *.ocr*' });
    try {
        const buffer = quoted?.imageMessage
            ? await sock.downloadMediaMessage({ message: quoted, key: { remoteJid: from, id: info.stanzaId, participant: info.participant } })
            : await sock.downloadMediaMessage(msg);
        const text = await ocrImage(buffer, image.mimetype, ai, GenAI || require('@google/generative-ai').GoogleGenerativeAI);
        if (!text || text === 'TIDAK_ADA_TEKS') return sock.sendMessage(from, { text: '🔍 Tidak ada teks yang terbaca pada gambar.' });
        await sock.sendMessage(from, { text: `📝 *HASIL OCR*\n\n${text.slice(0, 3500)}${text.length > 3500 ? '\n…(dipotong)' : ''}` });
    } catch (e) {
        logger.warn({ err: String(e.message).slice(0, 200) }, 'ocr gagal');
        await sock.sendMessage(from, { text: '❌ Gagal membaca gambar. Cek API key Gemini atau coba gambar lain.' });
    }
}

module.exports = { jadwalSholat, cmdJadwalSholat, cmdQuotes, cmdTts, ttsBuffer, cmdOcr, ocrImage, QUOTES };
