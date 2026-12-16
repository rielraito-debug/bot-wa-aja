// Jackpot bersama untuk .slot: sebagian taruhan semua orang masuk ke satu kolam, siapa pun bisa memenangkannya
const kv = require('./kv');
const { formatNumber, jidToNumber } = require('./helpers');

const SEED = 1000;          // isi awal kolam setiap selesai dimenangkan
const RATE = 0.05;          // 5% dari tiap taruhan slot masuk kolam
const MIN_BET = 100;        // taruhan minimal agar berhak atas jackpot (cegah taruhan receh menyapu kolam)

const pool = () => Math.max(SEED, Number(kv.get('jackpot_pool', SEED)) || SEED);
const setPool = (n) => kv.set('jackpot_pool', n);
const contribution = (bet) => Math.max(1, Math.floor(bet * RATE));

function add(bet) { const c = contribution(bet); setPool(pool() + c); return c; }
// Ambil seluruh kolam untuk pemenang lalu isi ulang dengan SEED
function win(userJid) {
    const amount = pool();
    setPool(SEED);
    kv.set('jackpot_last', JSON.stringify({ user: userJid, amount, at: Date.now() }));
    return amount;
}

async function cmdJackpot(sock, msg) {
    let last = null;
    try { last = JSON.parse(kv.get('jackpot_last')); } catch {}
    await sock.sendMessage(msg.key.remoteJid, {
        text: `💎 *JACKPOT SLOT*\n\n💰 Hadiah sekarang: *${formatNumber(pool())}* koin\n\n`
            + `Cara menang: dapat *💎 | 💎 | 💎* di *.slot* dengan taruhan minimal ${MIN_BET} koin. Pemenang membawa seluruh kolam (ditambah hadiah slot biasa).\n`
            + `${Math.round(RATE * 100)}% dari setiap taruhan slot semua orang masuk ke kolam ini.`
            + (last ? `\n\n🏆 Pemenang terakhir: @${jidToNumber(last.user)} — ${formatNumber(last.amount)} koin` : ''),
        mentions: last ? [last.user] : [],
    });
}

module.exports = { SEED, RATE, MIN_BET, pool, add, win, cmdJackpot };
