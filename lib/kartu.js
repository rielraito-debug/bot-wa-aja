// Blackjack dan Tebak Angka dengan koin virtual (taruhan ditahan sampai permainan selesai)
const { db, stmts } = require('./db');
const logger = require('./logger');
const economy = require('./economy');
const rugi = require('./rugi');
const quest = require('./quest');
const { judiWait, judiMark, judiMsg, parseBet, payout, BET_RULES } = require('./taruhan');
const { normalizeJid, formatNumber } = require('./helpers');

const EXPIRE_MS = 3 * 60 * 1000;
const games = new Map(); // "chat:user" -> state

const keyOf = (msg) => `${msg.key.remoteJid}:${normalizeJid(msg.key.participant || msg.key.remoteJid)}`;
const sender = (msg) => msg.key.participant || msg.key.remoteJid;
const say = (sock, msg, text) => sock.sendMessage(msg.key.remoteJid, { text, mentions: [sender(msg)] });
const saldoText = (userJid) => {
    const saldo = economy.getBalance(userJid);
    return `\n💳 Saldo: *${formatNumber(saldo)}* koin${rugi.hutangNote(saldo)}`;
};

// Ambil taruhan, cek jeda, lalu potong saldo (boleh jadi minus). Mengembalikan jumlah taruhan, atau null jika ditolak (balasan sudah dikirim).
// Tanpa await di antara cek jeda dan pemotongan supaya tidak bisa diakali dengan pesan beruntun.
async function takeBet(sock, msg, raw, usage) {
    const parsed = parseBet(raw, sender(msg));
    if (parsed.error) { await say(sock, msg, parsed.error); return null; }
    if (!parsed.bet) { await say(sock, msg, `❌ Format: *${usage}*\n${BET_RULES}`); return null; }
    const wait = judiWait(sender(msg));
    if (wait > 0) { await say(sock, msg, judiMsg(wait)); return null; }
    economy.takeBalance(sender(msg), parsed.bet);
    judiMark(sender(msg));
    return parsed;
}

// Permainan yang kedaluwarsa dianggap kalah: taruhan sudah dipotong di awal, jadi cukup dicatat sebagai rugi
function expire(key, g) {
    games.delete(key);
    if (g.type === 'mines') {
        // Mines yang ditinggal dicairkan otomatis (0 kotak dibuka = taruhan kembali), bukan hangus
        dropMines(key);
        const prize = minesPrize(g);
        if (prize > 0) economy.addBalance(g.user, prize);
        rugi.catat(g.user, g.bet, prize);
        return;
    }
    rugi.catat(g.user, g.bet, 0);
}

// Permainan apa pun yang sedang berjalan untuk pemain ini (kedaluwarsa dianggap kalah)
function current(key) {
    const g = games.get(key);
    if (!g) return null;
    if (Date.now() - g.at > EXPIRE_MS) { expire(key, g); return null; }
    return g;
}
const active = (key, type) => { const g = current(key); return g && g.type === type ? g : null; };
// Quest harian: tiap taruhan selesai dihitung sebagai "main", dan "menang" bila untung
async function questDone(sock, msg, bet, prize) {
    await quest.track(sock, msg, 'judiplay');
    if (prize > bet) await quest.track(sock, msg, 'judiwin');
}
const BUSY = {
    mines: '💣 Kamu masih punya permainan mines berjalan. Ketik *.buka [1-25]* atau *.cashout*.',
    bj: '🃏 Kamu masih punya permainan blackjack berjalan. Ketik *.hit* atau *.stand*.',
    angka: '🔢 Kamu masih punya permainan tebak angka berjalan. Tebak dengan *.angka [1-100]*.',
};
setInterval(() => { const now = Date.now(); for (const [k, g] of games) if (now - g.at > EXPIRE_MS) expire(k, g); }, 60_000).unref();

// ---------- Blackjack ----------
const SUITS = ['♠️', '♥️', '♦️', '♣️'];
const draw = () => {
    const r = 1 + Math.floor(Math.random() * 13);
    return { r, s: SUITS[Math.floor(Math.random() * 4)] };
};
const label = (c) => `${{ 1: 'A', 11: 'J', 12: 'Q', 13: 'K' }[c.r] || c.r}${c.s}`;
function total(hand) {
    let sum = 0, aces = 0;
    for (const c of hand) {
        if (c.r === 1) { aces++; sum += 11; } else sum += Math.min(c.r, 10);
    }
    while (sum > 21 && aces) { sum -= 10; aces--; }
    return sum;
}
const show = (hand) => hand.map(label).join(' ') + ` (*${total(hand)}*)`;

function finish(sock, msg, key, g, outcome) {
    games.delete(key);
    const back = { menang: g.bet * 2, blackjack: Math.floor(g.bet * 2.5), seri: g.bet, kalah: 0 }[outcome];
    if (back > 0) economy.addBalance(sender(msg), back);
    rugi.catat(sender(msg), g.bet, back);
    const title = { menang: '🎉 KAMU MENANG!', blackjack: '🃏 BLACKJACK!', seri: '🤝 SERI', kalah: '💀 KAMU KALAH' }[outcome];
    const net = back - g.bet;
    return say(sock, msg,
        `🃏 *BLACKJACK*\n\nKamu : ${show(g.player)}\nBandar: ${show(g.dealer)}\n\n${title}\n`
        + (net > 0 ? `💰 Untung *${formatNumber(net)}* koin` : net < 0 ? `💸 Rugi *${formatNumber(-net)}* koin` : '💰 Taruhan kembali')
        + saldoText(sender(msg))).then(() => questDone(sock, msg, g.bet, back));
}

async function cmdBlackjack(sock, msg, args) {
    const key = keyOf(msg);
    const busy = current(key);
    if (busy) return say(sock, msg, BUSY[busy.type]);
    const taken = await takeBet(sock, msg, args[0], '.blackjack [taruhan atau all]');
    if (!taken) return;
    const bet = taken.bet;

    const g = { type: 'bj', user: sender(msg), bet, at: Date.now(), player: [draw(), draw()], dealer: [draw(), draw()] };
    games.set(key, g);
    const pBJ = total(g.player) === 21, dBJ = total(g.dealer) === 21;
    if (pBJ || dBJ) return finish(sock, msg, key, g, pBJ && dBJ ? 'seri' : pBJ ? 'blackjack' : 'kalah');

    await say(sock, msg, `🃏 *BLACKJACK* (taruhan ${formatNumber(bet)}${taken.allIn ? ' 🔥 ALL IN' : ''})\n\nKamu : ${show(g.player)}\nBandar: ${label(g.dealer[0])} ❓\n\n*.hit* = tambah kartu\n*.stand* = berhenti`);
}

async function cmdHit(sock, msg) {
    const key = keyOf(msg);
    const g = active(key, 'bj');
    if (!g) return say(sock, msg, '❌ Tidak ada permainan blackjack. Mulai dengan *.blackjack [taruhan]*.');
    g.player.push(draw());
    g.at = Date.now();
    const t = total(g.player);
    if (t > 21) return finish(sock, msg, key, g, 'kalah');
    if (t === 21) return cmdStand(sock, msg);
    await say(sock, msg, `🃏 Kamu : ${show(g.player)}\nBandar: ${label(g.dealer[0])} ❓\n\n*.hit* atau *.stand*`);
}

async function cmdStand(sock, msg) {
    const key = keyOf(msg);
    const g = active(key, 'bj');
    if (!g) return say(sock, msg, '❌ Tidak ada permainan blackjack. Mulai dengan *.blackjack [taruhan]*.');
    while (total(g.dealer) < 17) g.dealer.push(draw());
    const p = total(g.player), d = total(g.dealer);
    await finish(sock, msg, key, g, d > 21 || p > d ? 'menang' : p === d ? 'seri' : 'kalah');
}

// ---------- Tebak Angka (1-100, 6 kesempatan) ----------
const MAX_TRIES = 6;
const PAYOUT = [8, 4, 2.5, 1.8, 1.4, 1.1]; // pengali taruhan menurut tebakan ke-berapa benar

async function cmdTebakAngka(sock, msg, args) {
    const key = keyOf(msg);
    const busy = current(key);
    if (busy) return say(sock, msg, BUSY[busy.type]);
    const taken = await takeBet(sock, msg, args[0], '.tebakangka [taruhan atau all]');
    if (!taken) return;
    const bet = taken.bet;
    games.set(key, { type: 'angka', user: sender(msg), bet, at: Date.now(), secret: 1 + Math.floor(Math.random() * 100), tries: 0 });
    await say(sock, msg, `🔢 *TEBAK ANGKA* (taruhan ${formatNumber(bet)}${taken.allIn ? ' 🔥 ALL IN' : ''})\n\nSaya memikirkan angka *1–100*. Kamu punya *${MAX_TRIES}* tebakan.\nTebak dengan *.angka [angka]*\n\nHadiah: tebakan ke-1 ${PAYOUT[0]}x, ke-2 ${PAYOUT[1]}x, ke-3 ${PAYOUT[2]}x, ke-4 ${PAYOUT[3]}x, ke-5 ${PAYOUT[4]}x, ke-6 ${PAYOUT[5]}x`);
}

async function cmdAngka(sock, msg, args) {
    const key = keyOf(msg);
    const g = active(key, 'angka');
    if (!g) return say(sock, msg, '❌ Tidak ada permainan tebak angka. Mulai dengan *.tebakangka [taruhan]*.');
    const n = Number(args[0]);
    if (!Number.isInteger(n) || n < 1 || n > 100 || !/^\d+$/.test(args[0])) return say(sock, msg, '❌ Tebak angka bulat 1–100. Contoh: *.angka 50*');

    g.tries++;
    g.at = Date.now();
    if (n === g.secret) {
        games.delete(key);
        const back = payout(g.bet, PAYOUT[g.tries - 1]);
        economy.addBalance(sender(msg), back);
        rugi.catat(sender(msg), g.bet, back);
        await say(sock, msg, `🎉 *BENAR!* Angkanya *${g.secret}* (tebakan ke-${g.tries})\n💰 Hadiah *${formatNumber(back)}* koin (${formatNumber(back - g.bet)} untung)${saldoText(sender(msg))}`);
        return questDone(sock, msg, g.bet, back);
    }
    if (g.tries >= MAX_TRIES) {
        games.delete(key);
        rugi.catat(sender(msg), g.bet, 0);
        await say(sock, msg, `💀 Kesempatan habis! Angkanya *${g.secret}*.\n💸 Rugi *${formatNumber(g.bet)}* koin${saldoText(sender(msg))}`);
        return questDone(sock, msg, g.bet, 0);
    }
    await say(sock, msg, `${n < g.secret ? '⬆️ Terlalu kecil' : '⬇️ Terlalu besar'}! Sisa tebakan: *${MAX_TRIES - g.tries}*`);
}

// ---------- Mines (kotak 5x5, hindari bom) ----------
const CELLS = 25;
const MINES_EDGE = 0.95; // peluang adil dikali 0,95 → bandar untung 5%
const MIN_BOMBS = 1, MAX_BOMBS = 10, DEFAULT_BOMBS = 3;

// Pengali setelah membuka k kotak aman dengan b bom: 0,95 / P(selamat k kali)
function minesMultiplier(k, b) {
    if (k <= 0) return 1;
    let p = 1;
    for (let i = 0; i < k; i++) p *= (CELLS - b - i) / (CELLS - i);
    return MINES_EDGE / p;
}
const fmtMult = (m) => `${m.toFixed(2)}x`;

const minesPrize = (g) => Math.floor(g.bet * Math.round(minesMultiplier(g.opened.size, g.bombCount) * 10000) / 10000);

// Mines disimpan di database selama berjalan: kalau bot restart, taruhan tidak hangus (dicairkan saat bot menyala lagi)
const kvSave = (key, g) => { try { stmts.setKv.run(`mines:${key}`, JSON.stringify({ user: g.user, bet: g.bet, bombCount: g.bombCount, opened: [...g.opened] })); } catch {} };
function dropMines(key) { try { stmts.delKv.run(`mines:${key}`); } catch {} }
function settleOrphanMines() {
    try {
        for (const row of db.prepare("SELECT key, value FROM kv WHERE key LIKE 'mines:%'").all()) {
            const s = JSON.parse(row.value);
            const g = { user: s.user, bet: s.bet, bombCount: s.bombCount, opened: new Set(s.opened) };
            const prize = minesPrize(g);
            if (prize > 0) economy.addBalance(g.user, prize);
            rugi.catat(g.user, g.bet, prize);
            stmts.delKv.run(row.key);
        }
    } catch (e) { logger.warn({ err: e.message }, 'settleOrphanMines gagal'); }
}

function minesBoard(g, reveal) {
    let out = '';
    for (let i = 1; i <= CELLS; i++) {
        let cell;
        if (g.opened.has(i)) cell = '💎';
        else if (reveal && g.bombs.has(i)) cell = '💣';
        else cell = String(i).padStart(2, '0');
        out += cell + (i % 5 === 0 ? '\n' : ' ');
    }
    return '```\n' + out + '```';
}

async function cmdMines(sock, msg, args, ctx, botConfig, rng = Math.random) {
    const key = keyOf(msg);
    const busy = current(key);
    if (busy) return say(sock, msg, BUSY[busy.type]);
    const bombs = args[1] === undefined ? DEFAULT_BOMBS : Number(args[1]);
    if (!Number.isInteger(bombs) || bombs < MIN_BOMBS || bombs > MAX_BOMBS || !/^\d+$/.test(String(args[1] ?? DEFAULT_BOMBS))) {
        return say(sock, msg, `❌ Jumlah bom harus ${MIN_BOMBS}–${MAX_BOMBS}. Format: *.mines [taruhan atau all] [bom]*`);
    }
    const taken = await takeBet(sock, msg, args[0], '.mines [taruhan atau all] [jumlah bom]');
    if (!taken) return;

    const cells = Array.from({ length: CELLS }, (_, i) => i + 1);
    for (let i = cells.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [cells[i], cells[j]] = [cells[j], cells[i]]; }
    const g = { type: 'mines', user: sender(msg), bet: taken.bet, at: Date.now(), bombCount: bombs, bombs: new Set(cells.slice(0, bombs)), opened: new Set() };
    games.set(key, g);
    kvSave(key, g);
    await say(sock, msg, `💣 *MINES* (taruhan ${formatNumber(g.bet)}${taken.allIn ? ' 🔥 ALL IN' : ''}, ${bombs} bom)\n\n${minesBoard(g, false)}\nBuka kotak dengan *.buka [1-25]*. Kotak aman 💎 menaikkan hadiah; kena bom 💣 = kalah.\nAmbil hadiah kapan saja dengan *.cashout*.\nKotak aman pertama → ${fmtMult(minesMultiplier(1, bombs))}`);
}

async function cmdBuka(sock, msg, args) {
    const key = keyOf(msg);
    const g = active(key, 'mines');
    if (!g) return say(sock, msg, '❌ Tidak ada permainan mines. Mulai dengan *.mines [taruhan] [bom]*.');
    const n = Number(args[0]);
    if (!Number.isInteger(n) || n < 1 || n > CELLS || !/^\d+$/.test(String(args[0]))) return say(sock, msg, `❌ Pilih nomor kotak 1–${CELLS}. Contoh: *.buka 7*`);
    if (g.opened.has(n)) return say(sock, msg, '❌ Kotak itu sudah dibuka. Pilih nomor lain.');
    g.at = Date.now();

    if (g.bombs.has(n)) {
        games.delete(key);
        dropMines(key);
        rugi.catat(sender(msg), g.bet, 0);
        g.opened.delete(n);
        await say(sock, msg, `💥 *BOOM!* Kotak ${n} berisi bom.\n\n${minesBoard(g, true)}\n💸 Rugi *${formatNumber(g.bet)}* koin${saldoText(sender(msg))}`);
        return questDone(sock, msg, g.bet, 0);
    }
    g.opened.add(n);
    kvSave(key, g);
    const safeTotal = CELLS - g.bombCount;
    if (g.opened.size >= safeTotal) return minesCashout(sock, msg, key, g, true);
    const now = minesMultiplier(g.opened.size, g.bombCount);
    const next = minesMultiplier(g.opened.size + 1, g.bombCount);
    await say(sock, msg, `💎 Aman! (${g.opened.size}/${safeTotal})\n\n${minesBoard(g, false)}\n💰 Sekarang: *${formatNumber(payout(g.bet, now))}* koin (${fmtMult(now)})\n➡️ Kotak berikutnya: ${fmtMult(next)}\n*.buka [no]* lanjut • *.cashout* ambil hadiah`);
}

async function minesCashout(sock, msg, key, g, clearedAll) {
    games.delete(key);
    dropMines(key);
    const mult = minesMultiplier(g.opened.size, g.bombCount);
    const prize = minesPrize(g);
    if (prize > 0) economy.addBalance(sender(msg), prize);
    rugi.catat(sender(msg), g.bet, prize);
    const net = prize - g.bet;
    await say(sock, msg, `${clearedAll ? '🏆 *SEMUA KOTAK AMAN TERBUKA!*' : '💰 *CASHOUT!*'}\n\n${minesBoard(g, true)}\n${g.opened.size} kotak aman • ${fmtMult(mult)}\n${net > 0 ? `🎉 Untung *${formatNumber(net)}* koin` : net < 0 ? `💸 Rugi *${formatNumber(-net)}* koin` : '🤝 Impas'}${saldoText(sender(msg))}`);
    return questDone(sock, msg, g.bet, prize);
}

async function cmdCashout(sock, msg) {
    const key = keyOf(msg);
    const g = active(key, 'mines');
    if (!g) return say(sock, msg, '❌ Tidak ada permainan mines. Mulai dengan *.mines [taruhan] [bom]*.');
    if (g.opened.size === 0) return say(sock, msg, '❌ Buka minimal satu kotak aman dulu dengan *.buka [1-25]*.');
    return minesCashout(sock, msg, key, g, false);
}

settleOrphanMines();

module.exports = { cmdBlackjack, cmdHit, cmdStand, cmdTebakAngka, cmdAngka, cmdMines, cmdBuka, cmdCashout, minesMultiplier, total };
