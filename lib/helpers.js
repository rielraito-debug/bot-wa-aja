const URL_REGEX = /https?:\/\/[^\s]+|\bwww\.([a-z0-9-]+\.)+[a-z]{2,}|\b(wa\.me|chat\.whatsapp\.com|t\.me|bit\.ly)\/[^\s]+/i;

function normalizeJid(jid) {
    if (!jid || typeof jid !== 'string') return null;
    if (jid.endsWith('@g.us')) return jid;
    const user = jid.split('@')[0].split(':')[0];
    if (!user) return null;
    return `${user}@s.whatsapp.net`;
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

// Pesan sementara, sekali-lihat, dokumen bercaption, dan item album dibungkus satu lapis lagi
const WRAPPERS = ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'associatedChildMessage'];
function unwrapMessage(message) {
    let m = message;
    for (let i = 0; i < 5; i++) {
        const key = WRAPPERS.find((k) => m?.[k]?.message);
        if (!key) break;
        m = m[key].message;
    }
    return m;
}

// Reaksi, hapus/edit pesan, vote polling, dll. bukan "chat" baru
const NON_CHAT_KEYS = new Set(['reactionMessage', 'encReactionMessage', 'protocolMessage', 'pollUpdateMessage', 'pinInChatMessage', 'keepInChatMessage', 'senderKeyDistributionMessage', 'messageContextInfo']);
// Status grup: (1) status yang dibuat langsung di dalam grup (fitur "Status" di info grup)
// dan (2) status pribadi yang menandai grup ("disebut di status"). Keduanya muncul sebagai pesan di grup.
function isStatusMention(message) {
    if (!message) return false;
    const t = message.protocolMessage?.type;
    if (message.groupStatusMessage || message.groupStatusMessageV2 || message.groupStatusMentionMessage || message.statusMentionMessage
        || t === 25 || t === 'STATUS_MENTION_MESSAGE') return true;
    // status grup yang dibungkus pesan biasa (gambar/video/teks) ditandai contextInfo.isGroupStatus
    return Object.values(message).some((v) => v && typeof v === 'object' && v.contextInfo?.isGroupStatus === true);
}
function isChatMessage(message) {
    return isStatusMention(message) || !!message && Object.keys(message).some((k) => message[k] != null && !NON_CHAT_KEYS.has(k));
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
    isGroupJid,
    formatDuration,
    formatDate,
    extractText,
    unwrapMessage,
    isChatMessage,
    isStatusMention,
    containsLink,
    isTagAll,
    sleep,
    safeGet,
    readFileSafe,
    formatNumber,
    randomBetween,
    pickRandom,
};