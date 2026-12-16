// Game tebak-tebakan dengan koin virtual (tidak bisa dibeli atau ditukar uang)
const economy = require('./economy');
const rugi = require('./rugi');
const jackpot = require('./jackpot');
const { MAX_HUTANG } = rugi;
const { jidToNumber, formatNumber, normalizeJid } = require('./helpers');

const MIN_BET = 10;
// Tidak ada batas maksimal taruhan di permainan. Angka ini cuma pagar teknis supaya
// hitungan hadiah tetap aman di JavaScript/SQLite (jauh di atas saldo yang realistis).
const TECH_MAX_BET = 1_000_000_000_000;
const ALL_IN_WORDS = new Set(['all', 'allin', 'all-in', 'semua']);
// Jeda antar taruhan, dipakai bersama oleh semua game judi (slot, koin, dadu, suit, blackjack, tebakangka)
const JUDI_COOLDOWN_MS = 30_000;
const lastBet = new Map();
function judiWait(userJid) {
    return Math.max(0, JUDI_COOLDOWN_MS - (Date.now() - (lastBet.get(normalizeJid(userJid)) || 0)));
}
function judiMark(userJid) { lastBet.set(normalizeJid(userJid), Date.now()); }
const judiMsg = (ms) => `⏳ Tunggu *${Math.ceil(ms / 1000)} detik* lagi sebelum bertaruh lagi.`;
setInterval(() => { const now = Date.now(); for (const [k, t] of lastBet) if (now - t > JUDI_COOLDOWN_MS) lastBet.delete(k); }, 60_000).unref();

// Ambil nilai taruhan dari teks pemain. Mengembalikan { bet, allIn } atau { error }.
// - saldo minus (hutang): judi dikunci sampai hutang lunas
// - angka biasa: minimal MIN_BET, boleh lebih besar dari saldo, tapi hutang yang terbentuk tidak boleh lebih dari MAX_HUTANG
// - all / allin / all-in / semua: seluruh saldo yang dimiliki
function parseBet(raw, userJid) {
    const saldo = economy.getBalance(userJid);
    if (saldo < 0) {
        return { error: `🚫 Saldo kamu minus, judi dikunci sampai hutang lunas.${rugi.hutangNote(saldo)}` };
    }
    if (ALL_IN_WORDS.has(String(raw || '').toLowerCase())) {
        if (saldo < MIN_BET) {
            return { error: `❌ All in butuh saldo minimal ${MIN_BET} koin. Saldo kamu ${formatNumber(saldo)}.\nKamu tetap bisa bertaruh dengan angka (boleh sampai minus, maksimal hutang ${formatNumber(MAX_HUTANG)}).` };
        }
        return { bet: Math.min(saldo, TECH_MAX_BET), allIn: true };
    }
    const bet = economy.parseAmount(raw);
    if (!Number.isSafeInteger(bet) || bet < MIN_BET) return { error: null };
    if (bet - saldo > MAX_HUTANG) {
        return { error: `❌ Taruhan kebesaran. Hutang maksimal *${formatNumber(MAX_HUTANG)}* koin.\nTaruhan terbesar yang boleh sekarang: *${formatNumber(Math.min(saldo + MAX_HUTANG, TECH_MAX_BET))}* koin.` };
    }
    if (bet > TECH_MAX_BET) return { error: `❌ Taruhan terlalu besar. Maksimal teknis ${formatNumber(TECH_MAX_BET)} koin.` };
    return { bet, allIn: false };
}
const BET_RULES = `Taruhan minimal ${MIN_BET} koin. Ketik *all* untuk all in. Boleh melebihi saldo sampai hutang maksimal ${formatNumber(MAX_HUTANG)} koin; saat saldo minus judi dikunci.`;

// Hadiah = taruhan x pengali, dihitung dengan bilangan bulat supaya tidak meleset karena desimal (mis. 45 x 1.4)
const payout = (bet, kali) => Math.floor(bet * Math.round(kali * 10) / 10);

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Tiap game: play(pilihan) mengembalikan { hasil, kali } — kali = pengali hadiah dari taruhan
const GAMES = {
    slot: {
        title: '🎰 SLOT', usage: '.slot 100',
        play: () => {
            const reel = ['🍒', '🍋', '🍇', '⭐', '💎'];
            const r = [pick(reel), pick(reel), pick(reel)];
            const unik = new Set(r).size;
            return { hasil: `[ ${r.join(' | ')} ]`, kali: unik === 1 ? 10 : unik === 2 ? 1.1 : 0, jackpot: unik === 1 && r[0] === '💎' };
        },
    },
    koin: {
        title: '🪙 LEMPAR KOIN', usage: '.koin 100 angka', choices: ['angka', 'gambar'],
        play: (c) => {
            const r = pick(['angka', 'gambar']);
            return { hasil: `Keluar: *${r}*`, kali: r === c ? 1.9 : 0 };
        },
    },
    dadu: {
        title: '🎲 DADU', usage: '.dadu 100 besar', choices: ['besar', 'kecil'],
        play: (c) => {
            const n = 1 + Math.floor(Math.random() * 6);
            return { hasil: `Dadu: *${n}* (${n >= 4 ? 'besar' : 'kecil'})`, kali: (n >= 4 ? 'besar' : 'kecil') === c ? 1.9 : 0 };
        },
    },
    suit: {
        title: '✊ SUIT', usage: '.suit 100 batu', choices: ['batu', 'gunting', 'kertas'],
        play: (c) => {
            const bot = pick(['batu', 'gunting', 'kertas']);
            const menang = { batu: 'gunting', gunting: 'kertas', kertas: 'batu' };
            return { hasil: `Kamu *${c}* vs bot *${bot}*`, kali: c === bot ? 1 : menang[c] === bot ? 1.9 : 0 };
        },
    },
};

function command(name) {
    const game = GAMES[name];
    return async (sock, msg, args) => {
        const from = msg.key.remoteJid;
        const sender = msg.key.participant || msg.key.remoteJid;
        const parsed = parseBet(args[0], sender);
        const choice = (args[1] || '').toLowerCase();

        if (parsed.error) return sock.sendMessage(from, { text: parsed.error });
        if (!parsed.bet || (game.choices && !game.choices.includes(choice))) {
            const opsi = game.choices ? `\nPilihan: ${game.choices.join(' / ')}` : '';
            return sock.sendMessage(from, { text: `❌ Format: *${game.usage}*${opsi}\n${BET_RULES}` });
        }
        const { bet, allIn } = parsed;
        // Cek jeda, potong saldo, dan tandai harus berurutan tanpa await supaya tidak bisa diakali dengan pesan beruntun
        const wait = judiWait(sender);
        if (wait > 0) return sock.sendMessage(from, { text: judiMsg(wait) });
        economy.takeBalance(sender, bet);
        judiMark(sender);

        const { hasil, kali, jackpot: hit } = game.play(choice);
        let prize = payout(bet, kali);
        // Jackpot bersama: sebagian taruhan slot masuk kolam; 💎💎💎 dengan taruhan cukup besar membawa pulang seluruh kolam
        let jackpotText = '';
        if (name === 'slot') {
            jackpot.add(bet);
            if (hit && bet >= jackpot.MIN_BET) {
                const pool = jackpot.win(sender);
                prize += pool;
                jackpotText = `\n💎 *JACKPOT!!!* Kamu membawa pulang kolam *${formatNumber(pool)}* koin!`;
            } else if (hit) {
                jackpotText = `\n💎 Tiga berlian! Jackpot butuh taruhan minimal ${jackpot.MIN_BET} koin (kolam: ${formatNumber(jackpot.pool())}).`;
            }
        }
        if (prize) economy.addBalance(sender, prize);
        rugi.catat(sender, bet, prize);
        const status = prize > bet ? `🎉 Menang *+${formatNumber(prize - bet)}* koin`
            : prize === bet ? '🤝 Seri, koin kembali'
                : `😢 Kalah *-${formatNumber(bet - prize)}* koin`;
        const saldo = economy.getBalance(sender);

        await sock.sendMessage(from, {
            text: `*${game.title}* @${jidToNumber(sender)}${allIn ? ' 🔥 ALL IN!' : ''}\n\n${hasil}\n${status}${jackpotText}\n💳 Saldo: *${formatNumber(saldo)}* koin${rugi.hutangNote(saldo)}`,
            mentions: [sender],
        });
    };
}

module.exports = {
    judiWait, judiMark, judiMsg, JUDI_COOLDOWN_MS, MIN_BET, BET_RULES, parseBet, payout,
    slot: command('slot'), koin: command('koin'), dadu: command('dadu'), suit: command('suit'),
};
