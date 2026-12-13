const URL_REGEX = /(https?:\/\/|www\.|wa\.me\/|chat\.whatsapp\.com\/|t\.me\/|bit\.ly\/)[^\s]+/i;

function normalizeJid(jid) {
    if (!jid || typeof jid !== 'string') return null;
    if (jid.endsWith('@g.us')) return jid;
    const user = jid.split('@')[0].split(':')[0];
    if (!user) return null;
    return jid.endsWith('@lid') ? `${user}@lid` : `${user}@s.whatsapp.net`;
}

// Pengirim pesan; `senderJid` diisi lib/identity.js (LID sudah diterjemahkan).
function senderOf(msg) {
    return msg.senderJid || msg.key.participant || msg.key.remoteJid;
}

// Cari member di metadata grup, baik lewat LID maupun nomor HP.
function findParticipant(meta, jid) {
    const wanted = normalizeJid(jid);
    if (!wanted) return undefined;
    return meta?.participants?.find((p) => [p.id, p.phoneNumber, p.lid].some((x) => x && normalizeJid(x) === wanted));
}

// sock.downloadMediaMessage tidak ada di Baileys; pakai fungsi ekspornya.
async function downloadMedia(sock, message) {
    const { downloadMediaMessage } = await import('@kaze012/ichigo-baileys');
    return downloadMediaMessage(message, 'buffer', {}, {
        logger: require('pino')({ level: 'silent' }),
        reuploadRequest: sock.updateMediaMessage,
    });
}

function jidToNumber(jid) {
    if (!jid) return '';
    return jid.split('@')[0].split(':')[0];
}

function isGroupJid(jid) {
    return typeof jid === 'string' && jid.endsWith('@g.us');
}

function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '0 detik';
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const parts = [];
    if (d > 0) parts.push(`${d} hari`);
    if (h > 0) parts.push(`${h} jam`);
    if (m > 0) parts.push(`${m} menit`);
    if (sec > 0 || parts.length === 0) parts.push(`${sec} detik`);
    return parts.join(' ');
}

function formatDate(ts) {
    if (!ts) return '-';
    try {
        const d = new Date(ts);
        const hari = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
        const bulan = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
        const pad = (n) => String(n).padStart(2, '0');
        return `${hari[d.getDay()]}, ${pad(d.getDate())} ${bulan[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    } catch {
        return '-';
    }
}

function extractText(msg) {
    if (!msg?.message) return '';
    const m = msg.message;
    return (
        m.conversation ||
        m.extendedTextMessage?.text ||
        m.imageMessage?.caption ||
        m.videoMessage?.caption ||
        m.documentMessage?.caption ||
        m.buttonsResponseMessage?.selectedDisplayText ||
        m.listResponseMessage?.singleSelectReply?.selectedRowId ||
        m.templateButtonReplyMessage?.selectedDisplayText ||
        ''
    );
}

function containsLink(text) {
    if (!text) return false;
    return URL_REGEX.test(text);
}

function isTagAll(msg, metadata) {
    const text = extractText(msg).toLowerCase();
    if (text.includes('@everyone') || text.includes('@all') || text.includes('@semua')) return true;
    const mentioned = msg.message?.extendedTextMessage?.contextInfo?.mentionedJid || [];
    if (metadata && mentioned.length > 0) {
        return mentioned.length >= Math.ceil(metadata.participants.length / 2);
    }
    return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safeGet(obj, path, fallback = undefined) {
    try {
        return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj) ?? fallback;
    } catch {
        return fallback;
    }
}

function readFileSafe(fs, filePath) {
    try {
        if (!filePath || !fs.existsSync(filePath)) return null;
        return fs.readFileSync(filePath);
    } catch {
        return null;
    }
}

function formatNumber(n) {
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString('id-ID');
}

function randomBetween(min, max) {
    return Math.floor(min + Math.random() * (max - min + 1));
}

function pickRandom(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    return arr[Math.floor(Math.random() * arr.length)];
}

module.exports = {
    normalizeJid,
    jidToNumber,
    senderOf,
    findParticipant,
    downloadMedia,
    isGroupJid,
    formatDuration,
    formatDate,
    extractText,
    containsLink,
    isTagAll,
    sleep,
    safeGet,
    readFileSafe,
    formatNumber,
    randomBetween,
    pickRandom,
};