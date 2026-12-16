// Blackjack dan Tebak Angka dengan koin virtual (taruhan ditahan sampai permainan selesai)
const economy = require('./economy');
const rugi = require('./rugi');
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
const BUSY = {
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
        + saldoText(sender(msg)));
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
        return say(sock, msg, `🎉 *BENAR!* Angkanya *${g.secret}* (tebakan ke-${g.tries})\n💰 Hadiah *${formatNumber(back)}* koin (${formatNumber(back - g.bet)} untung)${saldoText(sender(msg))}`);
    }
    if (g.tries >= MAX_TRIES) {
        games.delete(key);
        rugi.catat(sender(msg), g.bet, 0);
        return say(sock, msg, `💀 Kesempatan habis! Angkanya *${g.secret}*.\n💸 Rugi *${formatNumber(g.bet)}* koin${saldoText(sender(msg))}`);
    }
    await say(sock, msg, `${n < g.secret ? '⬆️ Terlalu kecil' : '⬇️ Terlalu besar'}! Sisa tebakan: *${MAX_TRIES - g.tries}*`);
}

// Buang permainan yang sedang berjalan milik pemain tertentu tanpa hasil (dipakai saat reset uang)
function clearGames(jids) {
    let n = 0;
    for (const [k, g] of games) if (jids.has(normalizeJid(g.user))) { games.delete(k); n++; }
    return n;
}

module.exports = { clearGames, cmdBlackjack, cmdHit, cmdStand, cmdTebakAngka, cmdAngka, total };
