// Moderasi tambahan per grup: filter kata kasar, anti-virtex (pesan perusak WA), dan auto-reply
const { db } = require('./db');
const { extractText, isStatusMention, jidToNumber } = require('./helpers');
const auth = require('./auth');
const moderation = require('./moderation');

db.exec(`
CREATE TABLE IF NOT EXISTS group_flags (
    group_jid TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (group_jid, key)
);
CREATE TABLE IF NOT EXISTS autoreplies (
    group_jid TEXT NOT NULL,
    keyword TEXT NOT NULL,
    reply TEXT NOT NULL,
    PRIMARY KEY (group_jid, keyword)
);
CREATE TABLE IF NOT EXISTS toxic_words (
    group_jid TEXT NOT NULL,
    word TEXT NOT NULL,
    PRIMARY KEY (group_jid, word)
);`);

const q = {
    getSet: db.prepare('SELECT value FROM group_flags WHERE group_jid=? AND key=?'),
    setSet: db.prepare('INSERT INTO group_flags (group_jid, key, value) VALUES (?, ?, ?) ON CONFLICT(group_jid, key) DO UPDATE SET value=excluded.value'),
    listReplies: db.prepare('SELECT keyword, reply FROM autoreplies WHERE group_jid=? ORDER BY keyword'),
    countReplies: db.prepare('SELECT COUNT(*) AS c FROM autoreplies WHERE group_jid=?'),
    getReply: db.prepare('SELECT 1 FROM autoreplies WHERE group_jid=? AND keyword=?'),
    addReply: db.prepare('INSERT OR REPLACE INTO autoreplies (group_jid, keyword, reply) VALUES (?, ?, ?)'),
    delReply: db.prepare('DELETE FROM autoreplies WHERE group_jid=? AND keyword=?'),
    listToxic: db.prepare('SELECT word FROM toxic_words WHERE group_jid=? ORDER BY word'),
    countToxic: db.prepare('SELECT COUNT(*) AS c FROM toxic_words WHERE group_jid=?'),
    addToxic: db.prepare('INSERT OR IGNORE INTO toxic_words (group_jid, word) VALUES (?, ?)'),
    delToxic: db.prepare('DELETE FROM toxic_words WHERE group_jid=? AND word=?'),
};

// antitoxic bawaan mati, antivirtex bawaan hidup
const DEFAULTS = { antitoxic: 'off', antivirtex: 'on', antipromo: 'off', antisw: 'on' };
const isOn = (group, key) => (q.getSet.get(group, key)?.value ?? DEFAULTS[key]) === 'on';

// ---------- Kata kasar ----------
const BASE_TOXIC = ['anjing', 'anjg', 'bangsat', 'bajingan', 'kontol', 'memek', 'ngentot', 'jancok', 'jancuk', 'goblok', 'tolol', 'kampret', 'brengsek', 'pepek', 'pukimak', 'keparat', 'asu', 'babi', 'tai'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };
// Huruf berulang dilipat ("anjiiing" → "anjing") supaya plesetan tetap ketahuan
const collapse = (w) => w.replace(/(.)\1+/g, '$1');

function tokens(text) {
    const norm = String(text).toLowerCase().replace(/[013457@$!]/g, (c) => LEET[c]);
    return norm.split(/[^a-z]+/).filter(Boolean).map(collapse);
}

function hasToxic(text, group) {
    const words = new Set([...BASE_TOXIC, ...q.listToxic.all(group).map((r) => r.word)].map(collapse));
    return tokens(text).some((t) => words.has(t));
}

// ---------- Virtex ----------
const INVISIBLE = /[̀-ͯ​-‏‪-‮⁠-⁯⠀ㅤ﻿︀-️]/g;

function isVirtex(msg, text) {
    const m = msg.message || {};
    if ((m.contactsArrayMessage?.contacts?.length || 0) > 15) return true;
    if (!text) return false;
    if (text.length > 4000) return true;
    if (/[̀-ͯ]{15,}/.test(text)) return true;
    if (/[^\s]{2500,}/.test(text)) return true;
    if (text.length >= 200 && (text.match(INVISIBLE) || []).length / text.length > 0.4) return true;
    return false;
}

// ---------- Anti-promosi ----------
const PROMO_LINK = /(chat\.whatsapp\.com\/|whatsapp\.com\/channel\/|wa\.me\/|t\.me\/|telegram\.me\/|discord\.gg\/)/i;
const PROMO_WORDS = /(slot\s*gacor|situs\s*(judi|slot|togel|bola)|link\s*alternatif|daftar\s*(sekarang|disini|di sini)|bonus\s*(new\s*member|deposit|harian)|deposit\s*(pertama|murah|bonus)|pinjol|pinjaman\s*(cepat|online|tanpa)|open\s*(order|po|jasa|bo|reseller|slot)|jasa\s*(followers|joki|topup|top up|pembuatan)|jual\s*(akun|followers|murah)|promo\s*(murah|terbatas)|diskon\s*\d+\s*%|chat\s*admin\s*(untuk|buat)\s*order)/i;
function isPromo(text) {
    return PROMO_LINK.test(text) || PROMO_WORDS.test(text);
}

// Dipanggil sebelum hal lain. true = pesan sudah ditangani.
const swNotice = new Map(); // grup -> waktu pemberitahuan terakhir
async function checkMessage(sock, msg, botConfig) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid?.endsWith('@g.us') || botConfig?.features?.moderation === false) return false;
    const sender = msg.key.participant;
    if (!sender || auth.isOwner(sender, botConfig)) return false;

    // Anti tag status: status WA yang menandai grup ini langsung dihapus (admin dikecualikan). Tidak menambah peringatan.
    if (isStatusMention(msg.message) && isOn(groupJid, 'antisw')) {
        let m;
        try { m = await sock.groupMetadata(groupJid); } catch { return false; }
        if (auth.findParticipant(m, sender)?.admin) return false;
        await moderation.deleteMessage(sock, groupJid, msg.key);
        const now = Date.now();
        if (now - (swNotice.get(groupJid) || 0) > 30_000) {
            swNotice.set(groupJid, now);
            await sock.sendMessage(groupJid, { text: `🚫 @${jidToNumber(sender)} dilarang menandai grup ini di status. Pesannya dihapus.`, mentions: [sender] }).catch(() => {});
        }
        return true;
    }

    const text = extractText(msg);
    let reason = null;
    if (isOn(groupJid, 'antivirtex') && isVirtex(msg, text)) reason = 'mengirim pesan virtex/bug';
    else if (text && isOn(groupJid, 'antitoxic') && hasToxic(text, groupJid)) reason = 'kata kasar';
    else if (text && isOn(groupJid, 'antipromo') && isPromo(text)) reason = 'promosi/iklan';
    if (!reason) return false;

    let meta;
    try { meta = await sock.groupMetadata(groupJid); } catch { return false; }
    if (auth.findParticipant(meta, sender)?.admin) return false;
    await moderation.processViolation(sock, groupJid, sender, msg, reason, botConfig);
    return true;
}

// ---------- Auto-reply ----------
const cooldown = new Map();
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function autoReply(sock, msg, text) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid.endsWith('@g.us') || !text) return false;
    const rows = q.listReplies.all(groupJid);
    if (!rows.length) return false;
    const lower = text.toLowerCase();
    const hit = rows.find((r) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(r.keyword)}(?![\\p{L}\\p{N}])`, 'u').test(lower));
    if (!hit) return false;
    const key = `${groupJid}:${hit.keyword}`;
    if (Date.now() - (cooldown.get(key) || 0) < 15_000) return false;
    cooldown.set(key, Date.now());
    await sock.sendMessage(groupJid, { text: hit.reply }, { quoted: msg });
    return true;
}
setInterval(() => { const now = Date.now(); for (const [k, t] of cooldown) if (now - t > 60_000) cooldown.delete(k); }, 60_000).unref();

// ---------- Perintah (khusus admin grup) ----------
async function guard(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) { await sock.sendMessage(from, { text: '❌ Hanya untuk grup.' }); return false; }
    return true;
}
async function adminOnly(sock, msg, botConfig) {
    if (!(await guard(sock, msg))) return false;
    const from = msg.key.remoteJid;
    const sender = msg.key.participant;
    if (auth.isOwner(sender, botConfig) || (await auth.isGroupAdmin(sock, from, sender))) return true;
    await sock.sendMessage(from, { text: '⛔ Kamu harus admin grup.' });
    return false;
}

function toggleCommand(key, label, extra) {
    return async (sock, msg, args, ctx, botConfig) => {
        const from = msg.key.remoteJid;
        const sub = (args[0] || '').toLowerCase();
        if (!(await guard(sock, msg))) return;
        if (!sub) {
            return sock.sendMessage(from, { text: `🛡️ *${label}* di grup ini: *${isOn(from, key) ? 'AKTIF' : 'MATI'}*\nUbah: *.${key} on* / *.${key} off*${extra || ''}` });
        }
        if (!(await adminOnly(sock, msg, botConfig))) return;
        if (sub === 'on' || sub === 'off') {
            q.setSet.run(from, key, sub);
            return sock.sendMessage(from, { text: `✅ ${label} sekarang *${sub === 'on' ? 'AKTIF' : 'MATI'}*.` });
        }
        return key === 'antitoxic' ? toxicWords(sock, msg, sub, args.slice(1)) : sock.sendMessage(from, { text: `❌ Gunakan: *.${key} on* atau *.${key} off*` });
    };
}

async function toxicWords(sock, msg, sub, rest) {
    const from = msg.key.remoteJid;
    const word = collapse((rest[0] || '').toLowerCase().replace(/[^a-z]/g, ''));
    if (sub === 'list') {
        const words = q.listToxic.all(from).map((r) => r.word);
        return sock.sendMessage(from, { text: `📋 Kata tambahan grup ini: ${words.length ? words.join(', ') : '(kosong)'}\nDaftar bawaan bot tetap berlaku.` });
    }
    if ((sub === 'add' || sub === 'del') && word.length >= 3) {
        if (sub === 'add') {
            if (q.countToxic.get(from).c >= 100) return sock.sendMessage(from, { text: '❌ Maksimal 100 kata tambahan.' });
            q.addToxic.run(from, word);
            return sock.sendMessage(from, { text: `✅ Kata *${word}* ditambahkan ke filter.` });
        }
        q.delToxic.run(from, word);
        return sock.sendMessage(from, { text: `🗑️ Kata *${word}* dihapus dari filter tambahan.` });
    }
    await sock.sendMessage(from, { text: '❌ Gunakan: *.antitoxic on|off*, *.antitoxic add [kata]*, *.antitoxic del [kata]*, *.antitoxic list*' });
}

async function cmdAutoReply(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await guard(sock, msg))) return;
    // Ambil dari teks asli supaya baris baru pada balasan tidak hilang
    const body = String(ctx.text || '').slice((ctx.prefix || '.').length).trim().replace(/^\S+\s*/, '');
    const m = body.match(/^(\S+)\s*([\s\S]*)$/);
    const sub = (m?.[1] || '').toLowerCase();
    const rest = m?.[2] || '';

    if (sub === 'list') {
        const rows = q.listReplies.all(from);
        if (!rows.length) return sock.sendMessage(from, { text: '📋 Belum ada auto-reply di grup ini.' });
        return sock.sendMessage(from, { text: '📋 *AUTO-REPLY GRUP*\n\n' + rows.map((r) => `• *${r.keyword}* → ${r.reply.length > 60 ? r.reply.slice(0, 60) + '…' : r.reply}`).join('\n') });
    }
    if (!['add', 'del'].includes(sub)) {
        return sock.sendMessage(from, { text: '❌ Format:\n*.autoreply add [kata] | [balasan]*\n*.autoreply del [kata]*\n*.autoreply list*\nContoh: .autoreply add rules | Baca aturan di deskripsi grup ya!' });
    }
    if (!(await adminOnly(sock, msg, botConfig))) return;

    if (sub === 'del') {
        const kw = rest.trim().toLowerCase();
        return sock.sendMessage(from, { text: q.delReply.run(from, kw).changes ? `🗑️ Auto-reply *${kw}* dihapus.` : '❌ Kata pemicu tidak ditemukan.' });
    }
    const [rawKw, ...replyParts] = rest.split('|');
    const keyword = (rawKw || '').trim().toLowerCase();
    const reply = replyParts.join('|').trim();
    if (!keyword || !reply) return sock.sendMessage(from, { text: '❌ Format: *.autoreply add [kata] | [balasan]*' });
    if (keyword.length < 2 || keyword.length > 40) return sock.sendMessage(from, { text: '❌ Kata pemicu 2–40 karakter.' });
    if (reply.length > 500) return sock.sendMessage(from, { text: '❌ Balasan maksimal 500 karakter.' });
    if (!q.getReply.get(from, keyword) && q.countReplies.get(from).c >= 30) return sock.sendMessage(from, { text: '❌ Maksimal 30 auto-reply per grup.' });
    q.addReply.run(from, keyword, reply);
    await sock.sendMessage(from, { text: `✅ Auto-reply disimpan.\nJika ada yang menulis *${keyword}* → bot membalas.` });
}

module.exports = {
    checkMessage, autoReply, isVirtex, hasToxic,
    cmdAntiToxic: toggleCommand('antitoxic', 'Filter kata kasar', '\nKata tambahan: *.antitoxic add [kata]*, *.antitoxic del [kata]*, *.antitoxic list*'),
    cmdAntiVirtex: toggleCommand('antivirtex', 'Anti-virtex'),
    cmdAutoReply,
    cmdAntiPromo: toggleCommand('antipromo', 'Anti-promosi'),
    cmdAntiSw: toggleCommand('antisw', 'Anti tag status (status yang menandai grup dihapus)'),
    isPromo, adminOnly, swNotice,
};
