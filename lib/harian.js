// Statistik & turnamen: ringkasan harian otomatis per grup (+hadiah pemenang) dan papan peringkat mingguan global.
// Hanya memakai db/helpers/logger supaya rugi.js dan level.js bebas memanggilnya.
const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');
const logger = require('./logger');

db.exec(`
CREATE TABLE IF NOT EXISTS daily_msgs (day TEXT NOT NULL, group_jid TEXT NOT NULL, user_jid TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, group_jid, user_jid));
CREATE TABLE IF NOT EXISTS profit_daily (day TEXT NOT NULL, user_jid TEXT NOT NULL, net INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, user_jid));
CREATE TABLE IF NOT EXISTS profit_weekly (week TEXT NOT NULL, user_jid TEXT NOT NULL, net INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (week, user_jid));
CREATE TABLE IF NOT EXISTS xp_weekly (week TEXT NOT NULL, user_jid TEXT NOT NULL, xp INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (week, user_jid));
CREATE TABLE IF NOT EXISTS active_groups (group_jid TEXT PRIMARY KEY, last_seen INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS job_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

const q = {
    msg: db.prepare('INSERT INTO daily_msgs (day, group_jid, user_jid, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, group_jid, user_jid) DO UPDATE SET n = n + 1'),
    seen: db.prepare('INSERT INTO active_groups (group_jid, last_seen) VALUES (?, ?) ON CONFLICT(group_jid) DO UPDATE SET last_seen=excluded.last_seen'),
    groups: db.prepare('SELECT group_jid FROM active_groups WHERE last_seen > ?'),
    pd: db.prepare('INSERT INTO profit_daily (day, user_jid, net) VALUES (?, ?, ?) ON CONFLICT(day, user_jid) DO UPDATE SET net = net + excluded.net'),
    pw: db.prepare('INSERT INTO profit_weekly (week, user_jid, net) VALUES (?, ?, ?) ON CONFLICT(week, user_jid) DO UPDATE SET net = net + excluded.net'),
    xw: db.prepare('INSERT INTO xp_weekly (week, user_jid, xp) VALUES (?, ?, ?) ON CONFLICT(week, user_jid) DO UPDATE SET xp = xp + excluded.xp'),
    topMsgs: db.prepare('SELECT user_jid, n FROM daily_msgs WHERE day=? AND group_jid=? ORDER BY n DESC LIMIT ?'),
    sumMsgs: db.prepare('SELECT COALESCE(SUM(n),0) AS n, COUNT(*) AS people FROM daily_msgs WHERE day=? AND group_jid=?'),
    topProfitIn: db.prepare(`SELECT p.user_jid, p.net FROM profit_daily p
        WHERE p.day=? AND p.net > 0 AND p.user_jid IN (SELECT user_jid FROM daily_msgs WHERE day=? AND group_jid=?)
        ORDER BY p.net DESC LIMIT ?`),
    topProfitWeek: db.prepare('SELECT user_jid, net FROM profit_weekly WHERE week=? AND net > 0 ORDER BY net DESC LIMIT ?'),
    topXpWeek: db.prepare('SELECT user_jid, xp FROM xp_weekly WHERE week=? ORDER BY xp DESC LIMIT ?'),
    getState: db.prepare('SELECT value FROM job_state WHERE key=?'),
    setState: db.prepare('INSERT INTO job_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
    prune: [
        db.prepare('DELETE FROM daily_msgs WHERE day < ?'),
        db.prepare('DELETE FROM profit_daily WHERE day < ?'),
        db.prepare('DELETE FROM profit_weekly WHERE week < ?'),
        db.prepare('DELETE FROM xp_weekly WHERE week < ?'),
    ],
};

const TZ = 8 * 3600_000; // WITA
const DAILY_PRIZE = { aktif: 1000, untung: 2000 };
const WEEKLY_PRIZE = [10_000, 5_000, 2_500];
const GROUP_ACTIVE_MS = 7 * 86400_000;

const dayKey = (t = Date.now()) => new Date(t + TZ).toISOString().slice(0, 10);
// Kunci minggu = tanggal Senin (WITA)
function weekKey(t = Date.now()) {
    const d = new Date(t + TZ);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
}

// ---- pencatatan (dipanggil modul lain) ----
const seenAt = new Map();
function onMessage(msg) {
    const group = msg.key.remoteJid;
    if (!group?.endsWith('@g.us') || !msg.key.participant) return;
    try {
        q.msg.run(dayKey(), group, normalizeJid(msg.key.participant));
        const now = Date.now();
        if (now - (seenAt.get(group) || 0) > 600_000) { seenAt.set(group, now); q.seen.run(group, now); }
    } catch (e) { logger.warn({ err: e.message }, 'harian.onMessage'); }
}
function addProfit(userJid, net) {
    const jid = normalizeJid(userJid);
    if (!jid || !Number.isFinite(net) || net === 0) return;
    try { q.pd.run(dayKey(), jid, net); q.pw.run(weekKey(), jid, net); } catch {}
}
function addXp(userJid, xp) {
    const jid = normalizeJid(userJid);
    if (jid && xp > 0) try { q.xw.run(weekKey(), jid, xp); } catch {}
}

// ---- teks ----
const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}.`;
const mention = (r) => `@${jidToNumber(r.user_jid)}`;

function dailyReport(group, day, { final }) {
    const total = q.sumMsgs.get(day, group);
    if (!total.n) return null;
    const act = q.topMsgs.all(day, group, 3);
    const win = q.topProfitIn.all(day, day, group, 3);
    let txt = `📊 *${final ? 'RINGKASAN HARI INI' : 'STATISTIK HARI INI'}* (${day})\n\n💬 ${formatNumber(total.n)} pesan dari ${total.people} orang\n\n🔥 *Paling aktif*\n`;
    txt += act.map((r, i) => `${medal(i)} ${mention(r)} — ${formatNumber(r.n)} pesan`).join('\n');
    txt += '\n\n💰 *Untung judi terbesar*\n';
    txt += win.length ? win.map((r, i) => `${medal(i)} ${mention(r)} — +${formatNumber(r.net)} koin`).join('\n') : '_belum ada yang untung_';
    if (final) txt += `\n\n🏆 Hadiah turnamen harian: paling aktif +${formatNumber(DAILY_PRIZE.aktif)}${win.length ? `, untung terbesar +${formatNumber(DAILY_PRIZE.untung)}` : ''} koin`;
    return { txt, mentions: [...act, ...win].map((r) => r.user_jid), act, win };
}

function pay(jid, amount) {
    stmts.createEconomy.run(jid);
    stmts.addBalance.run(amount, amount, jid);
}

async function cmdHarian(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });
    const rep = dailyReport(from, dayKey(), { final: false });
    if (!rep) return sock.sendMessage(from, { text: '📊 Belum ada aktivitas hari ini.' });
    await sock.sendMessage(from, { text: `${rep.txt}\n\n_Ringkasan otomatis + hadiah dikirim tiap tengah malam WITA._`, mentions: rep.mentions });
}

function weeklyBoards(week, limit = 5) {
    return { profit: q.topProfitWeek.all(week, limit), xp: q.topXpWeek.all(week, limit) };
}
function boardText(title, rows, fmt) {
    return `${title}\n${rows.length ? rows.map((r, i) => `${medal(i)} ${mention(r)} — ${fmt(r)}`).join('\n') : '_belum ada data_'}`;
}

async function cmdMingguan(sock, msg) {
    const from = msg.key.remoteJid;
    const b = weeklyBoards(weekKey());
    const txt = `🏆 *PERINGKAT MINGGUAN* (mulai Senin ${weekKey()})\n\n`
        + boardText('💰 *Untung judi terbesar*', b.profit, (r) => `+${formatNumber(r.net)} koin`) + '\n\n'
        + boardText('⭐ *XP terbanyak minggu ini*', b.xp, (r) => `${formatNumber(r.xp)} XP`)
        + `\n\n🎁 Hadiah juara 1/2/3 tiap kategori: ${WEEKLY_PRIZE.map(formatNumber).join(' / ')} koin, dibagikan otomatis Senin 00:00 WITA.`;
    await sock.sendMessage(from, { text: txt, mentions: [...b.profit, ...b.xp].map((r) => r.user_jid) });
}

// ---- pekerjaan terjadwal ----
const state = (k) => q.getState.get(k)?.value || null;

async function runDaily(sock, day) {
    const groups = q.groups.all(Date.now() - GROUP_ACTIVE_MS).map((r) => r.group_jid);
    for (const g of groups) {
        const rep = dailyReport(g, day, { final: true });
        if (!rep) continue;
        if (rep.act[0]) pay(rep.act[0].user_jid, DAILY_PRIZE.aktif);
        if (rep.win[0]) pay(rep.win[0].user_jid, DAILY_PRIZE.untung);
        try { await sock.sendMessage(g, { text: rep.txt, mentions: rep.mentions }); }
        catch (e) { logger.warn({ err: e.message, group: g }, 'Gagal kirim ringkasan harian'); }
    }
}

async function runWeekly(sock, week) {
    const b = weeklyBoards(week, 3);
    b.profit.forEach((r, i) => pay(r.user_jid, WEEKLY_PRIZE[i]));
    b.xp.forEach((r, i) => pay(r.user_jid, WEEKLY_PRIZE[i]));
    if (!b.profit.length && !b.xp.length) return;
    const txt = `🏆 *JUARA MINGGUAN* (minggu ${week})\n\n`
        + boardText('💰 *Untung judi terbesar*', b.profit.map((r, i) => ({ ...r, i })), (r) => `+${formatNumber(r.net)} → hadiah ${formatNumber(WEEKLY_PRIZE[r.i])}`) + '\n\n'
        + boardText('⭐ *XP terbanyak*', b.xp.map((r, i) => ({ ...r, i })), (r) => `${formatNumber(r.xp)} XP → hadiah ${formatNumber(WEEKLY_PRIZE[r.i])}`)
        + '\n\nSelamat! Minggu baru dimulai, ayo kejar peringkat lagi 🔥';
    const mentions = [...b.profit, ...b.xp].map((r) => r.user_jid);
    for (const { group_jid } of q.groups.all(Date.now() - 2 * GROUP_ACTIVE_MS)) {
        try { await sock.sendMessage(group_jid, { text: txt, mentions }); }
        catch (e) { logger.warn({ err: e.message, group: group_jid }, 'Gagal kirim juara mingguan'); }
    }
}

// Satu putaran pemeriksaan; dipisah supaya bisa dites dengan jam palsu
async function tick(sock, now = Date.now()) {
    const today = dayKey(now), week = weekKey(now);
    const lastDay = state('daily_done');
    if (!lastDay) q.setState.run('daily_done', today);
    else if (lastDay < today) {
        q.setState.run('daily_done', today); // tandai dulu supaya tidak terkirim dobel
        if (lastDay === dayKey(now - 86400_000)) await runDaily(sock, lastDay);
        const cutoff = dayKey(now - 14 * 86400_000);
        q.prune[0].run(cutoff); q.prune[1].run(cutoff);
    }
    const lastWeek = state('weekly_done');
    if (!lastWeek) q.setState.run('weekly_done', week);
    else if (lastWeek < week) {
        q.setState.run('weekly_done', week);
        await runWeekly(sock, lastWeek);
        const cutoff = weekKey(now - 28 * 86400_000);
        q.prune[2].run(cutoff); q.prune[3].run(cutoff);
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => {
        const sock = getSock();
        if (sock) tick(sock).catch((e) => logger.error({ err: e.message }, 'harian tick'));
    }, 5 * 60_000);
    timer.unref();
}

module.exports = { onMessage, addProfit, addXp, cmdHarian, cmdMingguan, tick, start, dayKey, weekKey, WEEKLY_PRIZE, DAILY_PRIZE };
