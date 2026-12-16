const { stmts } = require('./db');
const { normalizeJid, jidToNumber, containsLink, extractText } = require('./helpers');
const logger = require('./logger');
const autoMaintenance = require('./autoMaintenance');
const pelanggaran = require('./pelanggaran');

const spamWindow = new Map();
const SPAM_THRESHOLD = parseInt(process.env.ANTISPAM_THRESHOLD || '10', 10);
const SPAM_WINDOW_MS = parseInt(process.env.ANTISPAM_WINDOW_SEC || '10', 10) * 1000;

function trackSpam(groupJid, userJid) {
    const key = `${groupJid}:${userJid}`;
    const now = Date.now();
    const arr = (spamWindow.get(key) || []).filter((t) => now - t < SPAM_WINDOW_MS);
    arr.push(now);
    spamWindow.set(key, arr);
    return arr.length;
}

function clearSpam(groupJid, userJid) { spamWindow.delete(`${groupJid}:${userJid}`); }
setInterval(() => {
    const now = Date.now();
    for (const [key, arr] of spamWindow.entries()) {
        const filtered = arr.filter((t) => now - t < SPAM_WINDOW_MS);
        if (filtered.length === 0) spamWindow.delete(key);
        else spamWindow.set(key, filtered);
    }
}, 30_000).unref();

autoMaintenance.registerCleanup('spam-window', () => spamWindow.clear());

async function deleteMessage(sock, chatJid, msgKey) {
    try { await sock.sendMessage(chatJid, { delete: msgKey }); } catch (e) {}
}

async function processViolation(sock, groupJid, userJid, msg, reason, botConfig) {
    const maxWarn = parseInt(botConfig?.moderation?.maxWarnings || process.env.MAX_WARNINGS || '3', 10);
    const userNumber = jidToNumber(userJid);
    const key = normalizeJid(userJid); // satu kunci untuk warning otomatis maupun manual

    if (msg?.key) await deleteMessage(sock, groupJid, msg.key);
    pelanggaran.log(groupJid, key, reason, msg?.message ? extractText(msg) : '');

    stmts.incWarn.run(groupJid, key, Date.now());
    const { count } = stmts.getWarn.get(groupJid, key);

    await sock.sendMessage(groupJid, {
        text: `⚠️ *@${userNumber}* melanggar aturan.\n\n📌 Alasan: *${reason}*\n📊 Peringatan: *${count}/${maxWarn}*`,
        mentions: [userJid],
    });

    if (count >= maxWarn) {
        try {
            const [res] = (await sock.groupParticipantsUpdate(groupJid, [userJid], 'remove')) || [];
            if (res && res.status !== '200') throw new Error(`status ${res.status}`);
            stmts.logKick.run(groupJid, key, reason, Date.now());
            stmts.resetWarn.run(groupJid, key);
            clearSpam(groupJid, userJid);
            await sock.sendMessage(groupJid, {
                text: `🚪 *@${userNumber}* telah dikeluarkan karena mencapai ${maxWarn} peringatan.`,
                mentions: [userJid],
            });
        } catch (e) {
            await sock.sendMessage(groupJid, { text: `❌ Gagal mengeluarkan @${userNumber}. Pastikan bot adalah admin grup.`, mentions: [userJid] });
        }
    }
    return count;
}

async function autoModerate(sock, msg, botConfig) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid?.endsWith('@g.us')) return false;
    if (!botConfig?.features?.moderation) return false;

    const sender = msg.key.participant || msg.key.remoteJid;
    if (!sender) return false;

    const { isOwner, findParticipant } = require('./auth');
    if (isOwner(sender, botConfig)) return false;

    let reason = null;
    if (botConfig.moderation?.antilink && containsLink(extractText(msg))) {
        reason = 'mengirim link';
    } else if (botConfig.moderation?.antispam && !msg.isAlbumItem) {
        const count = trackSpam(groupJid, sender);
        if (count >= SPAM_THRESHOLD) {
            clearSpam(groupJid, sender);
            reason = `spam ${count} pesan dalam ${SPAM_WINDOW_MS / 1000} detik`;
        }
    }
    if (!reason) return false;

    // Data grup baru diambil kalau memang ada pelanggaran. Kalau gagal diambil, jangan hukum siapa pun
    // (bisa jadi pengirimnya admin).
    let meta;
    try { meta = await sock.groupMetadata(groupJid); } catch (e) { return false; }
    if (findParticipant(meta, sender)?.admin) return false;

    await processViolation(sock, groupJid, sender, msg, reason, botConfig);
    return true;
}

async function cmdWarn(sock, msg, args, ctx, botConfig) {
    const groupJid = msg.key.remoteJid;
    if (!groupJid?.endsWith('@g.us')) return sock.sendMessage(groupJid, { text: '❌ Hanya untuk grup.' });

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
    if (!target) return sock.sendMessage(groupJid, { text: '❌ Format: .warn @user [alasan]' });

    const reason = args.filter((a) => !a.startsWith('@')).join(' ') || 'tanpa alasan';
    await processViolation(sock, groupJid, normalizeJid(target), null, reason, botConfig);
}

async function cmdResetWarn(sock, msg, args) {
    const groupJid = msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0] || ctxInfo?.participant;
    if (!target) return sock.sendMessage(groupJid, { text: '❌ Mention user atau reply pesan.' });
    stmts.resetWarn.run(groupJid, normalizeJid(target));
    await sock.sendMessage(groupJid, { text: `✅ Peringatan @${jidToNumber(target)} telah direset.`, mentions: [target] });
}

async function cmdWarnList(sock, msg) {
    const groupJid = msg.key.remoteJid;
    const rows = stmts.listWarns.all(groupJid);
    if (rows.length === 0) return sock.sendMessage(groupJid, { text: '📋 Belum ada peringatan.' });
    let txt = '📋 *DAFTAR PERINGATAN*\n\n';
    rows.forEach((r, i) => { txt += `${i + 1}. @${jidToNumber(r.user_jid)} — *${r.count}* warn\n`; });
    await sock.sendMessage(groupJid, { text: txt, mentions: rows.map((r) => r.user_jid) });
}

module.exports = { autoModerate, processViolation, cmdWarn, cmdResetWarn, cmdWarnList, clearSpam };