const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const logger = require('./logger');
const { hutangNote } = require('./rugi');
const quest = require('./quest');

const DAILY_BASE = 500;
const DAILY_STREAK_BONUS = 100;
const WORK_MIN = 100;
const WORK_MAX = 300;
const WORK_COOLDOWN_MS = 60 * 60 * 1000;
const DAILY_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// Terima "1000" atau "1.000"; selain itu (minus, desimal, huruf) ditolak
function parseAmount(text) {
    const t = String(text || '');
    if (!/^(\d+|\d{1,3}([.,]\d{3})+)$/.test(t)) return NaN;
    const n = Number(t.replace(/[.,]/g, ''));
    return Number.isSafeInteger(n) && n > 0 ? n : NaN;
}

function ensureUser(userJid) {
    const jid = normalizeJid(userJid);
    if (!jid) return null;
    stmts.createEconomy.run(jid);
    return stmts.getEconomy.get(jid);
}

function getBalance(userJid) {
    const e = ensureUser(userJid);
    return e ? e.balance : 0;
}

function addBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || amount <= 0) return;
    ensureUser(jid); // penerima baru belum punya baris; tanpa ini koinnya hilang
    stmts.addBalance.run(amount, amount, jid);
}

function subBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || amount <= 0) return false;
    const e = ensureUser(jid);
    if (!e || e.balance < amount) return false;
    stmts.subBalance.run(amount, amount, jid);
    return true;
}

// Potong saldo TANPA cek kecukupan: saldo boleh jadi minus (hutang). Khusus untuk taruhan judi.
function takeBalance(userJid, amount) {
    const jid = normalizeJid(userJid);
    if (!jid || !Number.isSafeInteger(amount) || amount <= 0) return false;
    ensureUser(jid);
    stmts.subBalance.run(amount, amount, jid);
    return true;
}

async function cmdDaily(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const e = ensureUser(jid);
    if (!e) return;

    const now = Date.now();
    if (e.last_daily && now - e.last_daily < DAILY_COOLDOWN_MS) {
        return sock.sendMessage(from, { text: `⏳ Daily sudah diambil.\nTunggu *${formatDuration(DAILY_COOLDOWN_MS - (now - e.last_daily))}* lagi.` });
    }

    let newStreak = 1;
    if (e.last_daily && now - e.last_daily < 48 * 60 * 60 * 1000) newStreak = (e.daily_streak || 0) + 1;

    const streakBonus = Math.min(newStreak, 7) * DAILY_STREAK_BONUS;
    const total = DAILY_BASE + streakBonus;

    stmts.setDaily.run(now, newStreak, total, total, jid);

    await sock.sendMessage(from, {
        text: `🎁 *DAILY REWARD*\n\n💰 Base: *${DAILY_BASE}* koin\n🔥 Streak hari ke-${newStreak}: *+${streakBonus}* koin\n━━━━━━━━━━━━━━━━━━\n✅ Total diterima: *${total}* koin\n💳 Saldo sekarang: *${e.balance + total}* koin`,
        mentions: [sender],
    });
    await quest.track(sock, msg, 'daily');
}

const WORK_JOBS = ['ojol', 'barista', 'programmer', 'kurir', 'guru', 'streamer', 'petani', 'nelayan', 'penulis', 'desainer'];

async function cmdWork(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);

    ensureUser(jid);
    const now = Date.now();
    const cd = stmts.getCooldown.get(jid, 'work');
    
    if (cd && cd.expires_at > now) {
        return sock.sendMessage(from, { text: `😴 Kamu lelah. Istirahat *${formatDuration(cd.expires_at - now)}* lagi.` });
    }

    const job = WORK_JOBS[Math.floor(Math.random() * WORK_JOBS.length)];
    const reward = Math.floor(WORK_MIN + Math.random() * (WORK_MAX - WORK_MIN));
    
    stmts.setWork.run(now, reward, reward, jid);
    stmts.setCooldown.run(jid, 'work', now + WORK_COOLDOWN_MS);

    await sock.sendMessage(from, {
        text: `💼 *KERJA SEBAGAI ${job.toUpperCase()}*\n\n💰 Upah: *${reward}* koin\n⏳ Cooldown: 1 jam`,
        mentions: [sender],
    });
    await quest.track(sock, msg, 'work');
}

async function cmdTransfer(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const target = ctxInfo?.mentionedJid?.[0];
    const amount = parseAmount(args.filter((a) => !a.startsWith('@'))[0]);

    if (!target || !Number.isInteger(amount) || amount <= 0) {
        return sock.sendMessage(from, { text: '❌ Format: *.transfer @user [jumlah]*' });
    }
    if (normalizeJid(target) === normalizeJid(sender)) {
        return sock.sendMessage(from, { text: '❌ Tidak bisa transfer ke diri sendiri.' });
    }

    if (!subBalance(sender, amount)) {
        return sock.sendMessage(from, { text: '❌ Saldo tidak cukup.' });
    }
    addBalance(target, amount);

    await sock.sendMessage(from, {
        text: `✅ *${jidToNumber(sender)}* → *${jidToNumber(target)}*\n💰 Jumlah: *${amount}* koin`,
        mentions: [target],
    });
}

async function cmdBalance(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const e = ensureUser(sender);
    if (!e) return;

    const now = Date.now();
    const dailyCd = e.last_daily ? Math.max(0, DAILY_COOLDOWN_MS - (now - e.last_daily)) : 0;
    const workCd = e.last_work ? Math.max(0, WORK_COOLDOWN_MS - (now - e.last_work)) : 0;

    await sock.sendMessage(from, {
        text: `💳 *SALDO @${jidToNumber(sender)}*\n\n💰 Saldo: *${formatNumber(e.balance)}* koin${hutangNote(e.balance)}\n🔥 Streak daily: *${e.daily_streak || 0}* hari\n📈 Total earned: *${e.total_earned}* koin\n\n⏳ Daily siap dalam: *${dailyCd > 0 ? formatDuration(dailyCd) : 'SEKARANG'}*\n⏳ Work siap dalam: *${workCd > 0 ? formatDuration(workCd) : 'SEKARANG'}*`,
        mentions: [sender],
    });
}

async function cmdLeaderboard(sock, msg) {
    const from = msg.key.remoteJid;
    const rows = stmts.topEconomy.all(10);
    if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Belum ada data ekonomi.' });

    let txt = `🏆 *TOP 10 KAYA*\n\n`;
    const mentions = [];
    rows.forEach((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : `${i + 1}.`;
        txt += `${medal} @${jidToNumber(r.user_jid)} — *${formatNumber(r.balance)}* koin\n`;
        mentions.push(r.user_jid);
    });

    await sock.sendMessage(from, { text: txt, mentions });
}

module.exports = { parseAmount, ensureUser, getBalance, addBalance, subBalance, takeBalance, cmdDaily, cmdWork, cmdTransfer, cmdBalance, cmdLeaderboard };