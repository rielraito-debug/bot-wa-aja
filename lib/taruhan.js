// Game tebak-tebakan dengan koin virtual (tidak bisa dibeli atau ditukar uang)
const economy = require('./economy');
const { jidToNumber, formatNumber } = require('./helpers');

const MIN_BET = 10;
const MAX_BET = 5000;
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
        if (!economy.subBalance(sender, bet)) {
            return sock.sendMessage(from, { text: '❌ Saldo tidak cukup. Coba *.daily* atau *.work*.' });
        }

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

module.exports = { slot: command('slot'), koin: command('koin'), dadu: command('dadu'), suit: command('suit') };
