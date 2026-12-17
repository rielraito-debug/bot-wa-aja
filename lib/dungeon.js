// Minigame dungeon: berburu monster dari Gua Goblin sampai Istana Iblis (Raja Iblis).
//
// Alur: tiap .dungeon = satu pertarungan otomatis (cooldown). Menang -> XP, koin, dan drop item
// dari monster. Setelah KILLS_FOR_BOSS kemenangan di zona terdepan, pemain boleh menantang BOS zona
// itu lewat .dungeon bos (opsional, supaya pemain yang belum kuat bisa terus farming dulu).
// Bos kalah -> zona berikutnya terbuka. Kalah -> kehilangan sedikit koin.
// Semua angka keseimbangan ada di bagian KONFIGURASI di bawah supaya gampang diatur.

const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const items = require('./items');

// ============================================================
// KONFIGURASI
// ============================================================
const COOLDOWN_MS = 30 * 60 * 1000;
const KILLS_FOR_BOSS = 5; // kemenangan di zona terdepan sebelum bos muncul
const MAX_LEVEL = 60;
const BOSS_COIN_MULT = 4;
const BOSS_XP_MULT = 5;
const MAX_ROUNDS = 40;

const xpNeeded = (level) => 60 + level * 40;
// XP mengecil kalau pemain jauh lebih kuat dari zonanya (supaya tidak betah farming zona 1 terus)
const xpFactor = (level, zone) => Math.max(0.1, 1 - Math.max(0, level - zone.lvl - 3) * 0.1);
const playerStats = (level) => ({ hp: 90 + level * 22, atk: 9 + level * 3 });

// `lvl` = level yang disarankan di zona itu. Statistik monster = statistik pemain di level `lvl`
// dikali `power` monster, jadi monster biasa (power < 1) bisa dikalahkan pemain yang selevel zona
// dan bos (power > 1) menuntut pemain yang lebih kuat dari level zona.
const ZONES = [
    {
        name: 'Gua Goblin', emoji: '🕳️', lvl: 1, xp: 18, coins: [25, 70], penalty: 20,
        monsters: [
            { name: '👺 Goblin', power: 0.6, drops: [{ id: 'taring_goblin', chance: 0.6 }, { id: 'belati_karat', chance: 0.2 }] },
            { name: '🏹 Goblin Pemanah', power: 0.7, drops: [{ id: 'busur_retak', chance: 0.4 }, { id: 'taring_goblin', chance: 0.3 }] },
            { name: '🧙 Goblin Shaman', power: 0.8, drops: [{ id: 'tongkat_shaman', chance: 0.3 }, { id: 'taring_goblin', chance: 0.3 }] },
        ],
        boss: { name: '👑 Raja Goblin', power: 1.2, drops: [{ id: 'mahkota_goblin', chance: 1 }, { id: 'permata_goblin', chance: 0.12 }] },
    },
    {
        name: 'Hutan Orc', emoji: '🌲', lvl: 5, xp: 45, coins: [80, 200], penalty: 60,
        monsters: [
            { name: '🪓 Orc Pemburu', power: 0.7, drops: [{ id: 'taring_orc', chance: 0.6 }, { id: 'kapak_orc', chance: 0.2 }] },
            { name: '💢 Orc Berserker', power: 0.85, drops: [{ id: 'kapak_orc', chance: 0.3 }, { id: 'taring_orc', chance: 0.3 }] },
            { name: '🧌 Troll Hutan', power: 0.95, drops: [{ id: 'kulit_troll', chance: 0.4 }, { id: 'taring_orc', chance: 0.2 }] },
        ],
        boss: { name: '⚔️ Panglima Orc', power: 1.2, drops: [{ id: 'panji_perang_orc', chance: 1 }, { id: 'kapak_panglima', chance: 0.1 }] },
    },
    {
        name: 'Katakombe Undead', emoji: '⚰️', lvl: 11, xp: 100, coins: [200, 450], penalty: 150,
        monsters: [
            { name: '💀 Kerangka Prajurit', power: 0.7, drops: [{ id: 'tulang_kuno', chance: 0.6 }, { id: 'perisai_retak', chance: 0.2 }] },
            { name: '🧟 Ghoul', power: 0.85, drops: [{ id: 'cakar_ghoul', chance: 0.4 }, { id: 'tulang_kuno', chance: 0.3 }] },
            { name: '👻 Wraith', power: 0.95, drops: [{ id: 'jiwa_wraith', chance: 0.3 }, { id: 'tulang_kuno', chance: 0.2 }] },
        ],
        boss: { name: '🧛 Lich Agung', power: 1.2, drops: [{ id: 'tongkat_lich', chance: 1 }, { id: 'filakteri_lich', chance: 0.08 }] },
    },
    {
        name: 'Sarang Naga', emoji: '🌋', lvl: 20, xp: 190, coins: [450, 1000], penalty: 400,
        monsters: [
            { name: '🦎 Wyvern', power: 0.7, drops: [{ id: 'sisik_wyvern', chance: 0.6 }, { id: 'taring_drake', chance: 0.15 }] },
            { name: '🔥 Drake Api', power: 0.85, drops: [{ id: 'taring_drake', chance: 0.35 }, { id: 'sisik_wyvern', chance: 0.3 }] },
            { name: '🐍 Naga Muda', power: 0.95, drops: [{ id: 'telur_naga', chance: 0.08 }, { id: 'sisik_wyvern', chance: 0.3 }] },
        ],
        boss: { name: '🐉 Naga Purba', power: 1.2, drops: [{ id: 'sisik_naga_purba', chance: 1 }, { id: 'mutiara_naga', chance: 0.1 }] },
    },
    {
        name: 'Istana Iblis', emoji: '🏰', lvl: 32, xp: 330, coins: [1000, 2400], penalty: 1000,
        monsters: [
            { name: '👿 Imp', power: 0.7, drops: [{ id: 'tanduk_imp', chance: 0.6 }, { id: 'pedang_neraka', chance: 0.12 }] },
            { name: '😈 Iblis Bertanduk', power: 0.85, drops: [{ id: 'pedang_neraka', chance: 0.2 }, { id: 'tanduk_imp', chance: 0.3 }] },
            { name: '🛡️ Ksatria Neraka', power: 0.95, drops: [{ id: 'zirah_neraka', chance: 0.2 }, { id: 'tanduk_imp', chance: 0.3 }] },
        ],
        boss: { name: '👹 Raja Iblis', power: 1.2, drops: [{ id: 'segel_raja_iblis', chance: 1 }, { id: 'tanduk_raja_iblis', chance: 0.1 }, { id: 'mahkota_raja_iblis', chance: 0.02 }] },
    },
];

// Item drop. `value` = harga jual (.jual) dan menentukan badge tier di .inventory.
// id harus unik secara global (tidak boleh sama dengan item shop / minigame lain).
const DROP_ITEMS = [
    // Gua Goblin
    { id: 'taring_goblin', name: '🦷 Taring Goblin', value: 250 },
    { id: 'belati_karat', name: '🗡️ Belati Karat', value: 400 },
    { id: 'busur_retak', name: '🏹 Busur Retak', value: 300 },
    { id: 'tongkat_shaman', name: '🪄 Tongkat Shaman', value: 350 },
    { id: 'mahkota_goblin', name: '👑 Mahkota Raja Goblin', value: 1000 },
    { id: 'permata_goblin', name: '💚 Permata Goblin', value: 1700 },
    // Hutan Orc
    { id: 'taring_orc', name: '🦴 Taring Orc', value: 600 },
    { id: 'kapak_orc', name: '🪓 Kapak Orc', value: 900 },
    { id: 'kulit_troll', name: '🟫 Kulit Troll', value: 700 },
    { id: 'panji_perang_orc', name: '🚩 Panji Perang Orc', value: 2000 },
    { id: 'kapak_panglima', name: '🪓 Kapak Panglima Orc', value: 3000 },
    // Katakombe Undead
    { id: 'tulang_kuno', name: '🦴 Tulang Kuno', value: 1200 },
    { id: 'perisai_retak', name: '🛡️ Perisai Retak', value: 1500 },
    { id: 'cakar_ghoul', name: '🩸 Cakar Ghoul', value: 1350 },
    { id: 'jiwa_wraith', name: '👻 Jiwa Wraith', value: 1450 },
    { id: 'tongkat_lich', name: '🔮 Tongkat Lich', value: 3500 },
    { id: 'filakteri_lich', name: '🧿 Filakteri Lich', value: 4800 },
    // Sarang Naga
    { id: 'sisik_wyvern', name: '🐲 Sisik Wyvern', value: 5000 },
    { id: 'taring_drake', name: '🔥 Taring Drake', value: 5100 },
    { id: 'telur_naga', name: '🥚 Telur Naga', value: 5500 },
    { id: 'sisik_naga_purba', name: '🐉 Sisik Naga Purba', value: 9500 },
    { id: 'mutiara_naga', name: '🔮 Mutiara Naga', value: 15000 },
    // Istana Iblis
    { id: 'tanduk_imp', name: '🔥 Tanduk Imp', value: 14000 },
    { id: 'pedang_neraka', name: '🗡️ Pedang Neraka', value: 14500 },
    { id: 'zirah_neraka', name: '🛡️ Zirah Neraka', value: 15000 },
    { id: 'segel_raja_iblis', name: '🔱 Segel Raja Iblis', value: 17000 },
    { id: 'tanduk_raja_iblis', name: '😈 Tanduk Raja Iblis', value: 70000 },
    { id: 'mahkota_raja_iblis', name: '👑 Mahkota Raja Iblis', value: 500000 },
];
const DROP_MAP = new Map(DROP_ITEMS.map((i) => [i.id, i]));

// ============================================================
// PERTARUNGAN (fungsi murni, rng bisa disuntik untuk tes)
// ============================================================
function monsterStats(zone, monster) {
    const ref = playerStats(zone.lvl);
    return { hp: Math.round(ref.hp * monster.power), atk: Math.max(1, Math.round(ref.atk * monster.power)) };
}

// Pemain menyerang duluan, bergantian; damage tiap pukulan acak 70%-130%, 10% peluang critical (x1.6).
function simulateBattle(player, monster, rng = Math.random, petAtk = 0) {
    let ph = player.hp;
    let mh = monster.hp;
    const hit = (atk) => Math.max(1, Math.round(atk * (0.7 + rng() * 0.6) * (rng() < 0.1 ? 1.6 : 1)));
    let rounds = 0;
    while (ph > 0 && mh > 0 && rounds < MAX_ROUNDS) {
        rounds++;
        mh -= hit(player.atk) + (petAtk > 0 ? hit(petAtk) : 0);
        if (mh <= 0) break;
        ph -= hit(monster.atk);
    }
    return { win: mh <= 0 && ph > 0, rounds, playerHp: Math.max(0, ph), playerMaxHp: player.hp, monsterHp: Math.max(0, mh), monsterMaxHp: monster.hp };
}

function randInt(min, max, rng = Math.random) {
    return Math.floor(min + rng() * (max - min + 1));
}

function pickMonster(zone, rng = Math.random) {
    return zone.monsters[Math.floor(rng() * zone.monsters.length)];
}

function dropChance(drop, zoneNumber) {
    const item = DROP_MAP.get(drop.id);
    const tier = item ? items.tierForValue(item.value) : 'common';
    // Bonus peluang relatif khusus tier Rare: zona 1-3 +20%, zona 4-5 +10%.
    const multiplier = tier === 'rare' ? (zoneNumber <= 3 ? 1.2 : 1.1) : 1;
    return Math.min(1, drop.chance * multiplier);
}

function rollDrops(monster, rng = Math.random, zoneNumber = 1) {
    const out = [];
    for (const d of monster.drops) {
        if (rng() < dropChance(d, zoneNumber)) out.push({ item: DROP_MAP.get(d.id), qty: 1 });
    }
    return out;
}

// ============================================================
// DATABASE
// ============================================================
db.exec(`
CREATE TABLE IF NOT EXISTS dungeon_players (
    user_jid TEXT PRIMARY KEY,
    level INTEGER NOT NULL DEFAULT 1,
    xp INTEGER NOT NULL DEFAULT 0,
    zone INTEGER NOT NULL DEFAULT 1,
    unlocked INTEGER NOT NULL DEFAULT 1,
    kills INTEGER NOT NULL DEFAULT 0,
    total_kills INTEGER NOT NULL DEFAULT 0,
    boss_kills INTEGER NOT NULL DEFAULT 0,
    deaths INTEGER NOT NULL DEFAULT 0
);
`);

const getPlayerStmt = db.prepare('SELECT * FROM dungeon_players WHERE user_jid=?');
const createPlayerStmt = db.prepare('INSERT OR IGNORE INTO dungeon_players (user_jid) VALUES (?)');
const savePlayerStmt = db.prepare(`
    UPDATE dungeon_players SET level=@level, xp=@xp, zone=@zone, unlocked=@unlocked, kills=@kills,
        total_kills=@total_kills, boss_kills=@boss_kills, deaths=@deaths WHERE user_jid=@user_jid
`);

function loadPlayer(jid) {
    createPlayerStmt.run(jid);
    return getPlayerStmt.get(jid);
}

// Satu pertarungan = satu transaksi: cek cooldown, hitung hasil, beri hadiah/penalti, simpan progres.
const huntTx = db.transaction((jid, now, rng, wantBoss = false) => {
    const cd = stmts.getCooldown.get(jid, 'dungeon');
    if (cd && cd.expires_at > now) return { status: 'cooldown', wait: cd.expires_at - now };

    stmts.createEconomy.run(jid);
    const p = loadPlayer(jid);
    const zone = ZONES[p.zone - 1];
    const bossReady = p.zone === p.unlocked && p.kills >= KILLS_FOR_BOSS;
    if (wantBoss && !bossReady) return { status: 'noboss', player: p };
    const isBoss = wantBoss;
    const monster = isBoss ? zone.boss : pickMonster(zone, rng);
    let companion = null;
    try { companion = db.prepare('SELECT * FROM pets WHERE user_jid=?').get(jid) || null; } catch {}
    const speciesPower = { burung: 2, kelinci: 3, kucing: 4, anjing: 5, naga: 10 };
    const companionLevel = companion ? 1 + Math.floor(Math.sqrt(companion.xp / 25)) : 0;
    const companionAtk = companion ? companionLevel * 2 + (speciesPower[companion.species] || 2) : 0;
    const battle = simulateBattle(playerStats(p.level), monsterStats(zone, monster), rng, companionAtk);

    stmts.setCooldown.run(jid, 'dungeon', now + COOLDOWN_MS);
    const res = { status: 'done', zone, monster, isBoss, battle, win: battle.win, levelUps: 0, newZone: null, companion: companion ? { name: companion.name, level: companionLevel, atk: companionAtk } : null, petXp: 0 };

    if (!battle.win) {
        const e = stmts.getEconomy.get(jid);
        res.penalty = Math.min(e.balance, zone.penalty);
        if (res.penalty > 0) stmts.subBalance.run(res.penalty, res.penalty, jid);
        p.deaths++;
    } else {
        const mult = isBoss ? BOSS_COIN_MULT : 1;
        res.coins = randInt(zone.coins[0], zone.coins[1], rng) * mult;
        res.xp = Math.max(1, Math.round(zone.xp * monster.power * (isBoss ? BOSS_XP_MULT : 1) * xpFactor(p.level, zone)));
        res.drops = rollDrops(monster, rng, p.zone);
        if (companion) {
            res.petXp = 25;
            db.prepare('UPDATE pets SET xp=xp+?, updated_at=? WHERE user_jid=?').run(res.petXp, now, jid);
        }

        stmts.addBalance.run(res.coins, res.coins, jid);
        for (const d of res.drops) stmts.addItem.run(jid, d.item.id, d.qty);

        p.total_kills++;
        if (p.level < MAX_LEVEL) {
            p.xp += res.xp;
            while (p.level < MAX_LEVEL && p.xp >= xpNeeded(p.level)) {
                p.xp -= xpNeeded(p.level);
                p.level++;
                res.levelUps++;
            }
            if (p.level >= MAX_LEVEL) p.xp = 0;
        }

        if (isBoss) {
            p.boss_kills++;
            p.kills = 0;
            if (p.unlocked < ZONES.length) {
                p.unlocked++;
                p.zone = p.unlocked;
                res.newZone = ZONES[p.zone - 1];
            }
        } else if (p.zone === p.unlocked) {
            p.kills = Math.min(KILLS_FOR_BOSS, p.kills + 1);
        }
    }

    savePlayerStmt.run(p);
    res.player = p;
    res.balance = stmts.getEconomy.get(jid).balance;
    return res;
});


const TRAINING_COOLDOWN_MS = 30 * 60 * 1000;
function trainingTx(jid, now, rng = Math.random) {
    const cd = stmts.getCooldown.get(jid, 'latihan');
    if (cd && cd.expires_at > now) return { status: 'cooldown', wait: cd.expires_at - now };
    const p = loadPlayer(jid);
    if (p.level >= MAX_LEVEL) return { status: 'max', player: p };
    const gain = 50 + Math.floor(rng() * 51);
    p.xp += gain;
    let levelUps = 0;
    while (p.level < MAX_LEVEL && p.xp >= xpNeeded(p.level)) { p.xp -= xpNeeded(p.level); p.level++; levelUps++; }
    if (p.level >= MAX_LEVEL) p.xp = 0;
    savePlayerStmt.run(p);
    stmts.setCooldown.run(jid, 'latihan', now + TRAINING_COOLDOWN_MS);
    return { status: 'done', gain, levelUps, player: p };
}

async function cmdLatihan(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const r = trainingTx(jid, Date.now());
    if (r.status === 'cooldown') return sock.sendMessage(from, { text: '⏳ Kamu masih berlatih. Tunggu *' + formatDuration(r.wait) + '* lagi.' });
    if (r.status === 'max') return sock.sendMessage(from, { text: '🏆 Level dungeon kamu sudah maksimal (Lv ' + MAX_LEVEL + ').' });
    const p = r.player;
    const text = '🏋️ *LATIHAN PEMAIN*\n\n✨ XP dungeon: *+' + r.gain + '*' + (r.levelUps ? '\n🎉 LEVEL UP ' + r.levelUps + 'x! Sekarang Lv *' + p.level + '*' : '') + '\n📊 Level: *' + p.level + '*' + (p.level < MAX_LEVEL ? ' • XP ' + p.xp + '/' + xpNeeded(p.level) : ' (MAX)') + '\n⏳ Cooldown: 30 menit';
    await sock.sendMessage(from, { text, mentions: [sender] });
    await require('./quest').track(sock, msg, 'train');
}

// ============================================================
// TAMPILAN
// ============================================================
function bar(cur, max, size = 10) {
    const filled = max > 0 ? Math.max(0, Math.min(size, Math.round((cur / max) * size))) : 0;
    return '█'.repeat(filled) + '░'.repeat(size - filled);
}

function dropLine(d) {
    const tier = items.TIERS[items.tierForValue(d.item.value)];
    return `${tier.emoji} ${d.item.name} × ${d.qty} (${formatNumber(d.item.value)} koin)`;
}

function buildHuntText(r, sender) {
    const { zone, monster, battle, player } = r;
    let txt = `🗡️ *DUNGEON — ${zone.name.toUpperCase()}* ${zone.emoji}\n`;
    if (r.isBoss) txt += `\n☠️ *PERTARUNGAN MELAWAN BOS!*`;
    txt += `\nKamu bertarung melawan *${monster.name}*\n`;
    if (r.companion) txt += `🐾 Pet pendamping: *${r.companion.name}* (Lv ${r.companion.level}, +${r.companion.atk} ATK)\n`;
    txt += `❤️ HP kamu ${bar(battle.playerHp, battle.playerMaxHp)} ${battle.playerHp}/${battle.playerMaxHp} • ${battle.rounds} ronde\n\n`;

    if (r.win) {
        txt += `🏆 *MENANG!*\n✨ XP: *+${r.xp}*\n💰 Koin: *+${formatNumber(r.coins)}*\n`;
        if (r.companion) txt += `🐾 Pet *${r.companion.name}* membantu menyerang dan mendapat *+${r.petXp} XP*\n`;
        if (r.drops.length) txt += `🎁 Drop:\n${r.drops.map((d) => `  ${dropLine(d)}`).join('\n')}\n`;
        else txt += `🎁 Drop: tidak ada kali ini\n`;
        if (r.levelUps) txt += `\n🎉 *LEVEL UP!* Sekarang Lv *${player.level}*\n`;
        if (r.newZone) txt += `\n🔓 *ZONA BARU TERBUKA:* ${r.newZone.emoji} ${r.newZone.name}!\n`;
        else if (r.isBoss) txt += `\n🔱 Bos sudah kamu kalahkan lagi! Total bos: *${player.boss_kills}*\n`;
    } else {
        txt += `💀 *KALAH!* Kamu mundur dengan luka parah.\n`;
        txt += r.penalty > 0 ? `🩹 Biaya pengobatan: *-${formatNumber(r.penalty)}* koin\n` : `🩹 Untung kamu tidak punya koin untuk dipalak tabib.\n`;
        txt += r.isBoss
            ? `💡 Bos ini masih terlalu kuat. Farming dulu untuk naik level, lalu tantang lagi.\n`
            : `💡 Naikkan level di zona yang lebih rendah (*.dungeon zona [nomor]*) lalu coba lagi.\n`;
    }

    txt += `\n━━━━━━━━━━━━━━━━━━\n`;
    txt += `📊 Lv *${player.level}*${player.level < MAX_LEVEL ? ` • XP ${player.xp}/${xpNeeded(player.level)}` : ' (MAX)'}\n`;
    txt += progressLine(player);
    txt += `\n💳 Saldo: *${formatNumber(r.balance)}* koin\n⏳ Cooldown: ${formatDuration(COOLDOWN_MS)}`;
    return txt;
}

function progressLine(p) {
    if (p.zone !== p.unlocked) return `📍 Farming di zona ${p.zone} (zona terdepanmu: ${p.unlocked})`;
    if (p.kills >= KILLS_FOR_BOSS) return `📍 Zona ${p.zone}: ☠️ *Bos siap ditantang!* Ketik *.dungeon bos*`;
    return `📍 Zona ${p.zone}: menuju bos ${p.kills}/${KILLS_FOR_BOSS}`;
}

function statusText(p, sender) {
    const st = playerStats(p.level);
    const zone = ZONES[p.zone - 1];
    return `🗡️ *STATUS DUNGEON @${jidToNumber(sender)}*\n\n` +
        `⭐ Level: *${p.level}*${p.level < MAX_LEVEL ? ` (XP ${p.xp}/${xpNeeded(p.level)})` : ' (MAX)'}\n` +
        `❤️ HP: *${st.hp}*   ⚔️ ATK: *${st.atk}*\n` +
        `${zone.emoji} Zona aktif: *${zone.name}* (disarankan Lv ${zone.lvl}+)\n` +
        `${progressLine(p)}\n\n` +
        `👹 Monster dibunuh: *${p.total_kills}*\n☠️ Bos dikalahkan: *${p.boss_kills}*\n💀 Kekalahan: *${p.deaths}*`;
}

function zonesText(p) {
    let txt = `🗺️ *DAFTAR ZONA DUNGEON*\n\n`;
    ZONES.forEach((z, i) => {
        const n = i + 1;
        const state = n > p.unlocked ? '🔒' : n === p.zone ? '📍' : '✅';
        txt += `${state} *${n}. ${z.name}* ${z.emoji} — Lv ${z.lvl}+\n   Bos: ${z.boss.name}\n`;
    });
    txt += `\nPindah zona: *.dungeon zona [nomor]*\nZona di bawah zona terdepanmu hanya untuk farming (tanpa bos).`;
    return txt;
}

// ============================================================
// PERINTAH
// ============================================================
async function cmdDungeon(sock, msg, args = []) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const sub = (args[0] || '').toLowerCase();

    if (sub === 'status' || sub === 'info' || sub === 'profil') {
        return sock.sendMessage(from, { text: statusText(loadPlayer(jid), sender), mentions: [sender] });
    }

    if (sub === 'zona' || sub === 'zone') {
        const p = loadPlayer(jid);
        if (args[1] === undefined) return sock.sendMessage(from, { text: zonesText(p) });
        const n = Number(args[1]);
        if (!Number.isInteger(n) || n < 1 || n > ZONES.length) {
            return sock.sendMessage(from, { text: `❌ Nomor zona tidak valid (1-${ZONES.length}). Lihat *.dungeon zona*.` });
        }
        if (n > p.unlocked) {
            return sock.sendMessage(from, { text: `🔒 Zona *${ZONES[n - 1].name}* belum terbuka. Kalahkan bos zona ${p.unlocked} dulu.` });
        }
        db.prepare('UPDATE dungeon_players SET zone=? WHERE user_jid=?').run(n, jid);
        return sock.sendMessage(from, { text: `📍 Zona aktif: *${ZONES[n - 1].name}* ${ZONES[n - 1].emoji}` });
    }

    const wantBoss = sub === 'bos' || sub === 'boss';
    if (sub && !wantBoss && sub !== 'berburu' && sub !== 'hunt') {
        return sock.sendMessage(from, { text: '🗡️ *DUNGEON*\n\n*.dungeon* — berburu satu monster\n*.dungeon bos* — tantang bos zona (setelah 5 kemenangan)\n*.dungeon status* — level & progres\n*.dungeon zona* — daftar zona\n*.dungeon zona [nomor]* — pindah zona' });
    }

    const r = huntTx(jid, Date.now(), Math.random, wantBoss);
    if (r.status === 'noboss') {
        const p = r.player;
        const why = p.zone !== p.unlocked
            ? 'Kamu sedang farming di zona bawah. Pindah ke zona terdepanmu dengan *.dungeon zona ' + p.unlocked + '*.'
            : `Menangkan ${KILLS_FOR_BOSS - p.kills} pertarungan lagi di zona ini dulu (${p.kills}/${KILLS_FOR_BOSS}).`;
        return sock.sendMessage(from, { text: `🚫 Bos belum bisa ditantang.\n${why}` });
    }
    if (r.status === 'cooldown') {
        return sock.sendMessage(from, { text: `⏳ Kamu masih memulihkan diri. Tunggu *${formatDuration(r.wait)}* lagi sebelum masuk dungeon.` });
    }
    await sock.sendMessage(from, { text: buildHuntText(r, sender), mentions: [sender] });
    await require('./quest').track(sock, msg, 'dungeon');
}

module.exports = {
    cmdDungeon, cmdLatihan, trainingTx, DROP_ITEMS, ZONES,
    // diekspor untuk tes
    playerStats, monsterStats, simulateBattle, xpNeeded, xpFactor, huntTx, rollDrops, dropChance, KILLS_FOR_BOSS, MAX_LEVEL, COOLDOWN_MS,
};
