// Alat owner: .broadcast ke semua grup whitelist
const { stmts } = require('./db');
const { sleep } = require('./helpers');
const logger = require('./logger');
const jadwalPesan = require('./jadwalPesan');

const MAX_TEXT = 1500;
const MAX_GROUPS = 100;
const GAP_MS = 1500; // jeda antar grup supaya tidak dianggap spam oleh WhatsApp

async function cmdBroadcast(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    // Ambil dari teks asli supaya baris baru tidak hilang
    const typed = ctx?.text ? ctx.text.replace(/^\s*\S+/, '').trim() : args.join(' ').trim();
    if (await jadwalPesan.handleJadwal(sock, msg, args, typed, quoted)) return;
    const text = (typed || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.broadcast [pesan]* (atau reply pesan teks).\nDikirim ke semua grup yang di-whitelist (*.listgroups*).\nJadwalkan: *.broadcast 25-12-2026 00:00 [pesan]*' });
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

module.exports = { cmdBroadcast };
