// Hewan peliharaan: diadopsi, diberi makan, dilatih, lalu dijual (koin virtual)
const { db } = require('./db');
const economy = require('./economy');
const quest = require('./quest');
const { normalizeJid, jidToNumber, formatNumber, formatDuration, randomBetween } = require('./helpers');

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
    await quest.track(sock, msg, 'train'); // quest "peliharaan" bisa dipenuhi lewat adopsi (pemain tanpa pet tidak buntu)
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
    await quest.track(sock, msg, 'train');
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

// ---------- PvP: adu peliharaan ----------
const PVP_COOLDOWN_MS = 5 * 60_000;
const PVP_DEFEND_MS = 3 * 60_000;
const PVP_MIN_SATIETY = 30;
const PVP_COST = 15;
const PVP_COINS = 500;
const SPECIES_POWER = { burung: 3, kelinci: 4, kucing: 6, anjing: 8, naga: 25 };
const attackAt = new Map(); // penantang -> waktu
const defendAt = new Map(); // yang ditantang -> waktu
setInterval(() => { const now = Date.now(); for (const m of [attackAt, defendAt]) for (const [k, t] of m) if (now - t > PVP_COOLDOWN_MS) m.delete(k); }, 60_000).unref();

const power = (p) => petLevel(p.xp) * 10 + p.satiety * 0.3 + p.happiness * 0.2 + SPECIES_POWER[p.species];

async function cmdPvp(sock, msg, args, ctx, botConfig, rng = Math.random) {
    const from = msg.key.remoteJid;
    const me = who(msg);
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const targetRaw = info?.mentionedJid?.[0] || info?.participant;
    const foe = normalizeJid(targetRaw);
    const say = (text, mentions = []) => sock.sendMessage(from, { text, mentions });
    if (!foe) return say('❌ Format: *.pvp @user* (atau reply pesan lawan). Kalian berdua harus punya peliharaan.');
    if (foe === me) return say('❌ Tidak bisa mengadu peliharaan dengan dirimu sendiri.');

    const a = q.get.get(me), b = q.get.get(foe);
    if (!a) return say('❌ Kamu belum punya peliharaan. Lihat *.pet*.');
    if (!b) return say(`❌ @${jidToNumber(foe)} belum punya peliharaan.`, [targetRaw]);
    const now = Date.now();
    const wait = PVP_COOLDOWN_MS - (now - (attackAt.get(me) || 0));
    if (wait > 0) return say(`⏳ *${a.name}* masih lelah. Tunggu *${formatDuration(wait)}* lagi.`);
    if (now - (defendAt.get(foe) || 0) < PVP_DEFEND_MS) return say(`🛡️ Peliharaan @${jidToNumber(foe)} baru saja bertarung. Beri waktu istirahat.`, [targetRaw]);

    const pa = current(a), pb = current(b);
    if (pa.satiety < PVP_MIN_SATIETY) return say(`🍖 *${pa.name}* terlalu lapar untuk bertarung (butuh kenyang ≥ ${PVP_MIN_SATIETY}%). Beri makan dengan *.feed*.`);
    if (pb.satiety < PVP_MIN_SATIETY) return say(`🍖 *${pb.name}* milik @${jidToNumber(foe)} terlalu lapar untuk bertarung.`, [targetRaw]);

    attackAt.set(me, now);
    defendAt.set(foe, now);
    const roll = (p) => power(p) * (0.8 + rng() * 0.4);
    const ra = roll(pa), rb = roll(pb);
    const aWins = ra > rb;
    const [win, lose, winJid, loseJid] = aWins ? [pa, pb, me, foe] : [pb, pa, foe, me];
    win.xp += 30; lose.xp += 10;
    for (const p of [pa, pb]) { p.satiety = clamp(p.satiety - PVP_COST); p.happiness = clamp(p.happiness + (p === win ? 5 : -5)); persist(p); }
    economy.addBalance(winJid, PVP_COINS);

    const line = (p, jid, r) => `${SPECIES[p.species].emoji} *${p.name}* (Lv ${petLevel(p.xp - (p === win ? 30 : 10))}, @${jidToNumber(jid)}) — kekuatan ${Math.round(r)}`;
    await say(`⚔️ *PET BATTLE*

${line(pa, me, ra)}
   vs
${line(pb, foe, rb)}

🏆 Pemenang: *${win.name}* milik @${jidToNumber(winJid)}!
+30 XP & +${PVP_COINS} koin untuk pemenang, +10 XP untuk yang kalah.
_Kekuatan dipengaruhi level, kenyang, senang, dan jenis hewan._`, [targetRaw, me]);
}

module.exports = { cmdPvp, power, cmdPet, cmdAdopt, cmdFeed, cmdTrain, cmdPetSell, SPECIES, petLevel, sellPrice };
