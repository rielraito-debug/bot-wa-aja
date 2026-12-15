// Blackjack dan Tebak Angka dengan koin virtual (taruhan ditahan sampai permainan selesai)
const economy = require('./economy');
const { judiWait, judiMark, judiMsg } = require('./taruhan');
const { normalizeJid, formatNumber } = require('./helpers');

const MIN_BET = 10;
const MAX_BET = 5000;
const EXPIRE_MS = 3 * 60 * 1000;
const games = new Map(); // "chat:user" -> state

const keyOf = (msg) => `${msg.key.remoteJid}:${normalizeJid(msg.key.participant || msg.key.remoteJid)}`;
const sender = (msg) => msg.key.participant || msg.key.remoteJid;
const say = (sock, msg, text) => sock.sendMessage(msg.key.remoteJid, { text, mentions: [sender(msg)] });

// Ambil permainan aktif; yang kedaluwarsa dianggap kalah
function active(key, type) {
    const g = games.get(key);
    if (!g || g.type !== type) return null;
    if (Date.now() - g.at > EXPIRE_MS) { games.delete(key); return null; }
    return g;
}
setInterval(() => { const now = Date.now(); for (const [k, g] of games) if (now - g.at > EXPIRE_MS) games.delete(k); }, 60_000).unref();

function parseBet(raw) {
    const bet = economy.parseAmount(raw);
    return Number.isInteger(bet) && bet >= MIN_BET && bet <= MAX_BET ? bet : null;
}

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
    const title = { menang: '🎉 KAMU MENANG!', blackjack: '🃏 BLACKJACK!', seri: '🤝 SERI', kalah: '💀 KAMU KALAH' }[outcome];
    const net = back - g.bet;
    return say(sock, msg,
        `🃏 *BLACKJACK*\n\nKamu : ${show(g.player)}\nBandar: ${show(g.dealer)}\n\n${title}\n`
        + (net > 0 ? `💰 Untung *${formatNumber(net)}* koin` : net < 0 ? `💸 Rugi *${formatNumber(-net)}* koin` : '💰 Taruhan kembali')
        + `\n💳 Saldo: *${formatNumber(economy.getBalance(sender(msg)))}* koin`);
}

async function cmdBlackjack(sock, msg, args) {
    const key = keyOf(msg);
    if (active(key, 'bj')) return say(sock, msg, '🃏 Kamu masih punya permainan berjalan. Ketik *.hit* atau *.stand*.');
    const bet = parseBet(args[0]);
    if (!bet) return say(sock, msg, `❌ Format: *.blackjack [taruhan]*\nTaruhan ${MIN_BET} sampai ${formatNumber(MAX_BET)} koin.`);
    if (judiWait(sender(msg)) > 0) return say(sock, msg, judiMsg(judiWait(sender(msg))));
    if (!economy.subBalance(sender(msg), bet)) return say(sock, msg, '❌ Saldo tidak cukup. Coba *.daily* atau *.work*.');
    judiMark(sender(msg));

    const g = { type: 'bj', bet, at: Date.now(), player: [draw(), draw()], dealer: [draw(), draw()] };
    games.set(key, g);
    const pBJ = total(g.player) === 21, dBJ = total(g.dealer) === 21;
    if (pBJ || dBJ) return finish(sock, msg, key, g, pBJ && dBJ ? 'seri' : pBJ ? 'blackjack' : 'kalah');

    await say(sock, msg, `🃏 *BLACKJACK* (taruhan ${formatNumber(bet)})\n\nKamu : ${show(g.player)}\nBandar: ${label(g.dealer[0])} ❓\n\n*.hit* = tambah kartu\n*.stand* = berhenti`);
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
    if (active(key, 'angka')) return say(sock, msg, '🔢 Kamu masih punya permainan berjalan. Tebak dengan *.angka [1-100]*.');
    const bet = parseBet(args[0]);
    if (!bet) return say(sock, msg, `❌ Format: *.tebakangka [taruhan]*\nTaruhan ${MIN_BET} sampai ${formatNumber(MAX_BET)} koin.`);
    if (judiWait(sender(msg)) > 0) return say(sock, msg, judiMsg(judiWait(sender(msg))));
    if (!economy.subBalance(sender(msg), bet)) return say(sock, msg, '❌ Saldo tidak cukup. Coba *.daily* atau *.work*.');
    judiMark(sender(msg));
    games.set(key, { type: 'angka', bet, at: Date.now(), secret: 1 + Math.floor(Math.random() * 100), tries: 0 });
    await say(sock, msg, `🔢 *TEBAK ANGKA* (taruhan ${formatNumber(bet)})\n\nSaya memikirkan angka *1–100*. Kamu punya *${MAX_TRIES}* tebakan.\nTebak dengan *.angka [angka]*\n\nHadiah: tebakan ke-1 ${PAYOUT[0]}x, ke-2 ${PAYOUT[1]}x, ke-3 ${PAYOUT[2]}x, ke-4 ${PAYOUT[3]}x, ke-5 ${PAYOUT[4]}x, ke-6 ${PAYOUT[5]}x`);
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
        const back = Math.floor(g.bet * PAYOUT[g.tries - 1]);
        economy.addBalance(sender(msg), back);
        return say(sock, msg, `🎉 *BENAR!* Angkanya *${g.secret}* (tebakan ke-${g.tries})\n💰 Hadiah *${formatNumber(back)}* koin (${formatNumber(back - g.bet)} untung)\n💳 Saldo: *${formatNumber(economy.getBalance(sender(msg)))}* koin`);
    }
    if (g.tries >= MAX_TRIES) {
        games.delete(key);
        return say(sock, msg, `💀 Kesempatan habis! Angkanya *${g.secret}*.\n💸 Rugi *${formatNumber(g.bet)}* koin`);
    }
    await say(sock, msg, `${n < g.secret ? '⬆️ Terlalu kecil' : '⬇️ Terlalu besar'}! Sisa tebakan: *${MAX_TRIES - g.tries}*`);
}

module.exports = { cmdBlackjack, cmdHit, cmdStand, cmdTebakAngka, cmdAngka, total };
