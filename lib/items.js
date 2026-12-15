// Katalog tier & item shop. Digabung dengan item hasil minigame (mancing/nanem/tambang)
// dari lib/minigame.js lewat getItemMeta/allItemMetas, supaya .inventory, .profil, .jual,
// dan .lelang semua pakai satu sumber data yang sama.

const TIERS = {
    common: { order: 1, label: 'Umum', emoji: '⚪' },
    uncommon: { order: 2, label: 'Lumayan', emoji: '🟢' },
    rare: { order: 3, label: 'Langka', emoji: '🔵' },
    epic: { order: 4, label: 'Epik', emoji: '🟣' },
    legendary: { order: 5, label: 'Legendaris', emoji: '🟡' },
    mythic: { order: 6, label: 'Mitos', emoji: '🔴' },
};

// Perkiraan tier untuk item minigame (ikan/hasil panen/mineral) berdasarkan nilai jualnya,
// supaya item tersebut juga punya badge tier yang konsisten di .inventory dan .profil.
function tierForValue(value) {
    if (value >= 50000) return 'mythic';
    if (value >= 10000) return 'legendary';
    if (value >= 3000) return 'epic';
    if (value >= 800) return 'rare';
    if (value >= 200) return 'uncommon';
    return 'common';
}

// id harus unik secara global (tidak boleh bentrok dengan id item di lib/minigame.js)
const SHOP_ITEMS = [
    // ---- Umum ----
    { id: 'sendal_jepit', name: '🩴 Sendal Jepit', tier: 'common', price: 80 },
    { id: 'topi_jerami', name: '👒 Topi Jerami', tier: 'common', price: 100 },
    { id: 'kaos_polos', name: '👕 Kaos Polos', tier: 'common', price: 150 },

    // ---- Lumayan ----
    { id: 'kacamata_hitam', name: '🕶️ Kacamata Hitam', tier: 'uncommon', price: 400 },
    { id: 'jaket_hoodie', name: '🧥 Jaket Hoodie', tier: 'uncommon', price: 500 },
    { id: 'sepatu_sneakers', name: '👟 Sepatu Sneakers', tier: 'uncommon', price: 650 },

    // ---- Langka ----
    { id: 'jam_tangan', name: '⌚ Jam Tangan Mewah', tier: 'rare', price: 1500 },
    { id: 'rantai_emas', name: '📿 Rantai Emas', tier: 'rare', price: 2200 },
    { id: 'motor_bebek', name: '🛵 Motor Bebek', tier: 'rare', price: 2800 },

    // ---- Epik ----
    { id: 'drone', name: '🚁 Drone', tier: 'epic', price: 5000 },
    { id: 'motor_sport', name: '🏍️ Motor Sport', tier: 'epic', price: 6000 },
    { id: 'laptop_gaming', name: '💻 Laptop Gaming', tier: 'epic', price: 7500 },

    // ---- Legendaris ----
    { id: 'mobil_sedan', name: '🚗 Mobil Sedan', tier: 'legendary', price: 15000 },
    { id: 'yacht_kecil', name: '🛥️ Yacht Kecil', tier: 'legendary', price: 25000 },
    { id: 'rumah_minimalis', name: '🏠 Rumah Minimalis', tier: 'legendary', price: 35000 },

    // ---- Mitos ----
    { id: 'jet_pribadi', name: '🛩️ Jet Pribadi', tier: 'mythic', price: 100000 },
    { id: 'pulau_pribadi', name: '🏝️ Pulau Pribadi', tier: 'mythic', price: 250000 },
    { id: 'mahkota_naga', name: '👑 Mahkota Naga Legendaris', tier: 'mythic', price: 500000 },
];

const SHOP_MAP = new Map(SHOP_ITEMS.map((i) => [i.id, i]));

function getShopItem(id) {
    return SHOP_MAP.get(id) || null;
}

// Batas stok global per item di shop (jumlah total yang bisa dibeli semua pemain).
// null = unlimited. Bisa dioverride per item lewat properti `stock` di SHOP_ITEMS.
const STOCK_BY_TIER = {
    common: null,
    uncommon: 50,
    rare: 20,
    epic: 6,
    legendary: 1,
    mythic: 1,
};

// Mengembalikan batas stok (angka) atau null kalau unlimited
function getStockLimit(item) {
    if (!item) return null;
    if (item.stock !== undefined) return item.stock;
    const limit = STOCK_BY_TIER[item.tier];
    return limit === undefined ? null : limit;
}

// require lib/minigame.js ditunda ke dalam fungsi (bukan di top-level) supaya tidak
// bikin circular require — minigame.js butuh items.js duluan saat cmdInventory/cmdSell jalan.
function minigameItems() {
    try {
        const { GAMES } = require('./minigame');
        return Object.values(GAMES).flatMap((g) => g.items);
    } catch {
        return [];
    }
}

// Lookup satu item dari gabungan katalog shop + item minigame
function getItemMeta(id) {
    const shop = SHOP_MAP.get(id);
    if (shop) return { id: shop.id, name: shop.name, tier: shop.tier, value: shop.price, buyable: true };

    const found = minigameItems().find((i) => i.id === id);
    if (found) return { id: found.id, name: found.name, tier: tierForValue(found.value), value: found.value, buyable: false };

    return null;
}

// Semua item yang dikenal bot (dipakai untuk referensi/debug, bukan hot path)
function allItemMetas() {
    const shopList = SHOP_ITEMS.map((i) => ({ id: i.id, name: i.name, tier: i.tier, value: i.price, buyable: true }));
    const gameList = minigameItems().map((i) => ({ id: i.id, name: i.name, tier: tierForValue(i.value), value: i.value, buyable: false }));
    return [...shopList, ...gameList];
}

module.exports = { TIERS, SHOP_ITEMS, STOCK_BY_TIER, getStockLimit, tierForValue, getShopItem, getItemMeta, allItemMetas };
