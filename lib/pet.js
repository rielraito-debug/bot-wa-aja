// Hewan peliharaan: diadopsi, diberi makan, dilatih, lalu dijual (koin virtual)
const { db } = require('./db');
const economy = require('./economy');
const { normalizeJid, formatNumber, formatDuration, randomBetween } = require('./helpers');

db.exec(`CREATE TABLE IF NOT EXISTS pets (
    user_jid TEXT PRIMARY KEY,
    species TEXT NOT NULL,
    name TEXT NOT NULL,
    xp INTEGER NOT NULL DEFAULT 0,
    satiety REAL NOT NULL DEFAULT 80,
    happiness REAL NOT NULL DEFAULT 80,
    updated_at INTEGER NOT NULL,
    last_train INTEGER NOT NULL DEFAULT 0
)`);

const q = {
    get: db.prepare('SELECT * FROM pets WHERE user_jid=?'),
    insert: db.prepare('INSERT INTO pets (user_jid, species, name, satiety, happiness, updated_at) VALUES (?, ?, ?, 80, 80, ?)'),
    save: db.prepare('UPDATE pets SET xp=?, satiety=?, happiness=?, updated_at=?, last_train=? WHERE user_jid=?'),
    del: db.prepare('DELETE FROM pets WHERE user_jid=?'),
};

const SPECIES = {
    burung: { emoji: '🐦', price: 300 },
    kelinci: { emoji: '🐰', price: 400 },
    kucing: { emoji: '🐱', price: 500 },
    anjing: { emoji: '🐶', price: 600 },
    naga: { emoji: '🐉', price: 8000 },
};
const FEED_COST = 50;
const TRAIN_COOLDOWN_MS = 30 * 60 * 1000;
const SATIETY_DECAY_PER_H = 4;
const HAPPY_DECAY_PER_H = 2;
const clamp = (n) => Math.max(0, Math.min(100, n));
const petLevel = (xp) => 1 + Math.floor(Math.sqrt(xp / 25));
const sellPrice = (p) => Math.floor(SPECIES[p.species].price * (0.5 + 0.15 * (petLevel(p.xp) - 1)));

// Rasa lapar & senang turun seiring waktu; dihitung saat dibaca
function current(p, now = Date.now()) {
    const hours = Math.max(0, (now - p.updated_at) / 3600000);
    const satiety = clamp(p.satiety - hours * SATIETY_DECAY_PER_H);
    const hungry = hours * HAPPY_DECAY_PER_H * (satiety < 30 ? 2 : 1);
    return { ...p, satiety, happiness: clamp(p.happiness - hungry), updated_at: now };
}
const persist = (p) => q.save.run(p.xp, p.satiety, p.happiness, p.updated_at, p.last_train, p.user_jid);

const bar = (v) => '█'.repeat(Math.round(v / 10)) + '░'.repeat(10 - Math.round(v / 10));
const who = (msg) => normalizeJid(msg.key.participant || msg.key.remoteJid);
const send = (sock, msg, text) => sock.sendMessage(msg.key.remoteJid, { text });

function shop() {
    return Object.entries(SPECIES).map(([k, s]) => `${s.emoji} *${k}* — ${formatNumber(s.price)} koin`).join('\n');
}

async function cmdPet(sock, msg) {
    const jid = who(msg);
    const row = q.get.get(jid);
    if (!row) return send(sock, msg, `🐾 Kamu belum punya peliharaan.\n\n${shop()}\n\nAdopsi: *.adopt [jenis] [nama]*\nContoh: .adopt kucing Mochi`);
    const p = current(row);
    persist(p);
    const s = SPECIES[p.species];
    const lv = petLevel(p.xp);
    const train = Date.now() - p.last_train;
    await send(sock, msg,
        `${s.emoji} *${p.name}* (${p.species})\n\n`
        + `⭐ Level: *${lv}*  •  XP: ${formatNumber(p.xp)}\n`
        + `🍖 Kenyang : ${bar(p.satiety)} ${Math.round(p.satiety)}%\n`
        + `💖 Senang  : ${bar(p.happiness)} ${Math.round(p.happiness)}%\n`
        + `🏋️ Latihan : ${train >= TRAIN_COOLDOWN_MS ? 'siap' : `tunggu ${formatDuration(TRAIN_COOLDOWN_MS - train)}`}\n`
        + `💰 Harga jual: *${formatNumber(sellPrice(p))}* koin\n\n`
        + `*.feed* (${FEED_COST} koin) • *.train* • *.petjual*`);
}

async function cmdAdopt(sock, msg, args) {
    const jid = who(msg);
    if (q.get.get(jid)) return send(sock, msg, '❌ Kamu sudah punya peliharaan. Jual dulu dengan *.petjual* kalau mau ganti.');
    const kind = (args[0] || '').toLowerCase();
    const s = SPECIES[kind];
    if (!s) return send(sock, msg, `❌ Format: *.adopt [jenis] [nama]*\n\n${shop()}`);
    const name = args.slice(1).join(' ').replace(/[@*_~`]/g, '').trim().slice(0, 20) || kind[0].toUpperCase() + kind.slice(1);
    if (!economy.subBalance(jid, s.price)) return send(sock, msg, `❌ Saldo tidak cukup. ${kind} harganya ${formatNumber(s.price)} koin.`);
    q.insert.run(jid, kind, name, Date.now());
    await send(sock, msg, `🎉 Kamu mengadopsi ${s.emoji} *${name}*!\nRawat dengan *.feed* dan latih dengan *.train* supaya harga jualnya naik.`);
}

async function cmdFeed(sock, msg) {
    const jid = who(msg);
    const row = q.get.get(jid);
    if (!row) return send(sock, msg, '❌ Kamu belum punya peliharaan. Lihat *.pet*.');
    const p = current(row);
    if (p.satiety >= 90) return send(sock, msg, `😋 *${p.name}* masih kenyang.`);
    if (!economy.subBalance(jid, FEED_COST)) return send(sock, msg, `❌ Makanan butuh ${FEED_COST} koin.`);
    p.satiety = clamp(p.satiety + 40);
    p.happiness = clamp(p.happiness + 5);
    persist(p);
    await send(sock, msg, `🍖 *${p.name}* makan dengan lahap!\n🍖 Kenyang: ${Math.round(p.satiety)}%  💖 Senang: ${Math.round(p.happiness)}%`);
}

async function cmdTrain(sock, msg) {
    const jid = who(msg);
    const row = q.get.get(jid);
    if (!row) return send(sock, msg, '❌ Kamu belum punya peliharaan. Lihat *.pet*.');
    const p = current(row);
    const wait = TRAIN_COOLDOWN_MS - (Date.now() - p.last_train);
    if (wait > 0) return send(sock, msg, `⏳ *${p.name}* masih capek. Tunggu *${formatDuration(wait)}*.`);
    if (p.satiety < 20) return send(sock, msg, `🍖 *${p.name}* terlalu lapar untuk berlatih. Beri makan dulu dengan *.feed*.`);

    const before = petLevel(p.xp);
    const gain = Math.round(randomBetween(20, 40) * (p.happiness >= 50 ? 1.5 : 1));
    p.xp += gain;
    p.satiety = clamp(p.satiety - 15);
    p.happiness = clamp(p.happiness + 3);
    p.last_train = Date.now();
    persist(p);
    const after = petLevel(p.xp);
    await send(sock, msg, `🏋️ *${p.name}* berlatih keras! +${gain} XP`
        + (after > before ? `\n🎉 Naik ke *Level ${after}*! Harga jual sekarang ${formatNumber(sellPrice(p))} koin.` : ''));
}

async function cmdPetSell(sock, msg, args) {
    const jid = who(msg);
    const row = q.get.get(jid);
    if (!row) return send(sock, msg, '❌ Kamu belum punya peliharaan.');
    const p = current(row);
    const price = sellPrice(p);
    if ((args[0] || '').toLowerCase() !== 'ya') {
        return send(sock, msg, `⚠️ Jual *${p.name}* (Level ${petLevel(p.xp)}) seharga *${formatNumber(price)}* koin?\nKetik *.petjual ya* untuk melanjutkan. Tindakan ini tidak bisa dibatalkan.`);
    }
    // Hapus dulu; kalau baris sudah hilang (perintah ganda), jangan bayar dua kali
    if (q.del.run(jid).changes !== 1) return;
    economy.addBalance(jid, price);
    await send(sock, msg, `💸 *${p.name}* terjual! Kamu menerima *${formatNumber(price)}* koin.`);
}

// ---- dipakai pertarungan pet (.pvp) ----
function fighter(jid) {
    const row = q.get.get(normalizeJid(jid));
    if (!row) return null;
    const p = current(row);
    return { ...p, level: petLevel(p.xp), emoji: SPECIES[p.species].emoji };
}
function afterFight(jid, { xp = 0, satiety = 0, happiness = 0 }) {
    const row = q.get.get(normalizeJid(jid));
    if (!row) return;
    const p = current(row);
    p.xp += xp;
    p.satiety = clamp(p.satiety + satiety);
    p.happiness = clamp(p.happiness + happiness);
    persist(p);
}

module.exports = { fighter, afterFight, cmdPet, cmdAdopt, cmdFeed, cmdTrain, cmdPetSell, SPECIES, petLevel, sellPrice };
