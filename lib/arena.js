// Perang pet (.pvp), turnamen harian, dan papan peringkat mingguan
const { db, stmts } = require('./db');
const economy = require('./economy');
const pet = require('./pet');
require('./rugi');  // tabel judi_daily
require('./level'); // tabel levels dan xp_weekly
const { dayKey, weekKey, daysOfWeek } = require('./periode');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS pvp_daily (
    day TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    wins INTEGER NOT NULL DEFAULT 0,
    fights INTEGER NOT NULL DEFAULT 0,
    rewarded INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, user_jid)
)`);
const q = {
    pvp: db.prepare(`INSERT INTO pvp_daily (day, user_jid, wins, fights, rewarded) VALUES (@day, @jid, @win, 1, @rew)
        ON CONFLICT(day, user_jid) DO UPDATE SET wins = wins + @win, fights = fights + 1, rewarded = rewarded + @rew`),
    pvpGet: db.prepare('SELECT * FROM pvp_daily WHERE day=? AND user_jid=?'),
    pvpTop: db.prepare('SELECT user_jid, wins, fights FROM pvp_daily WHERE day=? AND wins>0 ORDER BY wins DESC, fights ASC, user_jid ASC LIMIT ?'),
    profitTop: db.prepare(`SELECT user_jid, SUM(net) AS net FROM judi_daily WHERE day BETWEEN ? AND ? GROUP BY user_jid HAVING net > 0 ORDER BY net DESC, user_jid ASC LIMIT ?`),
    xpTop: db.prepare('SELECT user_jid, xp FROM xp_weekly WHERE week=? ORDER BY xp DESC, user_jid ASC LIMIT ?'),
    level: db.prepare('SELECT xp FROM levels WHERE user_jid=?'),
};

const COOLDOWN_MS = 10 * 60 * 1000;
const WIN_REWARD = 150;
const MAX_REWARDED_PER_DAY = 5;     // batasi hadiah koin per hari supaya tidak bisa diternak
const lastFight = new Map();

const PRIZE = { pvpDaily: 1000, profitWeek: 3000, levelWeek: 2000 };

// Kekuatan pet: level paling berpengaruh, lalu kenyang (makanan) dan senang
const power = (p) => p.level * 10 + p.satiety * 0.4 + p.happiness * 0.2 + (p.species === 'naga' ? 10 : 0);
const winChance = (a, b) => { const pa = power(a) ** 2, pb = power(b) ** 2; return pa / (pa + pb); };

const send = (sock, msg, text, mentions) => sock.sendMessage(msg.key.remoteJid, { text, mentions });

function targetOf(msg) {
    const info = Object.values(msg.message || {}).find((v) => v?.contextInfo)?.contextInfo;
    return info?.mentionedJid?.[0] || info?.participant || null;
}

async function cmdPvp(sock, msg, args, ctx, botConfig, rng = Math.random) {
    const me = normalizeJid(msg.key.participant || msg.key.remoteJid);
    const target = normalizeJid(targetOf(msg));
    if (!target) return send(sock, msg, '❌ Format: *.pvp @user* (atau reply pesannya). Pet kalian akan bertarung!');
    if (target === me) return send(sock, msg, '❌ Tidak bisa melawan peliharaan sendiri.');

    const a = pet.fighter(me), b = pet.fighter(target);
    if (!a) return send(sock, msg, '❌ Kamu belum punya peliharaan. Lihat *.pet*.');
    if (!b) return send(sock, msg, `❌ @${jidToNumber(target)} belum punya peliharaan.`, [target]);
    if (a.satiety < 20) return send(sock, msg, `🍖 *${a.name}* terlalu lapar untuk bertarung. Beri makan dulu dengan *.feed*.`);
    if (b.satiety < 20) return send(sock, msg, `🍖 Peliharaan @${jidToNumber(target)} terlalu lapar untuk bertarung.`, [target]);
    const wait = COOLDOWN_MS - (Date.now() - (lastFight.get(me) || 0));
    if (wait > 0) return send(sock, msg, `⏳ *${a.name}* masih pulih. Tunggu *${formatDuration(wait)}* lagi.`);
    lastFight.set(me, Date.now());

    const chance = winChance(a, b);
    const meWins = rng() < chance;
    const [winner, loser] = meWins ? [me, target] : [target, me];
    const [wp, lp] = meWins ? [a, b] : [b, a];

    // hadiah koin hanya untuk pemenang yang menantang/ditantang selama masih di bawah batas harian
    const day = dayKey();
    const used = q.pvpGet.get(day, winner)?.rewarded || 0;
    const reward = used < MAX_REWARDED_PER_DAY ? WIN_REWARD : 0;
    if (reward) economy.addBalance(winner, reward);
    q.pvp.run({ day, jid: winner, win: 1, rew: reward ? 1 : 0 });
    q.pvp.run({ day, jid: loser, win: 0, rew: 0 });
    pet.afterFight(winner, { xp: 30, satiety: -15, happiness: 5 });
    pet.afterFight(loser, { xp: 10, satiety: -15, happiness: -5 });

    await send(sock, msg,
        `⚔️ *PERANG PET*\n\n`
        + `${a.emoji} *${a.name}* Lv.${a.level} (@${jidToNumber(me)}) — 🍖${Math.round(a.satiety)}% 💖${Math.round(a.happiness)}%\n`
        + `      🆚\n`
        + `${b.emoji} *${b.name}* Lv.${b.level} (@${jidToNumber(target)}) — 🍖${Math.round(b.satiety)}% 💖${Math.round(b.happiness)}%\n\n`
        + `📊 Peluang menang: ${Math.round(chance * 100)}% vs ${Math.round((1 - chance) * 100)}%\n\n`
        + `🏆 Pemenang: ${wp.emoji} *${wp.name}* (@${jidToNumber(winner)})\n`
        + `${reward ? `💰 +${reward} koin & +30 XP` : '+30 XP (hadiah koin harian sudah habis)'}\n`
        + `😢 ${lp.name}: +10 XP\n\n_Level tinggi dan perut kenyang menentukan. Latih dengan *.train*, beri makan dengan *.feed*._`,
        [me, target]);
}

// ---------- Papan peringkat ----------
const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
const tag = (r) => `@${jidToNumber(r.user_jid)}`;

function todayBoard() {
    const day = dayKey();
    return { day, rows: q.pvpTop.all(day, 5) };
}
function weekBoards(week = weekKey()) {
    const days = daysOfWeek(week);
    const profit = q.profitTop.all(days[0], days[6], 5);
    const xp = q.xpTop.all(week, 5).map((r) => ({ ...r, level: Math.floor(Math.sqrt((q.level.get(r.user_jid)?.xp || 0) / 100)) }));
    return { week, profit, xp };
}

async function cmdTurnamen(sock, msg) {
    const { rows } = todayBoard();
    let txt = `🏟️ *TURNAMEN PET HARIAN*\n_(kemenangan .pvp hari ini)_\n\n`;
    txt += rows.length ? rows.map((r, i) => `${medal(i)} ${tag(r)} — *${r.wins}* menang dari ${r.fights} laga`).join('\n') : 'Belum ada pertarungan hari ini. Mulai dengan *.pvp @user*!';
    txt += `\n\n🎁 Juara hari ini dapat *${formatNumber(PRIZE.pvpDaily)}* koin otomatis saat pergantian hari.`;
    await send(sock, msg, txt, rows.map((r) => r.user_jid));
}

async function cmdMingguan(sock, msg) {
    const { profit, xp } = weekBoards();
    let txt = `📅 *PAPAN PERINGKAT MINGGUAN*\n\n💰 *Untung judi terbesar*\n`;
    txt += profit.length ? profit.map((r, i) => `${medal(i)} ${tag(r)} — +${formatNumber(r.net)} koin`).join('\n') : 'Belum ada yang untung.';
    txt += `\n\n⭐ *Level tertinggi (XP minggu ini)*\n`;
    txt += xp.length ? xp.map((r, i) => `${medal(i)} ${tag(r)} — Lv.${r.level}, +${formatNumber(r.xp)} XP`).join('\n') : 'Belum ada aktivitas.';
    txt += `\n\n🎁 Juara tiap papan dapat hadiah otomatis tiap Senin: untung terbesar *${formatNumber(PRIZE.profitWeek)}*, level tertinggi *${formatNumber(PRIZE.levelWeek)}* koin.`;
    await send(sock, msg, txt, [...profit, ...xp].map((r) => r.user_jid));
}

module.exports = { cmdPvp, cmdTurnamen, cmdMingguan, todayBoard, weekBoards, power, winChance, PRIZE, COOLDOWN_MS, WIN_REWARD, MAX_REWARDED_PER_DAY, _lastFight: lastFight };
