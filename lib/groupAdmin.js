// Manajemen grup: .rules/.setrules, .kickinactive, dan jadwal buka/tutup grup (.jadwalgrup, zona WITA)
const { db, stmts } = require('./db');
const auth = require('./auth');
const guard = require('./guard');
const { normalizeJid, jidToNumber, formatDate, sleep } = require('./helpers');
const logger = require('./logger');

const MAX_RULES = 1500;
const TZ_MS = 8 * 3600_000; // WITA

// ---------- Aturan grup ----------
async function cmdRules(sock, msg) {
    const from = msg.key.remoteJid;
    const rules = guard.getFlag(from, 'rules');
    await sock.sendMessage(from, { text: rules ? `📜 *ATURAN GRUP*\n\n${rules}` : 'ℹ️ Grup ini belum punya aturan. Admin bisa mengisinya dengan *.setrules [teks]*.' });
}

async function cmdSetRules(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const raw = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
    // Pertahankan baris baru: ambil teks setelah nama perintah, bukan dari args yang sudah dipecah per spasi
    const body = (raw.replace(/^\S+\s*/, '') || quoted).trim();
    if (!body) return sock.sendMessage(from, { text: '❌ Format: *.setrules [teks aturan]* (boleh banyak baris, atau reply teks aturan).\nHapus aturan: *.setrules hapus*' });
    if (body.toLowerCase() === 'hapus') { guard.delFlag(from, 'rules'); return sock.sendMessage(from, { text: '🗑️ Aturan grup dihapus.' }); }
    if (body.length > MAX_RULES) return sock.sendMessage(from, { text: `❌ Aturan terlalu panjang (maks ${MAX_RULES} karakter).` });
    guard.setFlag(from, 'rules', body);
    await sock.sendMessage(from, { text: '✅ Aturan grup disimpan. Member baru akan otomatis melihatnya, dan siapa pun bisa membukanya dengan *.rules*.' });
}

async function sendRules(sock, groupJid) {
    const rules = guard.getFlag(groupJid, 'rules');
    if (rules) await sock.sendMessage(groupJid, { text: `📜 *ATURAN GRUP*\n\n${rules}` });
}

// ---------- Kick member tidak aktif ----------
const pendingKick = new Map(); // "grup:admin" -> { jids, expires }
const KICK_CONFIRM_MS = 60_000;
const MAX_KICK = 30;

function keysOf(p) {
    return [...new Set([p.id, p.jid, p.phoneNumber, p.lid].map((j) => normalizeJid(j)).filter(Boolean))];
}

async function cmdKickInactive(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
    const key = `${from}:${normalizeJid(sender)}`;

    if ((args[0] || '').toLowerCase() === 'ya') {
        const p = pendingKick.get(key);
        pendingKick.delete(key);
        if (!p || p.expires < Date.now()) return sock.sendMessage(from, { text: '❌ Tidak ada daftar yang menunggu konfirmasi (atau sudah lewat 60 detik). Mulai lagi dengan *.kickinactive [hari]*.' });
        if (!(await auth.isBotAdmin(sock, from))) return sock.sendMessage(from, { text: '⛔ Bot harus menjadi admin grup untuk perintah ini.' });
        let ok = 0, fail = 0;
        for (const jid of p.jids) {
            try {
                const [res] = (await sock.groupParticipantsUpdate(from, [jid], 'remove')) || [];
                if (res && res.status !== '200') throw new Error(`status ${res.status}`);
                stmts.logKick.run(from, normalizeJid(jid), 'tidak aktif', Date.now());
                ok++;
            } catch (e) { fail++; logger.warn({ err: e.message }, 'kickinactive gagal'); }
            await (opts.sleep || sleep)(opts.gap ?? 1000);
        }
        return sock.sendMessage(from, { text: `🚪 Selesai: *${ok}* member tidak aktif dikeluarkan${fail ? `, *${fail}* gagal` : ''}.` });
    }

    const days = args[0] === undefined ? 30 : Number(args[0]);
    if (!Number.isInteger(days) || days < 7 || days > 365) return sock.sendMessage(from, { text: '❌ Format: *.kickinactive [hari]* (7–365, bawaan 30).\nMenampilkan member yang tidak mengirim pesan selama N hari; dikeluarkan setelah konfirmasi.' });

    const meta = await sock.groupMetadata(from);
    const botIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => jidToNumber(j));
    const cutoff = Date.now() - days * 86400_000;
    const inactive = [];
    let untracked = 0;
    for (const p of meta.participants) {
        if (p.admin || botIds.includes(jidToNumber(p.id))) continue;
        const keys = keysOf(p);
        if (keys.some((k) => auth.isOwner(k, botConfig))) continue;
        const rows = keys.map((k) => stmts.getMember.get(from, k)).filter(Boolean);
        if (!rows.length) { untracked++; continue; }
        const lastSeen = Math.max(...rows.map((r) => r.last_active || r.joined_at || 0));
        if (lastSeen < cutoff) inactive.push({ jid: p.id, lastSeen });
    }
    const note = untracked ? `\nℹ️ ${untracked} member belum terdata aktivitasnya (belum pernah terlihat bot) dan tidak ikut dihitung.` : '';
    if (!inactive.length) return sock.sendMessage(from, { text: `✅ Tidak ada member yang tidak aktif selama ${days} hari.${note}` });

    inactive.sort((a, b) => a.lastSeen - b.lastSeen);
    const list = inactive.slice(0, MAX_KICK);
    pendingKick.set(key, { jids: list.map((x) => x.jid), expires: Date.now() + KICK_CONFIRM_MS });
    let txt = `🧹 *MEMBER TIDAK AKTIF* (> ${days} hari)\nDitemukan *${inactive.length}*${inactive.length > MAX_KICK ? ` (${MAX_KICK} teratas akan diproses sekarang)` : ''}:\n\n`;
    list.forEach((x, i) => { txt += `${i + 1}. @${jidToNumber(x.jid)} — terakhir ${x.lastSeen ? formatDate(x.lastSeen) : '-'}\n`; });
    txt += `${note}\n\n⚠️ Ketik *.kickinactive ya* dalam 60 detik untuk mengeluarkan mereka.`;
    await sock.sendMessage(from, { text: txt, mentions: list.map((x) => x.jid) });
}

// ---------- Jadwal buka/tutup grup ----------
const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

async function cmdJadwalGrup(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
    const cur = guard.getFlag(from, 'schedule');
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'off' || sub === 'hapus') {
        guard.delFlag(from, 'schedule');
        return sock.sendMessage(from, { text: '✅ Jadwal buka/tutup grup dihapus.' });
    }
    if (!args.length) {
        const s = cur ? JSON.parse(cur) : null;
        return sock.sendMessage(from, { text: `⏰ *JADWAL GRUP* (WITA)\n${s ? `🔒 Tutup: *${s.close}*\n🔓 Buka: *${s.open}*` : 'Belum diatur.'}\n\nAtur: *.jadwalgrup [jam tutup] [jam buka]*\nContoh: *.jadwalgrup 23:00 06:00*\nHapus: *.jadwalgrup off*\nBot harus admin grup.` });
    }
    const [close, open] = args;
    if (!HHMM.test(close || '') || !HHMM.test(open || '') || close === open) {
        return sock.sendMessage(from, { text: '❌ Format: *.jadwalgrup [jam tutup] [jam buka]* dengan jam 24 jam HH:MM yang berbeda.\nContoh: *.jadwalgrup 23:00 06:00*' });
    }
    guard.setFlag(from, 'schedule', JSON.stringify({ close, open }));
    await sock.sendMessage(from, { text: `✅ Jadwal diatur (WITA):\n🔒 Tutup *${close}*\n🔓 Buka *${open}*\nPastikan bot adalah admin grup.` });
}

const fired = new Set();
const inWindow = (nowMin, target) => ((nowMin - target + 1440) % 1440) < 5; // jendela 5 menit supaya tahan telat/restart

async function scheduleTick(sock, now = Date.now()) {
    const groupLock = require('./groupLock');
    const d = new Date(now + TZ_MS);
    const date = d.toISOString().slice(0, 10);
    const nowMin = d.getUTCHours() * 60 + d.getUTCMinutes();
    for (const k of fired) if (!k.endsWith(date)) fired.delete(k);
    const rows = db.prepare("SELECT group_jid, value FROM group_flags WHERE key='schedule'").all();
    for (const row of rows) {
        if (!groupLock.isWhitelisted(row.group_jid)) continue;
        let s;
        try { s = JSON.parse(row.value); } catch { continue; }
        for (const [type, hhmm, setting, text] of [
            ['close', s.close, 'announcement', '🔒 Grup ditutup sesuai jadwal. Hanya admin yang bisa kirim pesan.'],
            ['open', s.open, 'not_announcement', '🔓 Grup dibuka sesuai jadwal. Selamat beraktivitas!'],
        ]) {
            if (!HHMM.test(hhmm || '') || !inWindow(nowMin, toMin(hhmm))) continue;
            const mark = `${row.group_jid}:${type}:${date}`;
            if (fired.has(mark)) continue;
            fired.add(mark);
            try {
                await sock.groupSettingUpdate(row.group_jid, setting);
                await sock.sendMessage(row.group_jid, { text });
            } catch (e) { logger.warn({ err: e.message, group: row.group_jid, type }, 'jadwal grup gagal (bot admin?)'); }
        }
    }
}

let schedTimer = null;
function startScheduler(getSock) {
    if (schedTimer) return;
    schedTimer = setInterval(() => {
        const sock = getSock();
        if (sock) scheduleTick(sock).catch((e) => logger.error({ err: e.message }, 'scheduleTick'));
    }, 30_000);
    schedTimer.unref();
}

module.exports = { cmdRules, cmdSetRules, sendRules, cmdKickInactive, cmdJadwalGrup, scheduleTick, startScheduler };
