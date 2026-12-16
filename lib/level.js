// Level & XP dari chat aktif di grup (terpisah dari koin)
const { db } = require('./db');
const { normalizeJid, jidToNumber, formatNumber, randomBetween } = require('./helpers');
const stats = require('./stats');
const { weekKey } = require('./periode');

db.exec(`CREATE TABLE IF NOT EXISTS levels (
    user_jid TEXT PRIMARY KEY,
    xp INTEGER NOT NULL DEFAULT 0,
    messages INTEGER NOT NULL DEFAULT 0,
    last_gain INTEGER NOT NULL DEFAULT 0
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_levels_xp ON levels(xp DESC)');
// XP yang didapat per minggu (papan mingguan)
db.exec(`CREATE TABLE IF NOT EXISTS xp_weekly (
    week TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (week, user_jid)
)`);
const addWeekly = db.prepare(`INSERT INTO xp_weekly (week, user_jid, xp) VALUES (?, ?, ?)
    ON CONFLICT(week, user_jid) DO UPDATE SET xp = xp + excluded.xp`);

const q = {
    get: db.prepare('SELECT * FROM levels WHERE user_jid=?'),
    add: db.prepare(`INSERT INTO levels (user_jid, xp, messages, last_gain) VALUES (?, ?, 1, ?)
        ON CONFLICT(user_jid) DO UPDATE SET xp = xp + excluded.xp, messages = messages + 1, last_gain = excluded.last_gain`),
    rank: db.prepare('SELECT COUNT(*) + 1 AS pos FROM levels WHERE xp > ?'),
    top: db.prepare('SELECT user_jid, xp FROM levels ORDER BY xp DESC LIMIT 10'),
};

const GAIN_COOLDOWN_MS = 45_000;
const levelFromXp = (xp) => Math.floor(Math.sqrt(xp / 100));
const xpForLevel = (lv) => lv * lv * 100;
const RANKS = [[0, '🌱 Pemula'], [5, '🥉 Perunggu'], [10, '🥈 Perak'], [20, '🥇 Emas'], [35, '💎 Platinum'], [50, '👑 Legenda']];
const rankName = (lv) => RANKS.filter(([min]) => lv >= min).pop()[1];

// Dipanggil untuk setiap chat biasa (bukan perintah) di grup
async function onMessage(sock, msg, text) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us') || msg.isAlbumItem || !text || text.trim().length < 3) return;
    const sender = msg.key.participant;
    const jid = normalizeJid(sender);
    if (!jid) return;
    const now = Date.now();
    const row = q.get.get(jid);
    if (row && now - row.last_gain < GAIN_COOLDOWN_MS) return;

    const before = levelFromXp(row?.xp || 0);
    const gain = randomBetween(10, 20);
    q.add.run(jid, gain, now);
    addWeekly.run(weekKey(now), jid, gain);
    const after = levelFromXp((row?.xp || 0) + gain);
    if (after > before) {
        await sock.sendMessage(from, {
            text: `🎉 Selamat @${jidToNumber(jid)}! Kamu naik ke *Level ${after}* (${rankName(after)})`,
            mentions: [jid],
        }).catch(() => {});
    }
}

function bar(p, size = 12) {
    const full = Math.max(0, Math.min(size, Math.round(p * size)));
    return '█'.repeat(full) + '░'.repeat(size - full);
}

async function cmdRank(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const target = info?.mentionedJid?.[0] || info?.participant || sender;
    const jid = normalizeJid(target);
    const row = q.get.get(jid) || { xp: 0, messages: 0 };

    const lv = levelFromXp(row.xp);
    const base = xpForLevel(lv), next = xpForLevel(lv + 1);
    const progress = (row.xp - base) / (next - base);
    const pos = q.rank.get(row.xp).pos;

    const txt = `╭━━━「 🏅 *RANK CARD* 」━━━╮\n\n`
        + `👤 @${jidToNumber(jid)}\n`
        + `🎖️ Pangkat: *${rankName(lv)}*\n`
        + `⭐ Level: *${lv}*\n`
        + `✨ XP: *${formatNumber(row.xp)}* / ${formatNumber(next)}\n`
        + `${bar(progress)} ${Math.floor(progress * 100)}%\n`
        + `🏆 Peringkat: *#${pos}*\n`
        + `💬 Pesan terhitung: *${formatNumber(row.messages)}*\n\n`
        + `╰━━━━━━━━━━━━━━━━━━━━╯`;

    const pp = await stats.profilePicture(sock, [target, normalizeJid(target)]);
    const image = pp ? { url: pp } : await stats.botPicture(sock, botConfig);
    if (image) {
        try { return await sock.sendMessage(from, { image, caption: txt, mentions: [jid] }); } catch {}
    }
    await sock.sendMessage(from, { text: txt, mentions: [jid] });
}

async function cmdTopLevel(sock, msg) {
    const from = msg.key.remoteJid;
    const rows = q.top.all();
    if (!rows.length) return sock.sendMessage(from, { text: '📋 Belum ada yang punya XP. Ayo ngobrol di grup!' });
    let txt = '🏆 *TOP 10 LEVEL*\n\n';
    rows.forEach((r, i) => {
        const medal = ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
        const lv = levelFromXp(r.xp);
        txt += `${medal} @${jidToNumber(r.user_jid)} — Level *${lv}* (${formatNumber(r.xp)} XP)\n`;
    });
    await sock.sendMessage(from, { text: txt, mentions: rows.map((r) => r.user_jid) });
}

module.exports = { onMessage, cmdRank, cmdTopLevel, levelFromXp, xpForLevel };
