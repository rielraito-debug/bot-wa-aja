// Pinjaman bank: batas total 1 juta per 7 hari (waktu nyata), bunga flat, jatuh tempo + masa tenggang, lalu denda harian.
const { db } = require('./db');
const economy = require('./economy');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS loans (
    user_jid TEXT PRIMARY KEY,
    principal INTEGER NOT NULL,
    total INTEGER NOT NULL,
    debt INTEGER NOT NULL,
    penalty INTEGER NOT NULL DEFAULT 0,
    taken_at INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    grace_until INTEGER NOT NULL,
    last_penalty_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS loan_log (user_jid TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_loan_log ON loan_log(user_jid, at);`);

const q = {
    get: db.prepare('SELECT * FROM loans WHERE user_jid=?'),
    insert: db.prepare('INSERT INTO loans (user_jid, principal, total, debt, taken_at, due_at, grace_until, last_penalty_at) VALUES (?,?,?,?,?,?,?,?)'),
    setDebt: db.prepare('UPDATE loans SET debt=?, penalty=?, last_penalty_at=? WHERE user_jid=?'),
    del: db.prepare('DELETE FROM loans WHERE user_jid=?'),
    log: db.prepare('INSERT INTO loan_log (user_jid, amount, at) VALUES (?,?,?)'),
    used: db.prepare('SELECT COALESCE(SUM(amount),0) AS n, MIN(at) AS first FROM loan_log WHERE user_jid=? AND at > ?'),
    prune: db.prepare('DELETE FROM loan_log WHERE at < ?'),
};

const DAY = 86400_000;
const LIMIT = 1_000_000;          // total pinjaman per jendela 7 hari (bergulir, waktu nyata)
const WINDOW = 7 * DAY;
const MIN_LOAN = 1_000;
const INTEREST = 0.05;            // bunga flat sekali di awal
const DUE_DAYS = 3;               // jatuh tempo setelah 3 hari
const GRACE_DAYS = 2;             // masa tenggang 2 hari setelah jatuh tempo (tanpa denda)
const PENALTY_RATE = 0.03;        // denda 3%/hari dari sisa tagihan setelah tenggang habis
const PENALTY_CAP = 1.0;          // total denda maksimal 100% dari pokok

// Denda dihitung saat data disentuh (lazy), per hari penuh
function settle(row, now = Date.now()) {
    if (!row || now <= row.grace_until) return row;
    const from = Math.max(row.last_penalty_at, row.grace_until);
    const days = Math.floor((now - from) / DAY);
    if (days < 1) return row;
    let debt = row.debt, penalty = row.penalty;
    for (let i = 0; i < days; i++) {
        const room = Math.floor(row.principal * PENALTY_CAP) - penalty;
        const add = Math.min(room, Math.floor(debt * PENALTY_RATE));
        if (add <= 0) break;
        debt += add; penalty += add;
    }
    const last = from + days * DAY;
    q.setDebt.run(debt, penalty, last, row.user_jid);
    return { ...row, debt, penalty, last_penalty_at: last };
}

const getLoan = (jid, now = Date.now()) => settle(q.get.get(jid), now);

function quota(jid, now = Date.now()) {
    const { n, first } = q.used.get(jid, now - WINDOW);
    return { used: n, left: Math.max(0, LIMIT - n), resetAt: first ? first + WINDOW : null };
}

// Dipakai game judi: terkunci kalau tunggakan melewati masa tenggang
function gambleLock(jid, now = Date.now()) {
    const l = getLoan(normalizeJid(jid), now);
    if (l && now > l.grace_until) return `🚫 Kamu *menunggak pinjaman* (sisa ${formatNumber(l.debt)} koin), jadi tidak bisa berjudi sampai lunas.\nBayar dengan *.bayar [jumlah/all]*.`;
    return null;
}

const who = (msg) => msg.key.participant || msg.key.remoteJid;
const reply = (sock, msg, text) => sock.sendMessage(msg.key.remoteJid, { text, mentions: [who(msg)] });
const dt = (ms) => formatDuration(Math.max(0, ms));

function statusText(l, now) {
    let state;
    if (now <= l.due_at) state = `🟢 Berjalan — jatuh tempo dalam *${dt(l.due_at - now)}*`;
    else if (now <= l.grace_until) state = `🟡 *Lewat jatuh tempo* — masa tenggang tersisa *${dt(l.grace_until - now)}* (belum ada denda)`;
    else state = `🔴 *MENUNGGAK* — denda ${PENALTY_RATE * 100}%/hari berjalan, judi dikunci`;
    return `🏦 *PINJAMANMU*\n\n💵 Pokok: ${formatNumber(l.principal)}\n🧾 Tagihan awal: ${formatNumber(l.total)} (bunga ${INTEREST * 100}%)\n`
        + (l.penalty ? `⚠️ Denda: +${formatNumber(l.penalty)}\n` : '')
        + `📌 *Sisa utang: ${formatNumber(l.debt)} koin*\n\n${state}\n\nBayar: *.bayar [jumlah/all]*`;
}

async function cmdPinjam(sock, msg, args) {
    const jid = normalizeJid(who(msg));
    economy.ensureUser(jid);
    const now = Date.now();
    q.prune.run(now - 2 * WINDOW);
    const loan = getLoan(jid, now);
    const qt = quota(jid, now);
    const info = `📊 Kuota pinjam 7 hari: *${formatNumber(qt.left)}* / ${formatNumber(LIMIT)} koin${qt.used && qt.resetAt ? ` (terisi lagi bertahap, paling cepat ${dt(qt.resetAt - now)} lagi)` : ''}`;
    const raw = (args[0] || '').toLowerCase();
    if (!raw) {
        if (loan) return reply(sock, msg, statusText(loan, now));
        return reply(sock, msg, `🏦 *PINJAMAN BANK*\n\n${info}\n\n• Minimal ${formatNumber(MIN_LOAN)} koin\n• Bunga flat *${INTEREST * 100}%* sekali di awal\n• Jatuh tempo *${DUE_DAYS} hari*, lalu masa tenggang *${GRACE_DAYS} hari* tanpa denda\n• Setelah tenggang: denda *${PENALTY_RATE * 100}%/hari* & judi dikunci\n• Satu pinjaman aktif sekali waktu\n\nAjukan: *.pinjam [jumlah/max]*`);
    }
    if (loan) return reply(sock, msg, `❌ Kamu masih punya pinjaman aktif. Lunasi dulu.\n\n${statusText(loan, now)}`);
    const amount = raw === 'max' ? qt.left : economy.parseAmount(raw);
    if (!Number.isSafeInteger(amount) || amount < MIN_LOAN) return reply(sock, msg, `❌ Format: *.pinjam [jumlah]* (minimal ${formatNumber(MIN_LOAN)}).\n${info}`);
    if (amount > qt.left) return reply(sock, msg, qt.left <= 0 ? `❌ Kuota pinjam 7 harimu habis. ${qt.resetAt ? `Terisi lagi dalam ${dt(qt.resetAt - now)}.` : ''}` : `❌ Melebihi kuota. Sisa kuota: *${formatNumber(qt.left)}* koin.`);
    const total = Math.ceil(amount * (1 + INTEREST));
    const due = now + DUE_DAYS * DAY;
    db.transaction(() => {
        q.insert.run(jid, amount, total, total, now, due, due + GRACE_DAYS * DAY, due + GRACE_DAYS * DAY);
        q.log.run(jid, amount, now);
    })();
    economy.addBalance(jid, amount);
    await reply(sock, msg, `✅ Pinjaman cair: *+${formatNumber(amount)}* koin ke dompet.\n🧾 Tagihan: *${formatNumber(total)}* koin\n⏰ Jatuh tempo: *${DUE_DAYS} hari* (+${GRACE_DAYS} hari tenggang)\n\nBayar kapan saja dengan *.bayar [jumlah/all]*.`);
}

async function cmdBayar(sock, msg, args) {
    const jid = normalizeJid(who(msg));
    economy.ensureUser(jid);
    const now = Date.now();
    const loan = getLoan(jid, now);
    if (!loan) return reply(sock, msg, '✅ Kamu tidak punya pinjaman.');
    const raw = (args[0] || '').toLowerCase();
    const wallet = economy.getBalance(jid);
    let amount = ['all', 'semua'].includes(raw) ? Math.min(loan.debt, wallet) : economy.parseAmount(raw);
    if (!Number.isSafeInteger(amount) || amount <= 0) return reply(sock, msg, wallet <= 0 && raw ? '❌ Dompetmu kosong atau minus, tidak ada yang bisa dibayarkan.' : `❌ Format: *.bayar [jumlah/all]*\nSisa utang: ${formatNumber(loan.debt)} koin • Dompet: ${formatNumber(wallet)}`);
    amount = Math.min(amount, loan.debt);
    if (!economy.subBalance(jid, amount)) return reply(sock, msg, `❌ Saldo dompet tidak cukup (${formatNumber(wallet)} koin). Tarik dari bank dengan *.tarik*.`);
    const left = loan.debt - amount;
    if (left <= 0) { q.del.run(jid); return reply(sock, msg, `🎉 *Pinjaman LUNAS!* Dibayar ${formatNumber(amount)} koin.\nKamu bebas meminjam lagi sesuai kuota.`); }
    q.setDebt.run(left, loan.penalty, loan.last_penalty_at, jid);
    await reply(sock, msg, `💸 Dibayar *${formatNumber(amount)}* koin.\n📌 Sisa utang: *${formatNumber(left)}* koin`);
}

async function cmdPinjaman(sock, msg) {
    const jid = normalizeJid(who(msg));
    const now = Date.now();
    const loan = getLoan(jid, now);
    if (!loan) return reply(sock, msg, `✅ Kamu tidak punya pinjaman.\nSisa kuota 7 hari: ${formatNumber(quota(jid, now).left)} koin • *.pinjam [jumlah]*`);
    await reply(sock, msg, statusText(loan, now));
}

module.exports = { cmdPinjam, cmdBayar, cmdPinjaman, getLoan, quota, gambleLock, LIMIT, WINDOW, INTEREST, DUE_DAYS, GRACE_DAYS };
