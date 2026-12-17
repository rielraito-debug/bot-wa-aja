// Tes minigame dungeon pada database sementara. Jalankan: npm run test:dungeon
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dungeon-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const dg = require('../lib/dungeon');
const items = require('../lib/items');
const { GAMES } = require('../lib/minigame');

const jid = '111@s.whatsapp.net';
const setPlayer = (patch) => {
    db.prepare('INSERT OR IGNORE INTO dungeon_players (user_jid) VALUES (?)').run(jid);
    for (const [k, v] of Object.entries(patch)) db.prepare(`UPDATE dungeon_players SET ${k}=? WHERE user_jid=?`).run(v, jid);
};
const player = () => db.prepare('SELECT * FROM dungeon_players WHERE user_jid=?').get(jid);
const hunt = (boss = false, rng = () => 0) => { stmts.delCooldown.run(jid, 'dungeon'); return dg.huntTx(jid, Date.now(), rng, boss); };
const bal = () => stmts.getEconomy.get(jid).balance;

// 1. id item unik di seluruh katalog
const ids = [...items.SHOP_ITEMS.map((i) => i.id), ...Object.values(GAMES).flatMap((g) => g.items.map((i) => i.id)), ...dg.DROP_ITEMS.map((i) => i.id)];
assert.strictEqual(new Set(ids).size, ids.length, 'ada id item ganda');
// semua drop di tabel monster harus ada di DROP_ITEMS
for (const z of dg.ZONES) for (const m of [...z.monsters, z.boss]) for (const d of m.drops) assert(dg.DROP_ITEMS.some((i) => i.id === d.id), `drop tak dikenal: ${d.id}`);
// item drop dikenali .inventory/.jual
assert.strictEqual(items.getItemMeta('tanduk_raja_iblis').tier, 'mythic');
assert.strictEqual(items.getItemMeta('taring_goblin').tier, 'uncommon');

// 2. menang: koin, XP, drop, cooldown
setPlayer({ level: 10 });
let r = hunt(false, () => 0);
assert.strictEqual(r.win, true);
assert(bal() >= 25 && player().total_kills === 1 && player().kills === 1);
assert(stmts.getItem.get(jid, 'taring_goblin').quantity >= 1, 'drop masuk inventory');
assert.strictEqual(dg.huntTx(jid, Date.now(), () => 0).status, 'cooldown');

// 2b. cooldown dungeon 30 menit dan bonus drop Rare berdasarkan zona
assert.strictEqual(dg.COOLDOWN_MS, 30 * 60 * 1000);
const rareBossDrop = dg.ZONES[0].boss.drops.find((x) => x.id === 'permata_goblin');
assert.strictEqual(dg.dropChance(rareBossDrop, 1), Math.min(1, rareBossDrop.chance * 1.2));
assert.strictEqual(dg.dropChance(rareBossDrop, 3), Math.min(1, rareBossDrop.chance * 1.2));
assert.strictEqual(dg.dropChance(rareBossDrop, 4), Math.min(1, rareBossDrop.chance * 1.1));
assert.strictEqual(dg.dropChance(rareBossDrop, 5), Math.min(1, rareBossDrop.chance * 1.1));
const rareMonsterDrop = dg.ZONES[1].monsters[0].drops.find((x) => x.id === 'kapak_orc');
assert.strictEqual(dg.dropChance(rareMonsterDrop, 2), Math.min(1, rareMonsterDrop.chance * 1.2));
const nonRareDrop = dg.ZONES[0].monsters[0].drops[0];
assert.strictEqual(dg.dropChance(nonRareDrop, 1), nonRareDrop.chance);
assert.strictEqual(dg.dropChance(nonRareDrop, 5), nonRareDrop.chance);

// 3. bos ditolak sebelum 5 kemenangan, tidak memakai cooldown
stmts.delCooldown.run(jid, 'dungeon');
assert.strictEqual(dg.huntTx(jid, Date.now(), () => 0, true).status, 'noboss');
assert.strictEqual(stmts.getCooldown.get(jid, 'dungeon'), undefined);

// 4. kills dibatasi 5; bos menang -> zona 2 terbuka, drop wajib, koin x4
for (let i = 0; i < 6; i++) hunt(false, () => 0);
assert.strictEqual(player().kills, dg.KILLS_FOR_BOSS);
const before = bal();
r = hunt(true, () => 0);
assert(r.win && r.isBoss);
assert.strictEqual(player().unlocked, 2); assert.strictEqual(player().zone, 2); assert.strictEqual(player().kills, 0);
assert(stmts.getItem.get(jid, 'mahkota_goblin').quantity === 1);
assert(bal() - before >= 25 * 4);
assert.strictEqual(player().boss_kills, 1);

// 5. kalah: penalti koin dibatasi saldo, tidak ada hadiah/drop
setPlayer({ level: 1 });
let b0 = bal();
r = hunt(false, () => 0.5);
assert.strictEqual(r.win, false);
assert.strictEqual(r.penalty, Math.min(b0, 60));
assert.strictEqual(bal(), b0 - r.penalty);
assert.strictEqual(player().deaths, 1);
db.prepare('UPDATE economy SET balance=0 WHERE user_jid=?').run(jid);
r = hunt(false, () => 0.5);
assert.strictEqual(r.penalty, 0); assert.strictEqual(bal(), 0);

// 6. level up beruntun
setPlayer({ level: 1, xp: 0, zone: 1, unlocked: 1, kills: 0 });
db.prepare('UPDATE dungeon_players SET xp=? WHERE user_jid=?').run(0, jid);
r = hunt(false, () => 0);
assert(r.win && r.xp > 0 && player().xp + player().level > 1, 'xp bertambah');
setPlayer({ level: 59, xp: dg.xpNeeded(59) - 1 });
setPlayer({ zone: 5, unlocked: 5 });
r = hunt(false, () => 0);
assert.strictEqual(player().level, dg.MAX_LEVEL);
assert.strictEqual(player().xp, 0, 'xp di level maksimum ditahan 0');

// 7. zona terakhir: bos Raja Iblis bisa diulang, tidak membuka zona lain
setPlayer({ level: 60, zone: 5, unlocked: 5, kills: dg.KILLS_FOR_BOSS });
r = hunt(true, () => 0);
assert(r.win && r.isBoss && r.newZone === null);
assert(stmts.getItem.get(jid, 'tanduk_raja_iblis').quantity >= 1);
assert.strictEqual(player().unlocked, 5); assert.strictEqual(player().kills, 0);

// 8. farming di zona bawah tidak menambah kills dan bos tidak bisa ditantang
setPlayer({ level: 60, zone: 1, unlocked: 5, kills: 3 });
hunt(false, () => 0);
assert.strictEqual(player().kills, 3);
stmts.delCooldown.run(jid, 'dungeon');
assert.strictEqual(dg.huntTx(jid, Date.now(), () => 0, true).status, 'noboss');

// 9. XP mengecil jika terlalu kuat dibanding zona
assert.strictEqual(dg.xpFactor(1, dg.ZONES[0]), 1);
assert(dg.xpFactor(20, dg.ZONES[0]) < 0.5);
assert.strictEqual(dg.xpFactor(60, dg.ZONES[0]), 0.1);

// 10. perintah lewat sock palsu
(async () => {
    const out = [];
    const sock = { sendMessage: async (_, m) => out.push(m.text) };
    const msg = { key: { remoteJid: 'g@g.us', participant: jid } };
    setPlayer({ level: 5, zone: 1, unlocked: 1, kills: 0 });
    stmts.delCooldown.run(jid, 'dungeon');
    await dg.cmdDungeon(sock, msg, []);
    assert(out[0].includes('DUNGEON'));
    await dg.cmdDungeon(sock, msg, []);
    assert(out[1].includes('Tunggu'));
    await dg.cmdDungeon(sock, msg, ['bos']);
    assert(out[2].includes('Bos belum bisa') || out[2].includes('Tunggu'));
    await dg.cmdDungeon(sock, msg, ['status']);
    assert(out[3].includes('STATUS DUNGEON'));
    await dg.cmdDungeon(sock, msg, ['zona']);
    assert(out[4].includes('Raja Iblis'));
    await dg.cmdDungeon(sock, msg, ['zona', '3']);
    assert(out[5].includes('belum terbuka'));
    await dg.cmdDungeon(sock, msg, ['zona', '1']);
    assert(out[6].includes('Gua Goblin'));
    await dg.cmdDungeon(sock, msg, ['zona', 'x']);
    assert(out[7].includes('tidak valid'));
    // 11. latihan pemain: XP 50-100, cooldown 10 menit, dan level maksimum
    stmts.delCooldown.run(jid, 'latihan');
    setPlayer({ level: 1, xp: 0 });
    const trainingNow = Date.now();
    let training = dg.trainingTx(jid, trainingNow, () => 0);
    assert.strictEqual(training.status, 'done');
    assert.strictEqual(training.gain, 50);
    assert.strictEqual(stmts.getCooldown.get(jid, 'latihan').expires_at, trainingNow + 30 * 60 * 1000);
    assert.strictEqual(dg.trainingTx(jid, trainingNow + 29 * 60 * 1000, () => 1).status, 'cooldown');
    assert.strictEqual(dg.trainingTx(jid, trainingNow + 30 * 60 * 1000, () => 1).status, 'done');
    stmts.delCooldown.run(jid, 'latihan');
    setPlayer({ level: dg.MAX_LEVEL, xp: 0 });
    assert.strictEqual(dg.trainingTx(jid, Date.now(), () => 0).status, 'max');

    // 12. pet menjadi pendamping, menambah serangan, dan mendapat 25 XP saat menang
    require('../lib/pet'); // membuat tabel pets pada database tes
    db.prepare('INSERT OR REPLACE INTO pets (user_jid, species, name, xp, satiety, happiness, updated_at) VALUES (?, ?, ?, ?, 80, 80, ?)')
        .run(jid, 'anjing', 'Buddy', 0, Date.now());
    setPlayer({ level: 60, zone: 1, unlocked: 1, kills: 0 });
    stmts.delCooldown.run(jid, 'dungeon');
    const petHunt = dg.huntTx(jid, Date.now(), () => 0, false);
    assert.strictEqual(petHunt.win, true);
    assert(petHunt.companion && petHunt.companion.atk > 0, 'pet ikut bertarung');
    assert.strictEqual(petHunt.petXp, 25);
    assert.strictEqual(db.prepare('SELECT xp FROM pets WHERE user_jid=?').get(jid).xp, 25);

    console.log('✅ Semua tes dungeon lolos');
    console.log('\n--- contoh output berburu ---\n' + out[0]);
})().catch((e) => { console.error(e); process.exit(1); });
