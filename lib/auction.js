const { stmts } = require('./db');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');
const logger = require('./logger');
const items = require('./items');
const { parseAmount, subBalance, addBalance } = require('./economy');

const MIN_DURATION_MIN = 2;
const MAX_DURATION_MIN = 24 * 60; // 24 jam
const ANTI_SNIPE_MS = 60 * 1000; // bid di menit terakhir memperpanjang lelang 1 menit
const CHECK_INTERVAL_MS = 20 * 1000;

let liveSock = null;
let intervalHandle = null;

// Dipanggil index.js tiap kali koneksi baru terbuka (sock lama tidak valid lagi setelah reconnect)
function init(sock) {
    liveSock = sock;
    if (!intervalHandle) {
        intervalHandle = setInterval(() => {
            finalizeExpired().catch((e) => logger.error({ err: e.message }, 'finalizeExpired error'));
        }, CHECK_INTERVAL_MS);
    }
}

function stop() {
    if (intervalHandle) {
        clearInterval(intervalHandle);
        intervalHandle = null;
    }
}

function describeItem(itemId) {
    const meta = items.getItemMeta(itemId);
    return meta ? `${items.TIERS[meta.tier].emoji} ${meta.name}` : itemId;
}

async function cmdLelang(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);

    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Lelang hanya bisa dibuka di grup.' });

    const itemId = (args[0] || '').toLowerCase();
    const qty = parseAmount(args[1]);
    const startPrice = parseAmount(args[2]);
    const minutes = Number(args[3]);

    if (!itemId || !qty || !startPrice || !Number.isInteger(minutes)) {
        return sock.sendMessage(from, { text: '❌ Format: *.lelang [item_id] [jumlah] [harga_awal] [menit]*\nContoh: *.lelang ikan_legendaris 1 500 30*\n\nLihat item_id lewat *.inventory*.' });
    }
    if (minutes < MIN_DURATION_MIN || minutes > MAX_DURATION_MIN) {
        return sock.sendMessage(from, { text: `❌ Durasi harus antara ${MIN_DURATION_MIN} menit dan ${MAX_DURATION_MIN / 60} jam.` });
    }

    const meta = items.getItemMeta(itemId);
    if (!meta) return sock.sendMessage(from, { text: `❌ Item *${itemId}* tidak dikenal.` });

    const inv = stmts.getItem.get(jid, itemId);
    if (!inv || inv.quantity < qty) return sock.sendMessage(from, { text: `❌ Kamu tidak punya *${itemId}* sebanyak ${qty}. Cek *.inventory*.` });

    // Item disita (escrow) saat lelang dibuka supaya tidak bisa dijual/dilelang dobel
    stmts.removeItem.run(qty, jid, itemId);

    const now = Date.now();
    const endsAt = now + minutes * 60 * 1000;
    const info = stmts.createAuction.run(from, jid, itemId, qty, startPrice, startPrice, endsAt, now);
    const id = info.lastInsertRowid;

    await sock.sendMessage(from, {
        text: `🔨 *LELANG DIBUKA* #${id}\n\n📦 Item: ${describeItem(itemId)} × ${qty}\n💰 Harga awal: *${formatNumber(startPrice)}* koin\n⏳ Berakhir dalam: *${formatDuration(endsAt - now)}*\n👤 Penjual: @${jidToNumber(jid)}\n\nKetik *.bid ${id} [jumlah]* untuk menawar.`,
        mentions: [jid],
    });
}

async function cmdBid(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);

    const id = Number(args[0]);
    const amount = parseAmount(args[1]);

    if (!Number.isInteger(id) || !amount) {
        return sock.sendMessage(from, { text: '❌ Format: *.bid [id_lelang] [jumlah]*\nLihat lelang aktif lewat *.lelangaktif*.' });
    }

    const auction = stmts.getAuction.get(id);
    if (!auction || auction.status !== 'active') return sock.sendMessage(from, { text: '❌ Lelang tidak ditemukan atau sudah selesai.' });
    if (auction.group_jid !== from) return sock.sendMessage(from, { text: '❌ Lelang ini hanya bisa ditawar dari grup tempat lelang dibuka.' });
    if (normalizeJid(auction.seller_jid) === jid) return sock.sendMessage(from, { text: '❌ Tidak bisa menawar lelang milikmu sendiri.' });

    const minNext = auction.current_bidder ? auction.current_bid + 1 : auction.current_bid;
    if (amount < minNext) return sock.sendMessage(from, { text: `❌ Tawaran minimal *${formatNumber(minNext)}* koin.` });

    const shopItem = items.getShopItem(auction.item_id);
    if (shopItem) {
        const blocked = require('./pasar').limitError(shopItem, stmts.getItem.get(jid, shopItem.id)?.quantity || 0, auction.quantity);
        if (blocked) return sock.sendMessage(from, { text: blocked });
    }

    if (!subBalance(jid, amount)) return sock.sendMessage(from, { text: '❌ Saldo tidak cukup.' });

    // Kembalikan koin penawar sebelumnya (kalau ada) sebelum mencatat penawar baru
    if (auction.current_bidder) addBalance(auction.current_bidder, auction.current_bid);

    const now = Date.now();
    let endsAt = auction.ends_at;
    if (endsAt - now < ANTI_SNIPE_MS) endsAt = now + ANTI_SNIPE_MS; // anti-snipe

    stmts.placeBid.run(amount, jid, endsAt, id);

    await sock.sendMessage(from, {
        text: `🔼 *TAWARAN BARU* #${id}\n\n📦 ${describeItem(auction.item_id)} × ${auction.quantity}\n👤 @${jidToNumber(jid)} menawar *${formatNumber(amount)}* koin\n⏳ Sisa waktu: *${formatDuration(endsAt - now)}*`,
        mentions: [jid],
    });
}

async function cmdLelangAktif(sock, msg) {
    const from = msg.key.remoteJid;
    if (!from.endsWith('@g.us')) return sock.sendMessage(from, { text: '❌ Hanya untuk grup.' });

    const rows = stmts.listActiveAuctionsInGroup.all(from);
    if (rows.length === 0) return sock.sendMessage(from, { text: '📋 Tidak ada lelang aktif di grup ini.\nBuka dengan *.lelang [item_id] [jumlah] [harga_awal] [menit]*.' });

    const now = Date.now();
    let txt = `🔨 *LELANG AKTIF*\n\n`;
    for (const a of rows) {
        txt += `#${a.id} — ${describeItem(a.item_id)} × ${a.quantity}\n`;
        txt += `  💰 Bid saat ini: *${formatNumber(a.current_bid)}* koin${a.current_bidder ? ` (@${jidToNumber(a.current_bidder)})` : ' (belum ada penawar)'}\n`;
        txt += `  ⏳ Sisa: *${formatDuration(Math.max(0, a.ends_at - now))}*\n\n`;
    }
    const mentions = rows.filter((a) => a.current_bidder).map((a) => a.current_bidder);
    await sock.sendMessage(from, { text: txt.trim(), mentions });
}

async function cmdBatalLelang(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const id = Number(args[0]);

    if (!Number.isInteger(id)) return sock.sendMessage(from, { text: '❌ Format: *.batallelang [id_lelang]*' });

    const auction = stmts.getAuction.get(id);
    if (!auction || auction.status !== 'active') return sock.sendMessage(from, { text: '❌ Lelang tidak ditemukan atau sudah selesai.' });
    if (normalizeJid(auction.seller_jid) !== jid) return sock.sendMessage(from, { text: '❌ Hanya penjual yang bisa membatalkan lelang ini.' });
    if (auction.current_bidder) return sock.sendMessage(from, { text: '❌ Lelang yang sudah ada penawar tidak bisa dibatalkan lagi.' });

    stmts.addItem.run(jid, auction.item_id, auction.quantity);
    stmts.closeAuction.run('cancelled', id);

    await sock.sendMessage(from, { text: `🚫 Lelang #${id} dibatalkan. Item dikembalikan ke inventorymu.` });
}

// Dipanggil berkala: tutup semua lelang yang sudah lewat waktu, bayar/kembalikan item & koin
async function finalizeExpired() {
    const now = Date.now();
    const rows = stmts.listExpiredActive.all(now);
    for (const a of rows) {
        try {
            if (a.current_bidder) {
                stmts.addItem.run(a.current_bidder, a.item_id, a.quantity);
                addBalance(a.seller_jid, a.current_bid);
                stmts.closeAuction.run('sold', a.id);
                if (liveSock) {
                    await liveSock.sendMessage(a.group_jid, {
                        text: `✅ *LELANG #${a.id} SELESAI*\n\n📦 ${describeItem(a.item_id)} × ${a.quantity}\n🏆 Pemenang: @${jidToNumber(a.current_bidder)}\n💰 Harga akhir: *${formatNumber(a.current_bid)}* koin\n👤 Penjual @${jidToNumber(a.seller_jid)} menerima koinnya.`,
                        mentions: [a.current_bidder, a.seller_jid],
                    }).catch(() => {});
                }
            } else {
                stmts.addItem.run(a.seller_jid, a.item_id, a.quantity);
                stmts.closeAuction.run('expired', a.id);
                if (liveSock) {
                    await liveSock.sendMessage(a.group_jid, {
                        text: `⌛ Lelang #${a.id} (${describeItem(a.item_id)}) berakhir tanpa penawar. Item dikembalikan ke @${jidToNumber(a.seller_jid)}.`,
                        mentions: [a.seller_jid],
                    }).catch(() => {});
                }
            }
        } catch (e) {
            logger.error({ err: e.message, id: a.id }, 'Gagal finalisasi lelang');
        }
    }
}

module.exports = { init, stop, cmdLelang, cmdBid, cmdLelangAktif, cmdBatalLelang };
