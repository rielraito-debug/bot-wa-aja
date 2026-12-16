// .polling/.vote (voting teks) dan .absen/.hadir (daftar hadir) untuk grup
const { db } = require('./db');
const guard = require('./guard');
const { normalizeJid, jidToNumber } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS polls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL,
    creator TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id INTEGER NOT NULL,
    user_jid TEXT NOT NULL,
    option INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_jid)
);
CREATE TABLE IF NOT EXISTS absen (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    title TEXT NOT NULL,
    creator TEXT NOT NULL,
    closed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS absen_marks (
    absen_id INTEGER NOT NULL,
    user_jid TEXT NOT NULL,
    marked_at INTEGER NOT NULL,
    PRIMARY KEY (absen_id, user_jid)
);
CREATE INDEX IF NOT EXISTS idx_polls_group ON polls(group_jid, closed);
CREATE INDEX IF NOT EXISTS idx_absen_group ON absen(group_jid, closed);`);

const q = {
    activePoll: db.prepare('SELECT * FROM polls WHERE group_jid=? AND closed=0 ORDER BY id DESC LIMIT 1'),
    addPoll: db.prepare('INSERT INTO polls (group_jid, question, options, creator, created_at) VALUES (?, ?, ?, ?, ?)'),
    closePoll: db.prepare('UPDATE polls SET closed=1 WHERE id=?'),
    vote: db.prepare('INSERT OR REPLACE INTO poll_votes (poll_id, user_jid, option) VALUES (?, ?, ?)'),
    tally: db.prepare('SELECT option, COUNT(*) AS c FROM poll_votes WHERE poll_id=? GROUP BY option'),
    activeAbsen: db.prepare('SELECT * FROM absen WHERE group_jid=? AND closed=0 ORDER BY id DESC LIMIT 1'),
    addAbsen: db.prepare('INSERT INTO absen (group_jid, title, creator, created_at) VALUES (?, ?, ?, ?)'),
    closeAbsen: db.prepare('UPDATE absen SET closed=1 WHERE id=?'),
    mark: db.prepare('INSERT OR IGNORE INTO absen_marks (absen_id, user_jid, marked_at) VALUES (?, ?, ?)'),
    marks: db.prepare('SELECT user_jid, marked_at FROM absen_marks WHERE absen_id=? ORDER BY marked_at'),
    pruneVotes: db.prepare('DELETE FROM poll_votes WHERE poll_id IN (SELECT id FROM polls WHERE created_at < ?)'),
    prunePolls: db.prepare('DELETE FROM polls WHERE created_at < ?'),
    pruneMarks: db.prepare('DELETE FROM absen_marks WHERE absen_id IN (SELECT id FROM absen WHERE created_at < ?)'),
    pruneAbsen: db.prepare('DELETE FROM absen WHERE created_at < ?'),
};
// Buang polling & absen yang lebih tua dari 30 hari
try { const cut = Date.now() - 30 * 86400_000; q.pruneVotes.run(cut); q.prunePolls.run(cut); q.pruneMarks.run(cut); q.pruneAbsen.run(cut); } catch {}

const senderOf = (msg) => msg.key.participant || msg.key.remoteJid;
const MAX_OPTIONS = 10;

function pollText(poll, final) {
    const opts = JSON.parse(poll.options);
    const counts = new Map(q.tally.all(poll.id).map((r) => [r.option, r.c]));
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    let txt = `📊 *${final ? 'HASIL POLLING' : 'POLLING'}*\n${poll.question}\n\n`;
    opts.forEach((o, i) => {
        const c = counts.get(i + 1) || 0;
        const pct = total ? Math.round((c / total) * 100) : 0;
        txt += `*${i + 1}.* ${o}\n    ${'█'.repeat(Math.round(pct / 10))}${'░'.repeat(10 - Math.round(pct / 10))} ${c} suara (${pct}%)\n`;
    });
    txt += `\n👥 Total suara: *${total}*`;
    if (!final) txt += '\n\nBerikan suara: *.vote [nomor]* (boleh diganti)\nTutup polling: *.polling tutup*';
    return txt;
}

async function cmdPolling(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = senderOf(msg);
    const me = normalizeJid(sender);
    const say = (text, mentions) => sock.sendMessage(from, { text, mentions: mentions || [sender] });
    const sub = (args[0] || '').toLowerCase();
    const active = q.activePoll.get(from);

    if (!sub || sub === 'lihat' || sub === 'status') {
        return active ? say(pollText(active, false)) : say('📊 Tidak ada polling aktif.\nBuat: *.polling buat Pertanyaan | opsi 1 | opsi 2*');
    }

    if (sub === 'tutup' || sub === 'selesai') {
        if (!active) return say('📊 Tidak ada polling aktif.');
        if (active.creator !== me && !(await guard.isAdminOrOwner(sock, from, sender, botConfig))) return say('⛔ Hanya pembuat polling atau admin yang boleh menutupnya.');
        q.closePoll.run(active.id);
        return say(pollText(active, true));
    }

    if (sub === 'buat' || sub === 'baru' || sub === 'create') {
        if (active) return say('❌ Masih ada polling aktif. Tutup dulu dengan *.polling tutup*.');
        const parts = args.slice(1).join(' ').split('|').map((s) => s.trim()).filter(Boolean);
        if (parts.length < 3 || parts.length - 1 > MAX_OPTIONS) return say(`❌ Format: *.polling buat Pertanyaan | opsi 1 | opsi 2*\nButuh 2–${MAX_OPTIONS} opsi, dipisah tanda |`);
        const [question, ...options] = parts;
        if (question.length > 200 || options.some((o) => o.length > 60)) return say('❌ Pertanyaan maks 200 karakter dan tiap opsi maks 60 karakter.');
        if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return say('❌ Opsi tidak boleh sama.');
        q.addPoll.run(from, question, JSON.stringify(options), me, Date.now());
        return say(pollText(q.activePoll.get(from), false));
    }
    return say('❌ Perintah tidak dikenal. Pakai: *.polling*, *.polling buat Pertanyaan | opsi 1 | opsi 2*, *.polling tutup*.');
}

async function cmdVote(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = senderOf(msg);
    const say = (text) => sock.sendMessage(from, { text, mentions: [sender] });
    const poll = q.activePoll.get(from);
    if (!poll) return say('📊 Tidak ada polling aktif.');
    const n = Number(args[0]);
    const opts = JSON.parse(poll.options);
    if (!/^\d+$/.test(String(args[0] ?? '')) || n < 1 || n > opts.length) return say(`❌ Pilih nomor 1–${opts.length}. Contoh: *.vote 1*`);
    q.vote.run(poll.id, normalizeJid(sender), n);
    await say(`🗳️ @${jidToNumber(sender)} memilih *${n}. ${opts[n - 1]}*`);
}

// ---------- Absen ----------
function absenText(a, final, marks) {
    let txt = `📋 *${final ? 'ABSEN SELESAI' : 'ABSEN'}: ${a.title}*\n\n`;
    if (!marks.length) txt += '_Belum ada yang hadir._\n';
    marks.forEach((m, i) => { txt += `${i + 1}. @${jidToNumber(m.user_jid)}\n`; });
    txt += `\n👥 Hadir: *${marks.length}*`;
    if (!final) txt += '\n\nKetik *.hadir* untuk absen. Admin: *.absen selesai*';
    return txt;
}

async function cmdAbsen(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = senderOf(msg);
    const sub = (args[0] || '').toLowerCase();
    const active = q.activeAbsen.get(from);
    const show = (a, final) => {
        const marks = q.marks.all(a.id);
        return sock.sendMessage(from, { text: absenText(a, final, marks), mentions: marks.map((m) => m.user_jid) });
    };

    if (!sub || sub === 'lihat') {
        return active ? show(active, false) : sock.sendMessage(from, { text: '📋 Tidak ada absen yang berjalan.\nAdmin bisa memulai dengan *.absen mulai [judul]*.' });
    }
    if (sub === 'mulai') {
        if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
        if (active) return sock.sendMessage(from, { text: '❌ Masih ada absen berjalan. Akhiri dulu dengan *.absen selesai*.' });
        const title = args.slice(1).join(' ').trim().slice(0, 80) || 'Absen';
        q.addAbsen.run(from, title, normalizeJid(sender), Date.now());
        return sock.sendMessage(from, { text: `📋 *ABSEN DIMULAI: ${title}*\nKetik *.hadir* untuk mencatat kehadiranmu.` });
    }
    if (sub === 'selesai' || sub === 'tutup') {
        if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
        if (!active) return sock.sendMessage(from, { text: '📋 Tidak ada absen yang berjalan.' });
        q.closeAbsen.run(active.id);
        return show(active, true);
    }
    return sock.sendMessage(from, { text: '❌ Perintah tidak dikenal. Pakai: *.absen*, *.absen mulai [judul]*, *.absen selesai*.' });
}

async function cmdHadir(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = senderOf(msg);
    const a = q.activeAbsen.get(from);
    if (!a) return sock.sendMessage(from, { text: '📋 Tidak ada absen yang berjalan.' });
    const fresh = q.mark.run(a.id, normalizeJid(sender), Date.now()).changes === 1;
    const n = q.marks.all(a.id).length;
    await sock.sendMessage(from, { text: fresh ? `✅ @${jidToNumber(sender)} hadir (peserta ke-${n}).` : `ℹ️ @${jidToNumber(sender)} sudah tercatat hadir.`, mentions: [sender] });
}

module.exports = { cmdPolling, cmdVote, cmdAbsen, cmdHadir };
