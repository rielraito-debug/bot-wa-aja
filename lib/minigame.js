const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const logger = require('./logger');
const { parseAmount } = require('./economy');
const items = require('./items');
const quest = require('./quest');

const GAMES = {
    mancing: {
        cooldownMs: 15 * 60 * 1000,
        minReward: 50, maxReward: 200,
        items: [
            { id: 'ikan_lele', name: '🐟 Ikan Lele', weight: 40, value: 1250 },
            { id: 'ikan_nila', name: '🐠 Ikan Nila', weight: 30, value: 1500 },
            { id: 'ikan_kakap', name: '🐟 Kakap Merah', weight: 15, value: 1750 },
            { id: 'ikan_hiu', name: '🦈 Hiu Kecil', weight: 10, value: 3000 },
            { id: 'ikan_legendaris', name: '🐉 Ikan Legendaris', weight: 5, value: 7000 },
        ],
        verbs: ['mendapat', 'menangkap', 'mengail'],
    },
    nanem: {
        cooldownMs: 30 * 60 * 1000,
        minReward: 80, maxReward: 250,
        items: [
            { id: 'padi', name: '🌾 Padi', weight: 40, value: 2500 },
            { id: 'jagung', name: '🌽 Jagung', weight: 30, value: 3000 },
            { id: 'cabai', name: '🌶️ Cabai', weight: 20, value: 3500 },
            { id: 'semangka', name: '🍉 Semangka', weight: 8, value: 5500 },
            { id: 'bunga_emas', name: '🌻 Bunga Emas', weight: 2, value: 9000 },
        ],
        verbs: ['memanen', 'mendapat', 'menghasilkan'],
    },
    tambang: {
        cooldownMs: 45 * 60 * 1000,
        minReward: 100, maxReward: 300,
        items: [
            { id: 'batu', name: '🪨 Batu', weight: 40, value: 1000 },
            { id: 'tembaga', name: '🟤 Tembaga', weight: 30, value: 5500 },
            { id: 'perak', name: '⚪ Perak', weight: 15, value: 7000 },
            { id: 'emas', name: '🟡 Emas', weight: 10, value: 9500 },
            { id: 'berlian', name: '💎 Berlian', weight: 5, value: 12000 },
        ],
        verbs: ['menambang', 'menemukan', 'menggali'],
    },
};

function pickItem(items) {
    const totalWeight = items.reduce((s, i) => s + i.weight, 0);
    let r = Math.random() * totalWeight;
    for (const item of items) {
        r -= item.weight;
        if (r <= 0) return item;
    }
    return items[0];
}

async function runGame(sock, msg, gameKey) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const game = GAMES[gameKey];
    if (!game) return;

    stmts.createEconomy.run(jid);
    const now = Date.now();
    const cd = stmts.getCooldown.get(jid, gameKey);
    
    if (cd && cd.expires_at > now) {
        return sock.sendMessage(from, { text: `⏳ Kamu sudah lelah ${gameKey}. Tunggu *${formatDuration(cd.expires_at - now)}* lagi.` });
    }

    const item = pickItem(game.items);
    const baseReward = Math.floor(game.minReward + Math.random() * (game.maxReward - game.minReward));
    const totalReward = baseReward + item.value;

    stmts.addBalance.run(totalReward, totalReward, jid);
    stmts.addItem.run(jid, item.id, 1);
    stmts.setCooldown.run(jid, gameKey, now + game.cooldownMs);

    const verb = game.verbs[Math.floor(Math.random() * game.verbs.length)];
    const e = stmts.getEconomy.get(jid);
    const emoji = { mancing: '🎣', nanem: '🌱', tambang: '⛏️' }[gameKey];

    await sock.sendMessage(from, {
        text: `${emoji} *${gameKey.toUpperCase()}*\n\nKamu ${verb} *${item.name}*!\n\n💰 Nilai item: *${item.value}* koin\n🎁 Bonus: *${baseReward}* koin\n━━━━━━━━━━━━━━━━━━\n✅ Total: *${totalReward}* koin\n💳 Saldo: *${formatNumber(e?.balance || 0)}* koin\n⏳ Cooldown: ${formatDuration(game.cooldownMs)}`,
        mentions: [sender],
    });
    await quest.track(sock, msg, gameKey);
}


async function cmdHasil(sock, msg) {
    const from = msg.key.remoteJid;
    const groups = [
        ['🎣 MANCING', 'mancing'],
        ['🌱 NANEM', 'nanem'],
        ['⛏️ NAMBANG', 'tambang'],
    ];
    let txt = '📚 *KATALOG ITEM HASIL AKTIVITAS*\n';
    txt += 'Daftar item, kelas, nilai, dan peluang mendapatkannya.\n';
    for (const [title, key] of groups) {
        const game = GAMES[key];
        const totalWeight = game.items.reduce((sum, item) => sum + item.weight, 0);
        txt += `\n━━━━━━━━━━━━━━━━━━\n*${title}*\n━━━━━━━━━━━━━━━━━━\n`;
        for (const item of game.items) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            const chance = (item.weight / totalWeight * 100).toFixed(1).replace('.', ',');
            txt += `${tier.emoji} *${item.name}*\n`;
            txt += `   Kelas: ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin\n`;
            txt += `   Peluang: ${chance}%\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }
    }
    const dungeon = require('./dungeon');
    txt += '\n━━━━━━━━━━━━━━━━━━\n🏰 *HASIL DUNGEON*\n━━━━━━━━━━━━━━━━━━\n';
    for (const [index, zone] of dungeon.ZONES.entries()) {
        txt += `\n${zone.emoji} *${index + 1}. ${zone.name}* (Lv ${zone.lvl}+)\n`;

        // Gabungkan drop monster biasa berdasarkan ID item agar setiap item hanya tampil sekali.
        const normalDrops = new Map();
        for (const monster of zone.monsters) {
            for (const drop of monster.drops) {
                const item = dungeon.DROP_ITEMS.find((x) => x.id === drop.id);
                if (!item) continue;
                if (!normalDrops.has(drop.id)) {
                    normalDrops.set(drop.id, { item, sources: [] });
                }
                normalDrops.get(drop.id).sources.push({
                    monster: monster.name,
                    chance: (drop.chance * 100).toFixed(1).replace('.', ','),
                });
            }
        }

        txt += '*📦 ITEM MONSTER BIASA*\n';
        for (const { item, sources } of normalDrops.values()) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            txt += `${tier.emoji} *${item.name}* — ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin\n`;
            txt += `   Sumber: ${sources.map((s) => s.monster).join(', ')}\n`;
            txt += `   Drop: ${sources.map((s) => `${s.chance}%`).join(' / ')}\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }

        txt += `☠️ *ITEM BOSS — ${zone.boss.name}*\n`;
        // Boss ditampilkan terpisah; peluang tetap per drop dan tidak dijumlahkan.
        const bossDrops = new Map();
        for (const drop of zone.boss.drops) {
            const item = dungeon.DROP_ITEMS.find((x) => x.id === drop.id);
            if (item && !bossDrops.has(drop.id)) bossDrops.set(drop.id, { item, chance: drop.chance });
        }
        for (const { item, chance } of bossDrops.values()) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            const chanceText = (chance * 100).toFixed(1).replace('.', ',');
            txt += `${tier.emoji} *${item.name}* — ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin | Drop: ${chanceText}%\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }
    }
    txt += '━━━━━━━━━━━━━━━━━━\nGunakan *.inventory* untuk melihat item milikmu.';
    await sock.sendMessage(from, { text: txt });
}
const cmdMancing = (sock, msg) => runGame(sock, msg, 'mancing');
const cmdNanem = (sock, msg) => runGame(sock, msg, 'nanem');
const cmdTambang = (sock, msg) => runGame(sock, msg, 'tambang');

async function cmdInventory(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const rows = stmts.listInventory.all(jid);

    if (rows.length === 0) return sock.sendMessage(from, { text: '🎒 Inventory kosong.\nCoba *.mancing*, *.nanem*, *.tambang*, *.dungeon*, atau beli di *.shop*.' });

    const enriched = rows.map((r) => ({ ...r, meta: items.getItemMeta(r.item_id) })).filter((r) => r.meta);
    enriched.sort((a, b) => items.TIERS[b.meta.tier].order - items.TIERS[a.meta.tier].order || b.meta.value - a.meta.value);

    let txt = `🎒 *INVENTORY @${jidToNumber(sender)}*\n\n`;
    let totalValue = 0;
    for (const row of enriched) {
        const value = row.meta.value * row.quantity;
        totalValue += value;
        txt += `${items.TIERS[row.meta.tier].emoji} ${row.meta.name} (\`${row.meta.id}\`) × ${row.quantity} = *${formatNumber(value)}* koin\n`;
    }

    const priciest = enriched[0];
    const cheapest = enriched[enriched.length - 1];
    txt += `\n━━━━━━━━━━━━━━━━━━\n💎 Total nilai: *${formatNumber(totalValue)}* koin`;
    if (priciest) txt += `\n🏆 Termahal/langka: ${priciest.meta.name} (${items.TIERS[priciest.meta.tier].label})`;
    if (cheapest && cheapest.meta.id !== priciest?.meta.id) txt += `\n🔹 Termurah: ${cheapest.meta.name}`;
    txt += `\n\nJual: *.jual [item_id] [jumlah]*\nLelang: *.lelang [item_id] [jumlah] [harga_awal] [menit]*`;

    await sock.sendMessage(from, { text: txt, mentions: [sender] });
}

async function cmdSell(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const itemId = (args[0] || '').toLowerCase();
    const qty = args[1] === undefined ? 1 : parseAmount(args[1]);

    if (!itemId || !qty) return sock.sendMessage(from, { text: '❌ Format: *.jual [item_id] [jumlah]*\nJumlah harus angka lebih dari 0. Lihat item di *.inventory*.' });

    const inv = stmts.getItem.get(jid, itemId);
    if (!inv || inv.quantity < qty) return sock.sendMessage(from, { text: `❌ Kamu tidak punya *${itemId}* sebanyak ${qty}.` });

    const meta = items.getItemMeta(itemId);
    if (!meta) return sock.sendMessage(from, { text: `❌ Item *${itemId}* tidak dikenal.` });

    // Item shop dijual ke pasar: harga pasar hari ini × 80% (ada selisih beli-jual); item hasil game tetap sesuai nilainya
    const shopItem = items.getShopItem(itemId);
    const unit = shopItem ? require('./pasar').sellPrice(shopItem) : meta.value;
    const total = unit * qty;
    stmts.removeItem.run(qty, jid, itemId);
    if (shopItem) require('./pasar').recordSell(itemId, qty);
    stmts.addBalance.run(total, total, jid);

    await sock.sendMessage(from, { text: `💸 *JUAL BERHASIL*\n\n${meta.name} × ${qty}\n${shopItem ? `📉 Harga jual pasar: ${formatNumber(unit)}/buah\n` : ''}💰 Diterima: *${formatNumber(total)}* koin`, mentions: [sender] });
}

module.exports = { GAMES, cmdMancing, cmdNanem, cmdTambang, cmdInventory, cmdSell, cmdHasil };