const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const logger = require('./logger');
const { parseAmount } = require('./economy');

const GAMES = {
    mancing: {
        cooldownMs: 15 * 60 * 1000,
        minReward: 50, maxReward: 200,
        items: [
            { id: 'ikan_lele', name: '🐟 Ikan Lele', weight: 40, value: 30 },
            { id: 'ikan_nila', name: '🐠 Ikan Nila', weight: 30, value: 50 },
            { id: 'ikan_kakap', name: '🐟 Kakap Merah', weight: 15, value: 100 },
            { id: 'ikan_hiu', name: '🦈 Hiu Kecil', weight: 10, value: 200 },
            { id: 'ikan_legendaris', name: '🐉 Ikan Legendaris', weight: 5, value: 500 },
        ],
        verbs: ['mendapat', 'menangkap', 'mengail'],
    },
    nanem: {
        cooldownMs: 30 * 60 * 1000,
        minReward: 80, maxReward: 250,
        items: [
            { id: 'padi', name: '🌾 Padi', weight: 40, value: 40 },
            { id: 'jagung', name: '🌽 Jagung', weight: 30, value: 60 },
            { id: 'cabai', name: '🌶️ Cabai', weight: 20, value: 100 },
            { id: 'semangka', name: '🍉 Semangka', weight: 8, value: 200 },
            { id: 'bunga_emas', name: '🌻 Bunga Emas', weight: 2, value: 800 },
        ],
        verbs: ['memanen', 'mendapat', 'menghasilkan'],
    },
    tambang: {
        cooldownMs: 45 * 60 * 1000,
        minReward: 100, maxReward: 300,
        items: [
            { id: 'batu', name: '🪨 Batu', weight: 40, value: 20 },
            { id: 'tembaga', name: '🟤 Tembaga', weight: 30, value: 80 },
            { id: 'perak', name: '⚪ Perak', weight: 15, value: 150 },
            { id: 'emas', name: '🟡 Emas', weight: 10, value: 300 },
            { id: 'berlian', name: '💎 Berlian', weight: 5, value: 1000 },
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
}

const cmdMancing = (sock, msg) => runGame(sock, msg, 'mancing');
const cmdNanem = (sock, msg) => runGame(sock, msg, 'nanem');
const cmdTambang = (sock, msg) => runGame(sock, msg, 'tambang');

async function cmdInventory(sock, msg) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const items = stmts.listInventory.all(jid);

    if (items.length === 0) return sock.sendMessage(from, { text: '🎒 Inventory kosong.\nCoba *.mancing*, *.nanem*, atau *.tambang*.' });

    const allItems = Object.values(GAMES).flatMap((g) => g.items);
    const itemMap = Object.fromEntries(allItems.map((i) => [i.id, i]));

    let txt = `🎒 *INVENTORY @${jidToNumber(sender)}*\n\n`;
    let totalValue = 0;
    for (const inv of items) {
        const meta = itemMap[inv.item_id];
        if (!meta) continue;
        const value = meta.value * inv.quantity;
        totalValue += value;
        txt += `${meta.name} (\`${meta.id}\`) × ${inv.quantity} = *${formatNumber(value)}* koin\n`;
    }
    txt += `\n━━━━━━━━━━━━━━━━━━\n💎 Total nilai: *${formatNumber(totalValue)}* koin`;

    await sock.sendMessage(from, { text: txt });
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

    const allItems = Object.values(GAMES).flatMap((g) => g.items);
    const meta = allItems.find((i) => i.id === itemId);
    if (!meta) return sock.sendMessage(from, { text: `❌ Item *${itemId}* tidak dikenal.` });

    const total = meta.value * qty;
    stmts.removeItem.run(qty, jid, itemId);
    stmts.addBalance.run(total, total, jid);

    await sock.sendMessage(from, { text: `💸 *JUAL BERHASIL*\n\n${meta.name} × ${qty}\n💰 Diterima: *${formatNumber(total)}* koin`, mentions: [sender] });
}

module.exports = { GAMES, cmdMancing, cmdNanem, cmdTambang, cmdInventory, cmdSell };