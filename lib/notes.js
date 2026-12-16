// .note (catatan grup) dan .todo (daftar tugas grup)
const { db } = require('./db');
const auth = require('./auth');
const { normalizeJid, jidToNumber } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS notes (
    group_jid TEXT NOT NULL,
    kind TEXT NOT NULL,
    n INTEGER NOT NULL,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    author TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_jid, kind, n)
);`);

const q = {
    list: db.prepare('SELECT * FROM notes WHERE group_jid=? AND kind=? ORDER BY n'),
    count: db.prepare('SELECT COUNT(*) AS c FROM notes WHERE group_jid=? AND kind=?'),
    get: db.prepare('SELECT * FROM notes WHERE group_jid=? AND kind=? AND n=?'),
    nextN: db.prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM notes WHERE group_jid=? AND kind=?'),
    add: db.prepare('INSERT INTO notes (group_jid, kind, n, text, author, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    del: db.prepare('DELETE FROM notes WHERE group_jid=? AND kind=? AND n=?'),
    done: db.prepare('UPDATE notes SET done=? WHERE group_jid=? AND kind=? AND n=?'),
    clearDone: db.prepare('DELETE FROM notes WHERE group_jid=? AND kind=? AND done=1'),
};
const MAX_ITEMS = 50;
const MAX_TEXT = 300;

const addTx = db.transaction((group, kind, text, author) => {
    if (q.count.get(group, kind).c >= MAX_ITEMS) return null;
    const { n } = q.nextN.get(group, kind);
    q.add.run(group, kind, n, text, author, Date.now());
    return n;
});

const LABEL = { note: { name: 'CATATAN', icon: '📝' }, todo: { name: 'TO-DO', icon: '✅' } };

function render(group, kind) {
    const rows = q.list.all(group, kind);
    const l = LABEL[kind];
    if (!rows.length) return { text: `${l.icon} Belum ada ${kind === 'note' ? 'catatan' : 'tugas'} di grup ini.\nTambah dengan *.${kind} add [teks]*.`, mentions: [] };
    let txt = `${l.icon} *${l.name} GRUP* (${rows.length})\n\n`;
    for (const r of rows) txt += `${kind === 'todo' ? (r.done ? '✅' : '⬜') + ' ' : ''}*${r.n}.* ${r.done ? `~${r.text}~` : r.text} — @${jidToNumber(r.author)}\n`;
    txt += kind === 'todo' ? '\n*.todo add [teks]* • *.todo done [no]* • *.todo del [no]* • *.todo bersih*' : '\n*.note add [teks]* • *.note del [no]*';
    return { text: txt, mentions: [...new Set(rows.map((r) => r.author))] };
}

function handler(kind) {
    return async (sock, msg, args, ctx, botConfig) => {
        const from = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;
        const me = normalizeJid(sender);
        const say = (text, mentions) => sock.sendMessage(from, { text, mentions: mentions || [sender] });
        const sub = (args[0] || '').toLowerCase();

        if (!sub || sub === 'list' || sub === 'lihat') {
            const r = render(from, kind);
            return sock.sendMessage(from, { text: r.text, mentions: r.mentions });
        }

        if (sub === 'add' || sub === 'tambah') {
            const raw = msg.message?.conversation || msg.message?.extendedTextMessage?.text || '';
            const text = raw.replace(/^\S+\s+\S+\s*/, '').trim() || args.slice(1).join(' ').trim();
            if (!text) return say(`❌ Format: *.${kind} add [teks]*`);
            if (text.length > MAX_TEXT) return say(`❌ Teks terlalu panjang (maks ${MAX_TEXT} karakter).`);
            const n = addTx(from, kind, text, me);
            if (!n) return say(`❌ Daftar penuh (maks ${MAX_ITEMS}). Hapus yang lama dulu.`);
            return say(`${LABEL[kind].icon} Ditambahkan sebagai nomor *${n}*.`);
        }

        if (sub === 'bersih' && kind === 'todo') {
            if (!(await guardAdmin(sock, from, sender, botConfig))) return say('⛔ Hanya admin yang bisa membersihkan tugas selesai.');
            const n = q.clearDone.run(from, kind).changes;
            return say(`🧹 ${n} tugas selesai dihapus.`);
        }

        if (['done', 'selesai', 'undone', 'del', 'hapus'].includes(sub)) {
            if (kind !== 'todo' && ['done', 'selesai', 'undone'].includes(sub)) return say('❌ Hanya *.todo* yang punya status selesai.');
            const n = Number(args[1]);
            if (!Number.isInteger(n) || n < 1) return say(`❌ Format: *.${kind} ${sub} [nomor]*`);
            const row = q.get.get(from, kind, n);
            if (!row) return say(`❌ Nomor ${n} tidak ada. Lihat daftar dengan *.${kind}*.`);
            if (sub === 'done' || sub === 'selesai' || sub === 'undone') {
                const done = sub === 'undone' ? 0 : 1;
                q.done.run(done, from, kind, n);
                return say(done ? `✅ Tugas *${n}* ditandai selesai.` : `⬜ Tugas *${n}* dibuka lagi.`);
            }
            if (row.author !== me && !(await guardAdmin(sock, from, sender, botConfig))) return say('⛔ Hanya pembuatnya atau admin yang boleh menghapus.');
            q.del.run(from, kind, n);
            return say(`🗑️ Nomor *${n}* dihapus.`);
        }

        return say(`❌ Perintah tidak dikenal. Pakai: *.${kind}*, *.${kind} add [teks]*, *.${kind} del [no]*${kind === 'todo' ? ', *.todo done [no]*' : ''}.`);
    };
}

async function guardAdmin(sock, groupJid, userJid, botConfig) {
    if (auth.isOwner(normalizeJid(userJid), botConfig)) return true;
    return auth.isGroupAdmin(sock, groupJid, userJid);
}

module.exports = { cmdNote: handler('note'), cmdTodo: handler('todo') };
