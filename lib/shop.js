const { db, stmts } = require('./db');
const { normalizeJid, formatNumber } = require('./helpers');
const { SHOP_ITEMS, TIERS, getShopItem, getStockLimit } = require('./items');
const { parseAmount, subBalance } = require('./economy');

function groupByTier() {
    const groups = {};
    for (const item of SHOP_ITEMS) {
        (groups[item.tier] ||= []).push(item);
    }
    return groups;
}

// Sisa stok item: Infinity kalau unlimited, 0 kalau habis
function getRemainingStock(item) {
    const limit = getStockLimit(item);
    if (limit === null) return Infinity;
    const row = stmts.getStockSold.get(item.id);
    return Math.max(0, limit - (row ? row.sold : 0));
}

// Cek stok, potong saldo, catat terjual, dan tambah item ke inventory dalam SATU transaksi.
// better-sqlite3 sinkron, jadi dua pembeli tidak bisa menyelip di antara cek dan tulis;
// kalau ada langkah yang gagal/throw, semuanya di-rollback (saldo tidak terpotong).
const buyTx = db.transaction((jid, item, qty, total) => {
    const remaining = getRemainingStock(item);
    if (remaining < qty) return { ok: false, reason: 'stock', remaining };
    if (!subBalance(jid, total)) return { ok: false, reason: 'balance' };
    if (getStockLimit(item) !== null) stmts.addStockSold.run(item.id, qty);
    stmts.addItem.run(jid, item.id, qty);
    return { ok: true };
});

async function cmdShop(sock, msg, args) {
    const from = msg.key.remoteJid;
    const filter = (args[0] || '').toLowerCase();

    if (filter && !TIERS[filter]) {
        return sock.sendMessage(from, { text: `❌ Tier tidak dikenal.\nPilihan: ${Object.keys(TIERS).join(', ')}` });
    }

    const groups = groupByTier();
    const tierKeys = Object.keys(TIERS)
        .sort((a, b) => TIERS[a].order - TIERS[b].order)
        .filter((t) => !filter || t === filter);

    let txt = `🛒 *ITEM SHOP*\n\n`;
    for (const t of tierKeys) {
        const list = groups[t];
        if (!list?.length) continue;
        txt += `${TIERS[t].emoji} *${TIERS[t].label.toUpperCase()}*\n`;
        for (const it of list) {
            const remaining = getRemainingStock(it);
            const limit = getStockLimit(it);
            const stockLabel = remaining === Infinity ? '♾️ Stok: ∞' : remaining === 0 ? '❌ *HABIS*' : `📦 Sisa stok: *${remaining}/${limit}*`;
            txt += `  ${it.name} — *${formatNumber(it.price)}* koin\n   ${stockLabel}\n`;
            if (remaining > 0) txt += `   \`.beli ${it.id}\`\n`;
        }
        txt += '\n';
    }
    txt += `Ketik *.shop [tier]* untuk filter (${Object.keys(TIERS).join('/')}).\nBeli dengan *.beli [item_id] [jumlah]*.`;

    await sock.sendMessage(from, { text: txt.trim() });
}

async function cmdBuy(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const itemId = (args[0] || '').toLowerCase();
    const qty = args[1] === undefined ? 1 : parseAmount(args[1]);

    const item = getShopItem(itemId);
    if (!item) return sock.sendMessage(from, { text: '❌ Item tidak ditemukan. Lihat daftar di *.shop*.' });
    if (!qty) return sock.sendMessage(from, { text: '❌ Jumlah tidak valid. Contoh: *.beli jam_tangan 1*' });

    const total = item.price * qty;
    const result = buyTx(jid, item, qty, total);
    if (!result.ok && result.reason === 'stock') {
        const text = result.remaining === 0
            ? `❌ ${item.name} sudah *HABIS* terjual.`
            : `❌ Stok ${item.name} tidak cukup.\nSisa stok: *${result.remaining}*, kamu minta ${qty}.`;
        return sock.sendMessage(from, { text });
    }
    if (!result.ok) {
        return sock.sendMessage(from, { text: `❌ Saldo tidak cukup.\nButuh *${formatNumber(total)}* koin untuk ${qty}x ${item.name}.` });
    }

    await sock.sendMessage(from, {
        text: `✅ *PEMBELIAN BERHASIL*\n\n${item.name} × ${qty}\n💸 Dibayar: *${formatNumber(total)}* koin\n\nCek *.inventory* untuk lihat koleksimu, atau *.lelang* untuk menjualnya lewat lelang.`,
        mentions: [sender],
    });
}

module.exports = { cmdShop, cmdBuy, getRemainingStock };
