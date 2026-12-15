// Game tebak-tebakan dengan koin virtual (tidak bisa dibeli atau ditukar uang)
const economy = require('./economy');
const { jidToNumber, formatNumber, normalizeJid } = require('./helpers');

const MIN_BET = 10;
const MAX_BET = 5000;
// Jeda antar taruhan, dipakai bersama oleh semua game judi (slot, koin, dadu, suit, blackjack, tebakangka)
const JUDI_COOLDOWN_MS = 10_000;
const lastBet = new Map();
function judiWait(userJid) {
    return Math.max(0, JUDI_COOLDOWN_MS - (Date.now() - (lastBet.get(normalizeJid(userJid)) || 0)));
}
function judiMark(userJid) { lastBet.set(normalizeJid(userJid), Date.now()); }
const judiMsg = (ms) => `⏳ Tunggu *${Math.ceil(ms / 1000)} detik* lagi sebelum bertaruh lagi.`;
setInterval(() => { const now = Date.now(); for (const [k, t] of lastBet) if (now - t > JUDI_COOLDOWN_MS) lastBet.delete(k); }, 60_000).unref();

const pick = (list) => list[Math.floor(Math.random() * list.length)];

// Tiap game: play(pilihan) mengembalikan { hasil, kali } — kali = pengali hadiah dari taruhan
const GAMES = {
    slot: {
        title: '🎰 SLOT', usage: '.slot 100',
        play: () => {
            const reel = ['🍒', '🍋', '🍇', '⭐', '💎'];
            const r = [pick(reel), pick(reel), pick(reel)];
            const unik = new Set(r).size;
            return { hasil: `[ ${r.join(' | ')} ]`, kali: unik === 1 ? 10 : unik === 2 ? 1.2 : 0 };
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
        const bet = economy.parseAmount(args[0]);
        const choice = (args[1] || '').toLowerCase();

        if (!Number.isInteger(bet) || bet < MIN_BET || bet > MAX_BET || (game.choices && !game.choices.includes(choice))) {
            const opsi = game.choices ? `\nPilihan: ${game.choices.join(' / ')}` : '';
            return sock.sendMessage(from, { text: `❌ Format: *${game.usage}*${opsi}\nTaruhan ${MIN_BET} sampai ${formatNumber(MAX_BET)} koin.` });
        }
        const wait = judiWait(sender);
        if (wait > 0) return sock.sendMessage(from, { text: judiMsg(wait) });
        if (!economy.subBalance(sender, bet)) {
            return sock.sendMessage(from, { text: '❌ Saldo tidak cukup. Coba *.daily* atau *.work*.' });
        }
        judiMark(sender);

        const { hasil, kali } = game.play(choice);
        const prize = Math.floor(bet * kali);
        if (prize) economy.addBalance(sender, prize);
        const status = prize > bet ? `🎉 Menang *+${formatNumber(prize - bet)}* koin`
            : prize === bet ? '🤝 Seri, koin kembali'
                : `😢 Kalah *-${formatNumber(bet - prize)}* koin`;

        await sock.sendMessage(from, {
            text: `*${game.title}* @${jidToNumber(sender)}\n\n${hasil}\n${status}\n💳 Saldo: *${formatNumber(economy.getBalance(sender))}* koin`,
            mentions: [sender],
        });
    };
}

module.exports = { judiWait, judiMark, judiMsg, JUDI_COOLDOWN_MS, slot: command('slot'), koin: command('koin'), dadu: command('dadu'), suit: command('suit') };
