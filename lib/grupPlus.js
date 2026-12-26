// Fitur grup tambahan: lapor admin, kelola grup, penjaga anti-*, blacklist, laporan mingguan, ulang tahun
const sharp = require('sharp');
const { db, stmts } = require('./db');
const auth = require('./auth');
const guard = require('./guard');
const moderation = require('./moderation');
const logger = require('./logger');
const { normalizeJid, jidToNumber } = require('./helpers');
const { contextOf, quotedKey, mediaOf, bodyOf, targetOf, reply } = require('./pesan');

db.exec(`CREATE TABLE IF NOT EXISTS group_blacklist (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, PRIMARY KEY (group_jid, user_jid));
CREATE TABLE IF NOT EXISTS birthdays (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, ddmm TEXT NOT NULL, PRIMARY KEY (group_jid, user_jid));
CREATE TABLE IF NOT EXISTS activity_daily (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (group_jid, user_jid, day));
CREATE TABLE IF NOT EXISTS join_log (group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, at INTEGER NOT NULL);`);

const TZ_MS = 8 * 3600_000; // WITA
const wita = (now) => new Date(now + TZ_MS);
const dayOf = (now) => wita(now).toISOString().slice(0, 10);
const lapor = new Map(); // grup:pengirim -> waktu terakhir

async function needAdmin(sock, msg, botConfig, needBot = true) {
    if (!(await guard.requireAdmin(sock, msg, botConfig))) return false;
    if (needBot && !(await auth.isBotAdmin(sock, msg.key.remoteJid))) {
        await reply(sock, msg, '⛔ Bot harus menjadi admin grup untuk perintah ini.');
        return false;
    }
    return true;
}

// ---------- Panggil admin ----------
function callAdmin(label, needQuote) {
    return async (sock, msg, args, ctx) => {
        const from = msg.key.remoteJid;
        const info = contextOf(msg);
        if (needQuote && !info?.stanzaId) return reply(sock, msg, '❌ Reply pesan yang mau dilaporkan dengan *.lapor [alasan]*');
        const key = `${from}:${ctx.senderNorm}`;
        if (Date.now() - (lapor.get(key) || 0) < 60_000) return reply(sock, msg, '⏳ Tunggu 1 menit sebelum memanggil admin lagi.');
        lapor.set(key, Date.now());
        const admins = (await sock.groupMetadata(from)).participants.filter((p) => p.admin).map((p) => p.id);
        const note = args.join(' ').slice(0, 200);
        await reply(sock, msg, `${label}${note ? `\n📝 ${note}` : ''}\n\n${admins.map((j) => `@${jidToNumber(j)}`).join(' ')}`, { mentions: admins });
    };
}

// ---------- Kelola grup ----------
async function cmdAdd(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const from = msg.key.remoteJid;
    const target = targetOf(msg, args);
    if (!target) return reply(sock, msg, '❌ Format: *.add 0812xxxxxxx*');
    const [res] = (await sock.groupParticipantsUpdate(from, [target], 'add')) || [];
    if (!res || res.status === '200') return reply(sock, msg, '✅ Member ditambahkan.');
    const link = `https://chat.whatsapp.com/${await sock.groupInviteCode(from)}`;
    await reply(sock, msg, `⚠️ Tidak bisa ditambahkan langsung (status ${res.status}). Kirimkan link ini kepadanya:\n${link}`);
}

async function cmdSetNamaGrup(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const name = bodyOf(msg);
    if (!name || name.length > 100) return reply(sock, msg, '❌ Format: *.setnamagrup [nama]* (maks 100 karakter)');
    await sock.groupUpdateSubject(msg.key.remoteJid, name);
    await reply(sock, msg, '✅ Nama grup diubah.');
}

async function cmdSetDesk(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const desc = bodyOf(msg);
    if (!desc || desc.length > 2000) return reply(sock, msg, '❌ Format: *.setdesk [deskripsi]* (maks 2000 karakter)');
    await sock.groupUpdateDescription(msg.key.remoteJid, desc);
    await reply(sock, msg, '✅ Deskripsi grup diubah.');
}

async function cmdSetPpGrup(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const media = mediaOf(sock, msg, 'image');
    if (!media) return reply(sock, msg, '❌ Kirim/reply gambar dengan *.setppgrup*');
    const image = await sharp(await media.download()).resize(640, 640, { fit: 'cover' }).jpeg().toBuffer();
    await sock.updateProfilePicture(msg.key.remoteJid, image);
    await reply(sock, msg, '✅ Foto grup diubah.');
}

async function cmdRevoke(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    await sock.groupRevokeInvite(msg.key.remoteJid);
    await reply(sock, msg, '✅ Link grup lama sudah tidak berlaku. Ambil yang baru dengan *.linkgrup*');
}

async function cmdAccJoin(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const from = msg.key.remoteJid;
    const list = (await sock.groupRequestParticipantsList(from)) || [];
    if (!list.length) return reply(sock, msg, 'ℹ️ Tidak ada permintaan gabung.');
    const [sub, which] = args.map((a) => a.toLowerCase());
    if (sub !== 'terima' && sub !== 'tolak') {
        const lines = list.map((r, i) => `${i + 1}. ${jidToNumber(r.phone_number || r.jid)}`).join('\n');
        return reply(sock, msg, `📥 *PERMINTAAN GABUNG*\n${lines}\n\n*.accjoin terima semua* / *.accjoin tolak 1*`);
    }
    const chosen = which === 'semua' ? list : [list[Number(which) - 1]].filter(Boolean);
    if (!chosen.length) return reply(sock, msg, '❌ Sebutkan nomor urut atau *semua*.');
    await sock.groupRequestParticipantsUpdate(from, chosen.map((r) => r.jid), sub === 'terima' ? 'approve' : 'reject');
    await reply(sock, msg, `✅ ${chosen.length} permintaan ${sub === 'terima' ? 'diterima' : 'ditolak'}.`);
}

async function cmdPin(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig))) return;
    const key = quotedKey(msg, sock);
    if (!key) return reply(sock, msg, '❌ Reply pesan yang mau disematkan dengan *.pin [1|7|30 hari]*');
    const days = [1, 7, 30].includes(Number(args[0])) ? Number(args[0]) : 1;
    await sock.sendMessage(msg.key.remoteJid, { pin: key, type: 1, time: days * 86400 });
}

async function cmdHapus(sock, msg, args, ctx, botConfig) {
    const key = quotedKey(msg, sock);
    if (!(await needAdmin(sock, msg, botConfig, !key?.fromMe))) return;
    if (!key) return reply(sock, msg, '❌ Reply pesan yang mau dihapus dengan *.hapus*');
    await sock.sendMessage(msg.key.remoteJid, { delete: key });
}

// ---------- Penjaga ----------
const ANTI = { antimedia: 'mengirim media', antistiker: 'mengirim stiker', antitagmassal: 'tag massal', antiluar: 'nomor luar negeri' };

function toggle(key) {
    return async (sock, msg, args, ctx, botConfig) => {
        if (!(await needAdmin(sock, msg, botConfig, false))) return;
        const from = msg.key.remoteJid;
        const sub = (args[0] || '').toLowerCase();
        if (sub !== 'on' && sub !== 'off') return reply(sock, msg, `🛡️ *.${key}*: *${guard.getFlag(from, key) === 'on' ? 'AKTIF' : 'MATI'}*\nUbah: *.${key} on* / *.${key} off*`);
        guard.setFlag(from, key, sub);
        await reply(sock, msg, `✅ .${key} sekarang *${sub === 'on' ? 'AKTIF' : 'MATI'}*. Bot perlu jadi admin.`);
    };
}

// Catat aktivitas harian dan jalankan anti-media/stiker/tag. true = pesan sudah ditangani.
async function checkMessage(sock, msg, botConfig, now = Date.now()) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant;
    if (!from?.endsWith('@g.us') || !sender) return false;
    db.prepare('INSERT INTO activity_daily VALUES (?, ?, ?, 1) ON CONFLICT(group_jid, user_jid, day) DO UPDATE SET count = count + 1')
        .run(from, normalizeJid(sender), dayOf(now));
    if (botConfig?.features?.moderation === false || auth.isOwner(sender, botConfig)) return false;

    const m = msg.message || {};
    const on = (k) => guard.getFlag(from, k) === 'on';
    let reason = null;
    if (on('antistiker') && m.stickerMessage) reason = ANTI.antistiker;
    else if (on('antimedia') && (m.imageMessage || m.videoMessage || m.audioMessage || m.documentMessage)) reason = ANTI.antimedia;
    else if (on('antitagmassal') && (contextOf(msg)?.mentionedJid?.length || 0) >= 5) reason = ANTI.antitagmassal;
    if (!reason) return false;

    let meta;
    try { meta = await sock.groupMetadata(from); } catch { return false; }
    if (auth.findParticipant(meta, sender)?.admin) return false;
    await moderation.processViolation(sock, from, sender, msg, reason, botConfig);
    return true;
}

// Dipanggil saat member masuk. true = langsung dikeluarkan.
async function onJoin(sock, group, userJid, phoneJid, botConfig, now = Date.now()) {
    const ids = [userJid, phoneJid].filter(Boolean).map(normalizeJid);
    db.prepare('INSERT INTO join_log VALUES (?, ?, ?)').run(group, ids[0], now);
    if (ids.some((j) => auth.isOwner(j, botConfig))) return false;
    let reason = ids.some((j) => db.prepare('SELECT 1 FROM group_blacklist WHERE group_jid=? AND user_jid=?').get(group, j)) ? 'blacklist' : null;
    // Nomor asli baru diketahui kalau WhatsApp mengirimnya; ID tersembunyi (@lid) tidak ditebak
    const phone = [phoneJid, userJid].find((j) => j?.endsWith('@s.whatsapp.net'));
    if (!reason && phone && guard.getFlag(group, 'antiluar') === 'on' && !jidToNumber(phone).startsWith('62')) reason = ANTI.antiluar;
    if (!reason) return false;
    try {
        await sock.groupParticipantsUpdate(group, [userJid], 'remove');
        stmts.logKick.run(group, ids[0], reason, now);
        await sock.sendMessage(group, { text: `🚫 @${jidToNumber(userJid)} dikeluarkan (${reason}).`, mentions: [userJid] });
    } catch (e) { logger.warn({ err: e.message }, 'gagal mengeluarkan member'); return false; }
    return true;
}

async function cmdBlacklist(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig, false))) return;
    const from = msg.key.remoteJid;
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'list') {
        const rows = db.prepare('SELECT user_jid FROM group_blacklist WHERE group_jid=?').all(from);
        return reply(sock, msg, rows.length ? `🚫 *BLACKLIST*\n${rows.map((r, i) => `${i + 1}. ${jidToNumber(r.user_jid)}`).join('\n')}` : 'ℹ️ Blacklist kosong.');
    }
    const target = targetOf(msg, args.slice(1));
    if ((sub !== 'add' && sub !== 'del') || !target) return reply(sock, msg, '❌ Format: *.blacklist add|del @user/nomor* atau *.blacklist list*');
    const jid = normalizeJid(target);
    if (sub === 'del') return reply(sock, msg, db.prepare('DELETE FROM group_blacklist WHERE group_jid=? AND user_jid=?').run(from, jid).changes ? '✅ Dihapus dari blacklist.' : '❌ Tidak ada di blacklist.');
    if (auth.isOwner(jid, botConfig)) return reply(sock, msg, '❌ Owner tidak bisa di-blacklist.');
    db.prepare('INSERT OR IGNORE INTO group_blacklist VALUES (?, ?)').run(from, jid);
    await reply(sock, msg, '✅ Masuk blacklist. Nomor ini otomatis dikeluarkan saat bergabung.');
}

// ---------- Laporan mingguan ----------
function report(group, now = Date.now()) {
    const since = now - 7 * 86400_000;
    const sinceDay = dayOf(now - 6 * 86400_000);
    const top = db.prepare('SELECT user_jid, SUM(count) AS n FROM activity_daily WHERE group_jid=? AND day>=? GROUP BY user_jid ORDER BY n DESC').all(group, sinceDay);
    const joins = db.prepare('SELECT COUNT(DISTINCT user_jid) AS n FROM join_log WHERE group_jid=? AND at>?').get(group, since).n;
    const bad = db.prepare('SELECT COUNT(*) AS n FROM violations WHERE group_jid=? AND at>?').get(group, since).n;
    const best = top.slice(0, 5);
    const text = `📊 *LAPORAN 7 HARI*\n\n💬 Pesan: ${top.reduce((a, r) => a + r.n, 0)}\n👥 Member aktif: ${top.length}\n🆕 Member baru: ${joins}\n⚠️ Pelanggaran: ${bad}`
        + (best.length ? `\n\n🏆 *Teraktif*\n${best.map((r, i) => `${i + 1}. @${jidToNumber(r.user_jid)} — ${r.n}`).join('\n')}` : '');
    return { text, mentions: best.map((r) => r.user_jid) };
}

async function cmdLaporan(sock, msg, args, ctx, botConfig) {
    if (!(await needAdmin(sock, msg, botConfig, false))) return;
    const from = msg.key.remoteJid;
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'on' || sub === 'off') {
        guard.setFlag(from, 'laporan', sub);
        return reply(sock, msg, sub === 'on' ? '✅ Laporan otomatis tiap Senin 08:00 WITA aktif.' : '✅ Laporan otomatis dimatikan.');
    }
    const r = report(from);
    await reply(sock, msg, r.text, { mentions: r.mentions });
}

// ---------- Ulang tahun ----------
async function cmdSetUltah(sock, msg, args, ctx) {
    const from = msg.key.remoteJid;
    if ((args[0] || '').toLowerCase() === 'hapus') {
        db.prepare('DELETE FROM birthdays WHERE group_jid=? AND user_jid=?').run(from, ctx.senderNorm);
        return reply(sock, msg, '✅ Tanggal ulang tahunmu dihapus.');
    }
    const m = /^(\d{1,2})[-/](\d{1,2})$/.exec(args[0] || '');
    const d = m && new Date(Date.UTC(2024, Number(m[2]) - 1, Number(m[1])));
    if (!d || d.getUTCDate() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1) return reply(sock, msg, '❌ Format: *.setultah 17-08* (tanggal-bulan) atau *.setultah hapus*');
    const ddmm = `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    db.prepare('INSERT OR REPLACE INTO birthdays VALUES (?, ?, ?)').run(from, ctx.senderNorm, ddmm);
    await reply(sock, msg, `🎂 Disimpan: ${ddmm}. Bot akan mengucapkan jam 07:00 WITA.`);
}

async function cmdUltah(sock, msg) {
    const rows = db.prepare('SELECT user_jid, ddmm FROM birthdays WHERE group_jid=? ORDER BY substr(ddmm,4), substr(ddmm,1,2)').all(msg.key.remoteJid);
    if (!rows.length) return reply(sock, msg, 'ℹ️ Belum ada data. Isi dengan *.setultah 17-08*');
    await reply(sock, msg, `🎂 *ULANG TAHUN*\n${rows.map((r) => `• ${r.ddmm} — @${jidToNumber(r.user_jid)}`).join('\n')}`, { mentions: rows.map((r) => r.user_jid) });
}

// ---------- Penjadwal ----------
async function tick(sock, now = Date.now()) {
    const groupLock = require('./groupLock');
    const d = wita(now);
    const date = dayOf(now);
    const hour = d.getUTCHours();
    const once = async (group, key, fn) => {
        if (guard.getFlag(group, key) === date || !groupLock.isWhitelisted(group)) return;
        guard.setFlag(group, key, date);
        await fn().catch((e) => logger.warn({ err: e.message, group }, key));
    };
    if (hour >= 7 && hour < 12) {
        const ddmm = `${date.slice(8)}-${date.slice(5, 7)}`;
        const byGroup = new Map();
        for (const r of db.prepare('SELECT group_jid, user_jid FROM birthdays WHERE ddmm=?').all(ddmm)) byGroup.set(r.group_jid, [...(byGroup.get(r.group_jid) || []), r.user_jid]);
        for (const [group, users] of byGroup) {
            await once(group, 'ultah_last', () => sock.sendMessage(group, { text: `🎉 Selamat ulang tahun ${users.map((j) => `@${jidToNumber(j)}`).join(' ')}! Semoga sehat dan sukses selalu. 🎂`, mentions: users }));
        }
    }
    if (d.getUTCDay() === 1 && hour >= 8 && hour < 12) {
        for (const { group_jid } of db.prepare("SELECT group_jid FROM group_flags WHERE key='laporan' AND value='on'").all()) {
            await once(group_jid, 'laporan_last', () => sock.sendMessage(group_jid, report(group_jid, now)));
        }
        db.prepare('DELETE FROM activity_daily WHERE day < ?').run(dayOf(now - 30 * 86400_000));
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => {
        const sock = getSock();
        if (sock) tick(sock).catch((e) => logger.warn({ err: e.message }, 'grup tick'));
    }, 60_000);
    timer.unref();
}

module.exports = {
    cmdTagAdmin: callAdmin('📣 *Memanggil admin*', false), cmdLapor: callAdmin('🚨 *LAPORAN KE ADMIN*', true),
    cmdAdd, cmdSetNamaGrup, cmdSetDesk, cmdSetPpGrup, cmdRevoke, cmdAccJoin, cmdPin, cmdHapus,
    cmdAntiMedia: toggle('antimedia'), cmdAntiStiker: toggle('antistiker'), cmdAntiTagMassal: toggle('antitagmassal'), cmdAntiLuar: toggle('antiluar'),
    cmdBlacklist, cmdLaporan, cmdSetUltah, cmdUltah, checkMessage, onJoin, report, tick, start,
};
