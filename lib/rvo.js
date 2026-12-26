// .rvo (khusus owner) — reply pesan "sekali lihat", bot mengirim ulang medianya sebagai foto/video biasa.
// Catatan teknis: salinan pesan sekali-lihat yang ada di dalam "reply" dikirim WhatsApp tanpa kunci media,
// jadi tidak bisa diunduh. Karena itu pesan aslinya dicatat (hanya di memori, ~20 menit) begitu masuk.
const logger = require('./logger');

const MAX_BYTES = 30 * 1024 * 1024;
const TTL_MS = 20 * 60_000;
const MAX_CACHE = 200;
const cache = new Map(); // id pesan → { key, message, at }

// Lapisan pembungkus view-once (nama bergantung versi WhatsApp)
function unwrapViewOnce(m) {
    return m?.viewOnceMessageV2?.message || m?.viewOnceMessage?.message || m?.viewOnceMessageV2Extension?.message || null;
}
const mediaKind = (m) => (m?.imageMessage ? 'imageMessage' : m?.videoMessage ? 'videoMessage' : null);

// Pesan sekali-lihat bisa berbentuk pembungkus (viewOnceMessageV2, dst.) ATAU foto/video biasa bertanda viewOnce: true
function viewOnceMedia(m) {
    const base = m?.ephemeralMessage?.message || m;
    const wrapped = unwrapViewOnce(base);
    if (wrapped && mediaKind(wrapped)) return wrapped;
    for (const k of ['imageMessage', 'videoMessage']) if (base?.[k]?.viewOnce) return { [k]: base[k] };
    return null;
}

function prune(now = Date.now()) {
    for (const [id, v] of cache) if (now - v.at > TTL_MS) cache.delete(id);
    while (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
}

// Dipanggil untuk setiap pesan masuk (sebelum dibuka bungkusnya). Hanya menyimpan pesan view-once.
function remember(msg, now = Date.now()) {
    const inner = viewOnceMedia(msg?.message);
    if (!inner || !msg.key?.id) return false;
    cache.set(msg.key.id, { key: msg.key, message: inner, at: now });
    prune(now);
    return true;
}

async function cmdRvo(sock, msg) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage;
    prune();
    // 1) salinan asli yang dicatat saat pesan masuk; 2) cadangan: isi reply (sering tanpa kunci media)
    const cached = info?.stanzaId ? cache.get(info.stanzaId) : null;
    const inner = cached?.message || viewOnceMedia(quoted);
    const kind = mediaKind(inner);
    if (!cached) logger.info({ id: info?.stanzaId, quotedKeys: Object.keys(quoted || {}) }, 'rvo: tidak ada salinan tercatat');
    if (!kind) return sock.sendMessage(from, { text: '❌ Reply pesan *sekali lihat* (foto/video) dengan *.rvo*' });
    try {
        const media = inner[kind];
        if (!media.mediaKey?.length) throw new Error('WhatsApp tidak mengirim isi media sekali lihat ke bot (perangkat tertaut)');
        const buffer = await sock.downloadMediaMessage({
            message: { [kind]: media },
            key: cached?.key || { remoteJid: from, id: info.stanzaId, participant: info.participant },
        });
        if (!buffer?.length) throw new Error('Media kosong');
        if (buffer.length > MAX_BYTES) throw new Error('Media terlalu besar (maks 30MB).');
        const caption = media.caption || '';
        const content = kind === 'imageMessage' ? { image: buffer, caption } : { video: buffer, caption };
        await sock.sendMessage(from, content, { quoted: msg });
    } catch (e) {
        logger.error({ err: String(e.message).slice(0, 200), cached: !!cached }, 'rvo gagal');
        const why = cached
            ? 'Media sudah kedaluwarsa di server WhatsApp atau gagal diunduh.'
            : 'Bot belum mencatat pesan itu (mungkin dikirim sebelum bot menyala). Kirim media sekali lihat yang baru, lalu reply dengan *.rvo* — langsung bisa, tidak perlu menunggu.';
        await sock.sendMessage(from, { text: `❌ Gagal mengambil media: ${String(e.message).slice(0, 100)}\n${why}` });
    }
}

module.exports = { cmdRvo, remember, unwrapViewOnce, _cache: cache };
