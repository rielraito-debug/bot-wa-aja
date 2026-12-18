const { stmts } = require('./db');
const { normalizeJid, formatNumber } = require('./helpers');
const { SHOP_ITEMS, TIERS, getShopItem } = require('./items');
const { parseAmount, subBalance } = require('./economy');
const pasar = require('./pasar');
const tax = require('./tax');

function groupByTier() {
    const groups = {};
    for (const item of SHOP_ITEMS) {
        (groups[item.tier] ||= []).push(item);
    }
    return groups;
}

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

    const infl = require('./inflasi'), P = infl.level(), d24 = infl.changeOver(86400_000);
    const cryptoIndex = pasar.cryptoShopMultiplier() / 10;
    let txt = `🛒 *ITEM SHOP*\n📊 Inflasi: *${P.toFixed(2)}x* ${infl.label(P)}${d24 == null ? '' : ` (${d24 >= 0 ? '+' : ''}${(d24 * 100).toFixed(1)}% /24j)`}\n🪙 Indeks gabungan KRP + MEM: *${cryptoIndex.toFixed(2)}x* • harga dasar shop: *10x*\n\n`;
    for (const t of tierKeys) {
        const list = groups[t];
        if (!list?.length) continue;
        txt += `${TIERS[t].emoji} *${TIERS[t].label.toUpperCase()}*\n`;
        const lim = pasar.ownLimit(list[0]);
        if (lim !== Infinity) txt += `  _maks dimiliki: ${lim}${lim <= 2 ? ' • aset langka, paling sensitif inflasi' : ''}_\n`;
        for (const it of list) {
            txt += `  ${it.name} — *${formatNumber(pasar.price(it))}* koin ${pasar.arrow(pasar.change(it))}\n   \`.beli ${it.id}\`\n`;
        }
        txt += '\n';
    }
    txt += `📈 Harga bergerak realtime, ikut inflasi, permintaan, dan indeks gabungan KRP + MEM (kenaikan indeks tersimpan sebagai puncak). Panah = perubahan 24 jam. Dijual kembali = ${pasar.SELL_RATIO * 100}% harga pasar.\n`;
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

    const owned = stmts.getItem.get(jid, item.id)?.quantity || 0;
    const blocked = pasar.limitError(item, owned, qty);
    if (blocked) return sock.sendMessage(from, { text: blocked });

    const unitPrice = pasar.price(item);
    const subtotal = unitPrice * qty;
    const taxAmount = Math.floor(subtotal * tax.RATE);
    const total = subtotal + taxAmount;
    if (!subBalance(jid, total)) {
        return sock.sendMessage(from, { text: `❌ Saldo tidak cukup.\nButuh *${formatNumber(total)}* koin untuk ${qty}x ${item.name} (termasuk pajak 6%).` });
    }

    tax.collect(subtotal);
    stmts.addItem.run(jid, item.id, qty);
    pasar.recordBuy(item.id, qty);

    await sock.sendMessage(from, {
        text: `✅ *PEMBELIAN BERHASIL*\n\n${item.name} × ${qty}\n💸 Harga pasar saat ini: ${formatNumber(unitPrice)}/buah\n💸 Harga: ${formatNumber(subtotal)} • Pajak 6%: ${formatNumber(taxAmount)}\n💸 Dibayar: *${formatNumber(total)}* koin\n\nCek *.inventory* untuk lihat koleksimu, atau *.lelang* untuk menjualnya lewat lelang.`,
        mentions: [sender],
    });
}

module.exports = { cmdShop, cmdBuy };
