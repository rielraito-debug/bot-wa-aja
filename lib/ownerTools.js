// Alat owner: .broadcast ke semua grup whitelist, serta .ban / .unban / .banlist (tabel blacklist)
const { stmts } = require('./db');
const auth = require('./auth');
const { normalizeJid, jidToNumber, sleep, formatDate } = require('./helpers');
const logger = require('./logger');

const MAX_TEXT = 1500;
const MAX_GROUPS = 100;
const GAP_MS = 1500; // jeda antar grup supaya tidak dianggap spam oleh WhatsApp

async function cmdBroadcast(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const text = (args.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.broadcast [pesan]* (atau reply pesan teks).\nDikirim ke semua grup yang di-whitelist (*.listgroups*).' });
    if (text.length > MAX_TEXT) return sock.sendMessage(from, { text: `❌ Pesan terlalu panjang (maks ${MAX_TEXT} karakter).` });

    const groups = stmts.listAllowedGroups.all().map((g) => g.group_jid).slice(0, MAX_GROUPS);
    if (!groups.length) return sock.sendMessage(from, { text: '❌ Belum ada grup yang di-whitelist.' });
    await sock.sendMessage(from, { text: `📢 Mengirim ke ${groups.length} grup...` });

    let ok = 0, fail = 0;
    for (const g of groups) {
        try { await sock.sendMessage(g, { text: `📢 *PENGUMUMAN*\n\n${text}` }); ok++; } catch (e) { fail++; logger.warn({ err: e.message, g }, 'broadcast gagal'); }
        await (opts.sleep || sleep)(opts.gap ?? GAP_MS);
    }
    await sock.sendMessage(from, { text: `✅ Broadcast selesai: *${ok}* terkirim${fail ? `, *${fail}* gagal` : ''}.` });
}

function targetOf(msg) {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    return info?.mentionedJid?.[0] || info?.participant || null;
}

async function cmdBan(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const raw = targetOf(msg);
    const target = normalizeJid(raw);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.ban @user [alasan]* (atau reply pesannya).' });
    if (auth.isOwner(target, botConfig) || auth.isCoownerOrHigher(target, botConfig)) return sock.sendMessage(from, { text: '❌ Owner dan co-owner tidak bisa diblokir.' });
    const reason = args.filter((a) => !a.startsWith('@')).join(' ').slice(0, 200) || 'tanpa alasan';
    stmts.addBlack.run(target, reason, normalizeJid(sender), Date.now());
    await sock.sendMessage(from, { text: `🚫 @${jidToNumber(target)} diblokir dari bot.\n📌 Alasan: ${reason}`, mentions: [raw] });
}

async function cmdUnban(sock, msg) {
    const from = msg.key.remoteJid;
    const raw = targetOf(msg);
    const target = normalizeJid(raw);
    if (!target) return sock.sendMessage(from, { text: '❌ Format: *.unban @user* (atau reply pesannya).' });
    const n = stmts.delBlack.run(target).changes;
    await sock.sendMessage(from, { text: n ? `✅ @${jidToNumber(target)} tidak lagi diblokir.` : `ℹ️ @${jidToNumber(target)} memang tidak sedang diblokir.`, mentions: [raw] });
}

async function cmdBanList(sock, msg) {
    const from = msg.key.remoteJid;
    const rows = stmts.listBlack.all();
    if (!rows.length) return sock.sendMessage(from, { text: '✅ Tidak ada pengguna yang diblokir.' });
    let txt = `🚫 *DAFTAR BLOKIR* (${rows.length})\n\n`;
    rows.slice(0, 30).forEach((r, i) => { txt += `${i + 1}. @${jidToNumber(r.user_jid)} — ${r.reason || '-'}\n    ${formatDate(r.added_at)}\n`; });
    if (rows.length > 30) txt += `\n... dan ${rows.length - 30} lainnya.`;
    await sock.sendMessage(from, { text: txt, mentions: rows.slice(0, 30).map((r) => r.user_jid) });
}

module.exports = { cmdBroadcast, cmdBan, cmdUnban, cmdBanList };
