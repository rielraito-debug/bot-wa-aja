// .simpan nama (reply pesan) dan .ambil nama: simpan teks, gambar, video, VN, stiker, atau dokumen per grup
const { db } = require('./db');
const { isAdminOrOwner } = require('./guard');
const { unwrapMessage } = require('./helpers');
const logger = require('./logger');

db.exec(`CREATE TABLE IF NOT EXISTS saved_messages (
    group_jid TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    text TEXT,
    media BLOB,
    mimetype TEXT,
    filename TEXT,
    PRIMARY KEY (group_jid, name)
)`);

const q = {
    set: db.prepare('INSERT OR REPLACE INTO saved_messages (group_jid, name, type, text, media, mimetype, filename) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    get: db.prepare('SELECT * FROM saved_messages WHERE group_jid=? AND name=?'),
    names: db.prepare('SELECT name, type FROM saved_messages WHERE group_jid=? ORDER BY name'),
    del: db.prepare('DELETE FROM saved_messages WHERE group_jid=? AND name=?'),
};

// Batas kecil: isi database ikut dibackup ke chat owner tiap hari
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS = 20;
const TYPES = { imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio', stickerMessage: 'sticker', documentMessage: 'document' };

async function cmdSimpan(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || from;
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    if (!(await isAdminOrOwner(sock, from, sender, botConfig))) return reply('⛔ Hanya admin yang bisa menyimpan atau menghapus.');

    const sub = (args[0] || '').toLowerCase();
    if (sub === 'del' || sub === 'hapus') {
        return reply(q.del.run(from, (args[1] || '').toLowerCase()).changes ? '🗑️ Dihapus.' : '❌ Nama tidak ditemukan.');
    }
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage ? unwrapMessage(info.quotedMessage) : null;
    if (!/^[\w-]{1,30}$/.test(sub) || !quoted) return reply('❌ Reply pesannya lalu ketik *.simpan nama* (huruf/angka, tanpa spasi).\nHapus: *.simpan del nama*');
    if (!q.get.get(from, sub) && q.names.all(from).length >= MAX_ITEMS) return reply(`❌ Penuh (maks ${MAX_ITEMS}). Hapus yang lama dulu.`);

    const key = Object.keys(TYPES).find((k) => quoted[k]) || (quoted.documentWithCaptionMessage ? 'documentMessage' : null);
    const text = quoted.conversation || quoted.extendedTextMessage?.text || '';
    if (!key) {
        if (!text) return reply('❌ Jenis pesan ini belum bisa disimpan.');
        q.set.run(from, sub, 'text', text, null, null, null);
    } else {
        const m = quoted[key];
        const terlaluBesar = '❌ File terlalu besar (maks 2 MB).';
        if (Number(m?.fileLength || 0) > MAX_BYTES) return reply(terlaluBesar);
        let media;
        try {
            media = await sock.downloadMediaMessage({ message: quoted, key: { remoteJid: from, id: info.stanzaId, participant: info.participant } });
        } catch (e) { logger.warn({ err: e.message }, 'simpan: gagal unduh'); }
        if (!media) return reply('❌ Gagal mengunduh file. Kirim ulang lalu coba lagi.');
        if (media.length > MAX_BYTES) return reply(terlaluBesar);
        q.set.run(from, sub, TYPES[key], m?.caption || null, media, m?.mimetype || null, m?.fileName || null);
    }
    await reply(`✅ Disimpan. Panggil dengan *.ambil ${sub}*`);
}

async function cmdAmbil(sock, msg, args) {
    const from = msg.key.remoteJid;
    const name = (args[0] || '').toLowerCase();
    const reply = (content) => sock.sendMessage(from, content, { quoted: msg });
    const r = name && q.get.get(from, name);
    if (!r) {
        const rows = q.names.all(from);
        return reply({ text: rows.length ? '📦 *TERSIMPAN*\n\n' + rows.map((x) => `• ${x.name} (${x.type})`).join('\n') + '\n\nPanggil: *.ambil nama*' : '📦 Belum ada yang disimpan. Admin: reply pesan lalu *.simpan nama*' });
    }
    if (r.type === 'text') return reply({ text: r.text });
    const content = { [r.type]: r.media };
    if (r.text && r.type !== 'audio' && r.type !== 'sticker') content.caption = r.text;
    if (r.type === 'audio') Object.assign(content, { mimetype: r.mimetype || 'audio/ogg; codecs=opus', ptt: /ogg/.test(r.mimetype || '') });
    if (r.type === 'document') Object.assign(content, { mimetype: r.mimetype || 'application/octet-stream', fileName: r.filename || r.name });
    await reply(content);
}

module.exports = { cmdSimpan, cmdAmbil };
