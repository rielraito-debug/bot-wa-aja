// Quest harian: 3 misi acak per orang per hari (zona WITA), hadiah koin + bonus kalau semuanya selesai.
// Hanya bergantung pada db & helpers supaya modul lain (economy, minigame, taruhan, ...) bebas require tanpa melingkar.
const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');
const logger = require('./logger');

db.exec(`
CREATE TABLE IF NOT EXISTS quest_progress (
    user_jid TEXT NOT NULL,
    day TEXT NOT NULL,
    quest_id TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    done INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_jid, day, quest_id)
);
CREATE TABLE IF NOT EXISTS quest_bonus (
    user_jid TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (user_jid, day)
);`);

const q = {
    get: db.prepare('SELECT * FROM quest_progress WHERE user_jid=? AND day=?'),
    seed: db.prepare('INSERT OR IGNORE INTO quest_progress (user_jid, day, quest_id) VALUES (?, ?, ?)'),
    bump: db.prepare('UPDATE quest_progress SET progress = MIN(progress + ?, ?) WHERE user_jid=? AND day=? AND quest_id=? AND done=0'),
    one: db.prepare('SELECT progress, done FROM quest_progress WHERE user_jid=? AND day=? AND quest_id=?'),
    finish: db.prepare('UPDATE quest_progress SET done=1 WHERE user_jid=? AND day=? AND quest_id=? AND done=0'),
    bonus: db.prepare('INSERT OR IGNORE INTO quest_bonus (user_jid, day) VALUES (?, ?)'),
};

// type = jenis kejadian yang dihitung oleh track()
const POOL = [
    { id: 'mancing', type: 'mancing', target: 2, reward: 1300, text: 'Mancing 2x (.mancing)' },
    { id: 'nanem', type: 'nanem', target: 2, reward: 1300, text: 'Menanam 2x (.nanem)' },
    { id: 'tambang', type: 'tambang', target: 2, reward: 1300, text: 'Menambang 2x (.tambang)' },
    { id: 'work', type: 'work', target: 1, reward: 1300, text: 'Kerja 1x (.work)' },
    { id: 'daily', type: 'daily', target: 1, reward: 1300, text: 'Ambil hadiah harian (.daily)' },
    { id: 'chat', type: 'chat', target: 15, reward: 1300, text: 'Aktif ngobrol di grup (15 poin chat)' },
    { id: 'dungeon', type: 'dungeon', target: 2, reward: 1300, text: 'Berburu di dungeon 2x (.dungeon)' },
    { id: 'train', type: 'train', target: 1, reward: 1300, text: 'Adopsi atau latih peliharaan 1x (.adopt / .train)' },
    { id: 'judi', type: 'judiplay', target: 5, reward: 1300, text: 'Main 5 game taruhan' },
    { id: 'menang', type: 'judiwin', target: 3, reward: 1300, text: 'Menang 3 game taruhan' },
];
const BY_ID = new Map(POOL.map((p) => [p.id, p]));
const PER_DAY = 3;
const ALL_BONUS = 1100;
const TZ_OFFSET_MS = 8 * 3600_000; // WITA

const dayKey = (now = Date.now()) => new Date(now + TZ_OFFSET_MS).toISOString().slice(0, 10);
const msUntilReset = (now = Date.now()) => 86400_000 - ((now + TZ_OFFSET_MS) % 86400_000);

// Acak deterministik supaya tiap orang dapat 3 misi yang sama sepanjang hari
function seeded(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return () => {
        h += 0x6d2b79f5; let t = h;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
function questsFor(jid, day) {
    const rnd = seeded(`${jid}|${day}`);
    const pool = [...POOL];
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    return pool.slice(0, PER_DAY);
}

function ensureToday(jid, day) {
    for (const quest of questsFor(jid, day)) q.seed.run(jid, day, quest.id);
}

function pay(jid, amount) {
    stmts.createEconomy.run(jid);
    stmts.addBalance.run(amount, amount, jid);
}

// Catat kejadian. Mengembalikan teks notifikasi untuk quest yang baru selesai (atau '').
// Tidak pernah melempar error supaya perintah utama tidak ikut gagal.
function record(userJid, type, n = 1) {
    try {
        const jid = normalizeJid(userJid);
        if (!jid) return '';
        const day = dayKey();
        ensureToday(jid, day);
        const lines = [];
        for (const quest of questsFor(jid, day)) {
            if (quest.type !== type) continue;
            q.bump.run(n, quest.target, jid, day, quest.id);
            const row = q.one.get(jid, day, quest.id);
            if (row && row.progress >= quest.target && q.finish.run(jid, day, quest.id).changes === 1) {
                pay(jid, quest.reward);
                lines.push(`✅ Quest selesai: *${quest.text}* → +${formatNumber(quest.reward)} koin`);
            }
        }
        if (lines.length) {
            const rows = q.get.all(jid, day);
            if (rows.length >= PER_DAY && rows.every((r) => r.done) && q.bonus.run(jid, day).changes === 1) {
                pay(jid, ALL_BONUS);
                lines.push(`🏆 Semua quest hari ini selesai! Bonus +${formatNumber(ALL_BONUS)} koin`);
            }
        }
        return lines.join('\n');
    } catch (e) {
        logger.error({ err: e.message }, 'quest record');
        return '';
    }
}

// Dipanggil dari perintah lain setelah balasan utama terkirim
async function track(sock, msg, type, n = 1) {
    const sender = msg.key.participant || msg.key.remoteJid;
    const note = record(sender, type, n);
    if (!note) return;
    try { await sock.sendMessage(msg.key.remoteJid, { text: note, mentions: [sender] }); } catch {}
}

async function cmdQuest(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const day = dayKey();
    ensureToday(jid, day);
    const rows = new Map(q.get.all(jid, day).map((r) => [r.quest_id, r]));
    let txt = `📜 *QUEST HARIAN* @${jidToNumber(jid)}\n\n`;
    let done = 0;
    for (const quest of questsFor(jid, day)) {
        const r = rows.get(quest.id) || { progress: 0, done: 0 };
        if (r.done) done++;
        txt += `${r.done ? '✅' : '⬜'} ${quest.text}\n    ${Math.min(r.progress, quest.target)}/${quest.target} • hadiah *${formatNumber(quest.reward)}* koin\n`;
    }
    txt += `\n🏆 Selesaikan ketiganya: bonus *${formatNumber(ALL_BONUS)}* koin (${done}/${PER_DAY})\n⏳ Quest baru dalam *${formatDuration(msUntilReset())}*\n_Hadiah otomatis masuk saat quest selesai._`;
    await sock.sendMessage(from, { text: txt, mentions: [sender] });
}

module.exports = { record, track, cmdQuest, questsFor, dayKey, POOL, BY_ID, ALL_BONUS };
