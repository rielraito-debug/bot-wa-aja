// Jackpot slot bersama: 2% dari setiap taruhan slot masuk ke satu hadiah; 💎💎💎 memenangkan semuanya
const { db } = require('./db');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS jackpot (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    pool INTEGER NOT NULL,
    last_winner TEXT,
    last_amount INTEGER NOT NULL DEFAULT 0,
    last_at INTEGER NOT NULL DEFAULT 0
)`);
const SEED = 10_000;
const RATE = 0.02;
db.prepare('INSERT OR IGNORE INTO jackpot (id, pool) VALUES (1, ?)').run(SEED);

const q = {
    get: db.prepare('SELECT * FROM jackpot WHERE id=1'),
    add: db.prepare('UPDATE jackpot SET pool = pool + ? WHERE id=1'),
    win: db.prepare('UPDATE jackpot SET pool=?, last_winner=?, last_amount=?, last_at=? WHERE id=1'),
};

const poolSize = () => q.get.get().pool;
function contribute(bet) {
    const add = Math.floor(bet * RATE);
    if (add > 0) q.add.run(add);
    return add;
}
// Ambil seluruh isi jackpot untuk pemenang, lalu isi ulang dengan modal awal
function claim(userJid, now = Date.now()) {
    const amount = q.get.get().pool;
    q.win.run(SEED, normalizeJid(userJid), amount, now);
    return amount;
}

async function cmdJackpot(sock, msg) {
    const j = q.get.get();
    let txt = `🎰 *JACKPOT SLOT*\n\n💰 Hadiah sekarang: *${formatNumber(j.pool)}* koin\n\nCara menang: dapatkan *💎 | 💎 | 💎* di *.slot*.\n${RATE * 100}% dari setiap taruhan slot masuk ke jackpot.`;
    if (j.last_winner) txt += `\n\n🏆 Pemenang terakhir: @${jidToNumber(j.last_winner)} (${formatNumber(j.last_amount)} koin)`;
    await sock.sendMessage(msg.key.remoteJid, { text: txt, mentions: j.last_winner ? [j.last_winner] : [] });
}

module.exports = { poolSize, contribute, claim, cmdJackpot, SEED };
