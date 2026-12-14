const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, extractText } = require('./helpers');
const autoMaintenance = require('./autoMaintenance');

const GLOBAL_SCOPE = '__global__';

function setAfk(userJid, reason, groupJid = GLOBAL_SCOPE) {
    const key = normalizeJid(userJid);
    if (!key) return null;
    stmts.setAfk.run(key, groupJid, reason || 'tanpa alasan', Date.now());
    return { userJid: key, reason: reason || 'tanpa alasan', groupJid, since: Date.now() };
}

function getAfk(userJid, groupJid = GLOBAL_SCOPE) {
    const key = normalizeJid(userJid);
    if (!key) return null;
    return stmts.getAfkGlobal.get(key, groupJid) || stmts.getAfkGlobal.get(key, GLOBAL_SCOPE) || null;
}

function getAfkAny(userJid) {
    const key = normalizeJid(userJid);
    if (!key) return null;
    return stmts.getAfkAny.get(key) || null;
}

function removeAfkAll(userJid) {
    const key = normalizeJid(userJid);
    if (!key) return null;
    const info = getAfkAny(key);
    if (info) stmts.delAfkAll.run(key);
    return info;
}

async function cmdAfk(sock, msg, args, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const isGroup = from.endsWith('@g.us');
    const scope = isGroup ? from : GLOBAL_SCOPE;
    const reason = args.join(' ').trim() || 'tanpa alasan';

    removeAfkAll(sender);
    setAfk(sender, reason, scope);
    
    await sock.sendMessage(from, {
        text: `💤 *@${jidToNumber(sender)}* sekarang AFK.\n\n📝 Alasan: _${reason}_\n⏱️ Sejak: ${new Date().toLocaleTimeString('id-ID')}\n\nSampai ketemu lagi! 👋`,
        mentions: [sender],
    });
}

async function checkWelcomeBack(sock, msg, botConfig) {
    if (!botConfig?.features?.afk) return false;
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!sender) return false;

    const info = getAfkAny(sender);
    if (!info) return false;

    const text = extractText(msg).toLowerCase();
    const prefix = botConfig.bot?.prefix || '.';
    // .afk dan .back ditangani perintahnya sendiri
    const cmd = text.startsWith(prefix) ? text.slice(prefix.length).trim().split(/\s+/)[0] : '';
    if (cmd === 'afk' || cmd === 'back') return false;

    removeAfkAll(sender);
    const duration = formatDuration(Date.now() - info.since);

    await sock.sendMessage(from, {
        text: `🎉 Selamat datang kembali, *@${jidToNumber(sender)}*!\n\n⏱️ Kamu AFK selama *${duration}*\n📝 Alasan tadi: _${info.reason}_`,
        mentions: [sender],
    });
    return true;
}

async function checkMentionsForAfk(sock, msg, botConfig) {
    if (!botConfig?.features?.afk) return;
    const from = msg.key.remoteJid;
    if (!from) return;

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo || msg.message?.imageMessage?.contextInfo || msg.message?.videoMessage?.contextInfo;
    if (!ctxInfo) return;

    const targets = new Set();
    if (Array.isArray(ctxInfo.mentionedJid)) {
        for (const j of ctxInfo.mentionedJid) targets.add(normalizeJid(j));
    }
    if (ctxInfo.participant) targets.add(normalizeJid(ctxInfo.participant));

    const botId = sock.user?.id ? normalizeJid(sock.user.id) : null;
    if (botId) targets.delete(botId);

    const list = Array.from(targets).filter(Boolean).slice(0, 3);

    for (const jid of list) {
        const info = getAfkAny(jid);
        if (!info) continue;

        const duration = formatDuration(Date.now() - info.since);
        await sock.sendMessage(from, {
            text: `💤 *@${jidToNumber(jid)}* sedang AFK.\n\n📝 Alasan: _${info.reason}_\n⏱️ Sejak ${duration} lalu\n\nSampai ketemu lagi! 👋`,
            mentions: [jid],
        });
    }
}

async function cmdAfkList(sock, msg) {
    const rows = stmts.listAfk.all();
    if (rows.length === 0) return sock.sendMessage(msg.key.remoteJid, { text: '📋 Tidak ada user yang sedang AFK.' });
    let txt = `📋 *DAFTAR USER AFK* (${rows.length})\n\n`;
    for (const r of rows.slice(0, 40)) txt += `• @${jidToNumber(r.user_jid)} — _${r.reason}_ (${formatDuration(Date.now() - r.since)})\n`;
    if (rows.length > 40) txt += `\n... dan ${rows.length - 40} lainnya.`;
    await sock.sendMessage(msg.key.remoteJid, { text: txt, mentions: rows.slice(0, 40).map((r) => r.user_jid) });
}

async function cmdBack(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const info = removeAfkAll(sender);
    if (!info) return sock.sendMessage(from, { text: 'ℹ️ Kamu tidak sedang AFK.' });
    await sock.sendMessage(from, { text: `🎉 Selamat datang kembali, *@${jidToNumber(sender)}*!\n⏱️ AFK selama *${formatDuration(Date.now() - info.since)}*`, mentions: [sender] });
}

module.exports = { setAfk, getAfk, getAfkAny, removeAfkAll, cmdAfk, cmdBack, cmdAfkList, checkWelcomeBack, checkMentionsForAfk };