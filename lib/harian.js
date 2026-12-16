// Rekap harian otomatis + hadiah turnamen/mingguan. Dijalankan bot sendiri saat pergantian hari.
const { db } = require('./db');
const kv = require('./kv');
const economy = require('./economy');
const groupLock = require('./groupLock');
const arena = require('./arena');
const logger = require('./logger');
const { dayKey, weekOfDay, daysOfWeek } = require('./periode');
const { jidToNumber, formatNumber, normalizeJid } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS activity_daily (
    day TEXT NOT NULL,
    group_jid TEXT NOT NULL,
    user_jid TEXT NOT NULL,
    msgs INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (day, group_jid, user_jid)
)`);
const q = {
    add: db.prepare(`INSERT INTO activity_daily (day, group_jid, user_jid, msgs) VALUES (?, ?, ?, 1)
        ON CONFLICT(day, group_jid, user_jid) DO UPDATE SET msgs = msgs + 1`),
    top: db.prepare('SELECT user_jid, msgs FROM activity_daily WHERE day=? AND group_jid=? ORDER BY msgs DESC, user_jid ASC LIMIT ?'),
    total: db.prepare('SELECT COALESCE(SUM(msgs),0) AS n FROM activity_daily WHERE day=? AND group_jid=?'),
    profit: db.prepare('SELECT user_jid, net FROM judi_daily WHERE day=? AND net>0 ORDER BY net DESC, user_jid ASC LIMIT ?'),
    pvp: db.prepare('SELECT user_jid, wins FROM pvp_daily WHERE day=? AND wins>0 ORDER BY wins DESC, fights ASC, user_jid ASC LIMIT 1'),
    profitWeek: db.prepare('SELECT user_jid, SUM(net) AS net FROM judi_daily WHERE day BETWEEN ? AND ? GROUP BY user_jid HAVING net > 0 ORDER BY net DESC, user_jid ASC LIMIT 1'),
    xpWeek: db.prepare('SELECT user_jid, xp FROM xp_weekly WHERE week=? ORDER BY xp DESC, user_jid ASC LIMIT 1'),
};

const recordActivity = (groupJid, userJid) => {
    const jid = normalizeJid(userJid);
    if (jid && groupJid?.endsWith('@g.us')) q.add.run(dayKey(), groupJid, jid);
};

// Bagikan hadiah untuk hari `day` yang sudah selesai. Tiap hadiah hanya sekali (ditandai di kv).
function giveAwards(day, nextDay) {
    const lines = [];
    const pvp = q.pvp.get(day);
    if (pvp && kv.once(`award:pvp:${day}`)) {
        economy.addBalance(pvp.user_jid, arena.PRIZE.pvpDaily);
        lines.push({ text: `🏟️ Juara turnamen pet: @${jidToNumber(pvp.user_jid)} (${pvp.wins} menang) +${formatNumber(arena.PRIZE.pvpDaily)} koin`, jid: pvp.user_jid });
    }
    const week = weekOfDay(day);
    if (week !== weekOfDay(nextDay)) { // minggu baru dimulai
        const days = daysOfWeek(week);
        const p = q.profitWeek.get(days[0], days[6]);
        if (p && kv.once(`award:profit:${week}`)) {
            economy.addBalance(p.user_jid, arena.PRIZE.profitWeek);
            lines.push({ text: `💰 Juara mingguan untung terbesar: @${jidToNumber(p.user_jid)} (+${formatNumber(p.net)}) hadiah ${formatNumber(arena.PRIZE.profitWeek)} koin`, jid: p.user_jid });
        }
        const x = q.xpWeek.get(week);
        if (x && kv.once(`award:level:${week}`)) {
            economy.addBalance(x.user_jid, arena.PRIZE.levelWeek);
            lines.push({ text: `⭐ Juara mingguan level: @${jidToNumber(x.user_jid)} (+${formatNumber(x.xp)} XP) hadiah ${formatNumber(arena.PRIZE.levelWeek)} koin`, jid: x.user_jid });
        }
    }
    return lines;
}

// Teks rekap sebuah grup untuk satu hari; null jika grup sepi
function buildRecap(day, groupJid, awardLines = [], title = 'REKAP HARIAN') {
    const total = q.total.get(day, groupJid).n;
    if (!total) return null;
    const active = q.top.all(day, groupJid, 3);
    const profit = q.profit.all(day, 3);
    const medal = ['🥇', '🥈', '🥉'];
    let txt = `📊 *${title}* — ${day}\n\n💬 Total pesan grup: *${formatNumber(total)}*\n\n🔥 *Paling aktif*\n`;
    txt += active.map((r, i) => `${medal[i]} @${jidToNumber(r.user_jid)} — ${formatNumber(r.msgs)} pesan`).join('\n');
    txt += `\n\n💰 *Paling untung (judi)*\n`;
    txt += profit.length ? profit.map((r, i) => `${medal[i]} @${jidToNumber(r.user_jid)} — +${formatNumber(r.net)} koin`).join('\n') : 'Belum ada yang untung.';
    if (awardLines.length) txt += `\n\n🎁 *Hadiah*\n${awardLines.map((l) => l.text).join('\n')}`;
    const mentions = [...active, ...profit, ...awardLines.map((l) => ({ user_jid: l.jid }))].map((r) => r.user_jid);
    return { text: txt, mentions: [...new Set(mentions)] };
}

let timer = null, currentSock = null, currentConfig = () => ({});

// Panggil tiap menit. Mengembalikan jumlah grup yang menerima rekap (untuk tes).
async function tick(sock, now = Date.now(), config = {}) {
    const today = dayKey(now);
    const last = kv.get('harian_last');
    if (!last) { kv.set('harian_last', today); return 0; }
    if (last >= today) return 0;
    kv.set('harian_last', today); // tandai dulu supaya tidak terkirim ganda
    const awards = giveAwards(last, today);
    if (config.features?.dailystats === false) return 0;
    let sent = 0;
    for (const g of groupLock.listWhitelist()) {
        const recap = buildRecap(last, g.group_jid, awards);
        if (!recap) continue;
        try { await sock.sendMessage(g.group_jid, recap); sent++; } catch (e) { logger.warn({ err: e.message, group: g.group_jid }, 'Gagal kirim rekap harian'); }
    }
    return sent;
}

function start(sock, getConfig) {
    currentSock = sock;
    currentConfig = getConfig || (() => ({}));
    if (timer) return;
    timer = setInterval(() => { tick(currentSock, Date.now(), currentConfig()).catch((e) => logger.error({ err: e.message }, 'Rekap harian error')); }, 60_000);
    timer.unref();
}

async function cmdRekap(sock, msg) {
    const from = msg.key.remoteJid;
    const recap = buildRecap(dayKey(), from, [], 'REKAP HARI INI');
    await sock.sendMessage(from, recap || { text: '📭 Belum ada aktivitas hari ini.' });
}

module.exports = { recordActivity, giveAwards, buildRecap, tick, start, cmdRekap };
