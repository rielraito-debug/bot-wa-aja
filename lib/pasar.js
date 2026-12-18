// Pasar: harga item shop = harga dasar × indeks inflasi (lib/inflasi.js) × gelombang harga halus (30 menit + harian + mingguan) + permintaan.
// Batas kepemilikan per tier dan selisih harga beli/jual (SELL_RATIO) juga diatur di sini.
const { db, stmts, MAX_BALANCE } = require('./db');
const { SHOP_ITEMS, getShopItem, tierForValue } = require('./items');
const inflasi = require('./inflasi');

db.exec(`
CREATE TABLE IF NOT EXISTS market_demand (item_id TEXT PRIMARY KEY, demand REAL NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS trade_state (asset TEXT PRIMARY KEY, price REAL NOT NULL, shock REAL NOT NULL DEFAULT 1);
`);
const q = {
    get: db.prepare('SELECT demand, updated_at FROM market_demand WHERE item_id=?'),
    set: db.prepare('INSERT INTO market_demand (item_id, demand, updated_at) VALUES (?,?,?) ON CONFLICT(item_id) DO UPDATE SET demand=excluded.demand, updated_at=excluded.updated_at'),
    cryptoPrices: db.prepare("SELECT asset, price FROM trade_state WHERE asset IN ('KRP','MEM')"),
};

const DAY = 86400_000;
const WITA = 8 * 3600_000;
const FAST_SWING = 0.03;        // gelombang cepat (tiap 30 menit) ±3% per item
const DAILY_SWING = 0.07;       // gelombang harian ±7% per item
const WEEKLY_TREND = 0.05;      // tren mingguan ±5% untuk semua item
const FAST_SLOT_MS = 30 * 60_000;
const BUY_IMPACT = 0.015;       // tiap unit dibeli: harga +1,5%
const SELL_IMPACT = 0.01;       // tiap unit dijual: harga -1%
const DEMAND_CAP = 0.30;
const DEMAND_HALF_LIFE_MS = 2 * DAY; // pengaruh permintaan memudar
const SELL_RATIO = 0.8;         // dijual ke pasar = 80% harga pasar (selisih beli-jual)

// Batas jumlah yang boleh DIMILIKI per item shop, makin langka makin sedikit
const OWN_LIMIT = Object.freeze({ mythic: 1, legendary: 2, epic: 3, rare: 4, uncommon: 5, common: Infinity });
const ownLimit = (item) => OWN_LIMIT[item.tier] ?? Infinity;

function unit(str) { // hash deterministik → [0,1)
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 100000) / 100000;
}
// Nilai acak halus di waktu t: titik acuan tiap `period` ms, di antaranya diinterpolasi (smoothstep) → harga bergerak terus, bukan loncat
function wave(key, t, period) {
    const x = t / period, k = Math.floor(x), f = x - k, s = f * f * (3 - 2 * f);
    return (unit(`${key}:${k}`) * (1 - s) + unit(`${key}:${k + 1}`) * s - 0.5) * 2; // −1..1
}
const dayKey = (now) => Math.floor((now + WITA) / DAY);
const weekKey = (now) => Math.floor((dayKey(now) + 3) / 7); // pekan mulai Senin

function demandNow(itemId, now) {
    const r = q.get.get(itemId);
    if (!r) return 0;
    return r.demand * Math.pow(0.5, Math.max(0, now - r.updated_at) / DEMAND_HALF_LIFE_MS);
}

// Faktor gelombang + permintaan relatif terhadap harga wajar (mis. 1.07 = +7%); belum termasuk inflasi
function factor(itemId, now = Date.now()) {
    const fast = wave(`f:${itemId}`, now, FAST_SLOT_MS) * FAST_SWING;
    const daily = wave(`d:${itemId}`, now + WITA, DAY) * DAILY_SWING;
    const trend = wave('w', now + WITA, 7 * DAY) * WEEKLY_TREND;
    return 1 + fast + daily + trend + demandNow(itemId, now);
}

// Indeks shop mengikuti gabungan harga seluruh kripto (KRP + MEM). Puncak indeks disimpan,
 // jadi harga dasar shop hanya bergerak naik mengikuti reli kripto dan tidak turun saat koreksi sesaat.
function cryptoShopMultiplier(now = Date.now()) {
    try {
        const rows = q.cryptoPrices.all();
        const prices = new Map(rows.map((a) => [a.asset, a.price]));
        if (!prices.has('KRP') || !prices.has('MEM')) return 10;
        const composite = Math.sqrt(Math.max(0.01, prices.get('KRP') / 2_500_000) * Math.max(0.01, prices.get('MEM') / 120));
        const saved = Number(stmts.getKv.get('shop_crypto_peak')?.value) || 1;
        const lastTick = Number(stmts.getKv.get('shop_crypto_peak_ts')?.value) || 0;
        const tick = Math.floor(now / 60_000) * 60_000;
        const elapsed = tick > lastTick ? (lastTick ? Math.max(1, Math.floor((tick - lastTick) / 60_000)) : 1) : 0;
        const allowedPeak = saved * Math.pow(1.002, Math.min(elapsed, 10_080)); // kenaikan indeks dibatasi 0,2% per menit
        const peak = elapsed ? Math.max(1, saved, Math.min(composite, allowedPeak)) : saved;
        if (tick > lastTick) {
            stmts.setKv.run('shop_crypto_peak_ts', String(tick));
            if (peak > saved) stmts.setKv.run('shop_crypto_peak', String(peak));
        }
        return 10 * peak; // seluruh shop langsung naik 10×, lalu ikut reli gabungan KRP + MEM secara halus
    } catch {
        return 10;
    }
}

// Harga pasar sekarang (realtime): dasar × inflasi (aset langka lebih sensitif) × gelombang/permintaan. Dibatasi batas saldo.
// Nilai pasar tanpa batas atas (dipakai untuk menilai & menjual item di inventory)
const SHOP_PRICE_CAP = 100_000_000; // harga maksimum setiap item shop
function priceRaw(item, now = Date.now()) {
    const raw = item.price * inflasi.itemLevel(item.tier, now) * factor(item.id, now) * cryptoShopMultiplier(now);
    return Math.min(SHOP_PRICE_CAP, Math.max(1, Math.round(raw)));
}
// Harga beli shop tidak boleh melewati 100 juta, termasuk pajak pembelian 6%.
function price(item, now = Date.now()) {
    return Math.min(SHOP_PRICE_CAP, Math.floor(MAX_BALANCE / 1.06), priceRaw(item, now));
}
const sellPrice = (item, now = Date.now()) => Math.max(1, Math.floor(priceRaw(item, now) * SELL_RATIO)); // jual: ikut harga pasar tanpa batas atas

function nudge(itemId, delta, now = Date.now()) {
    const d = Math.max(-DEMAND_CAP, Math.min(DEMAND_CAP, demandNow(itemId, now) + delta));
    q.set.run(itemId, d, now);
}
const recordBuy = (itemId, qty, now) => nudge(itemId, BUY_IMPACT * qty, now);
const recordSell = (itemId, qty, now) => nudge(itemId, -SELL_IMPACT * qty, now);

// null jika boleh; kalau tidak, pesan penolakan. owned = jumlah yang sudah dimiliki.
function limitError(item, owned, qty) {
    const lim = ownLimit(item);
    if (qty + owned <= lim) return null;
    const room = Math.max(0, lim - owned);
    return `🚫 *${item.name}* termasuk tier langka: maksimal boleh dimiliki *${lim}* buah.\nKamu punya ${owned}${room > 0 ? `, masih bisa beli ${room} lagi` : ', sudah mencapai batas'}.`;
}

// ---- Pasar item non-shop (hasil mancing/panen/tambang/dungeon/gacha) ----
// Harga = nilai dasar × inflasi × gelombang/permintaan × faktor suplai. Suplai = total item itu yang dipegang semua pemain:
// makin banyak yang menyimpan, makin murah; makin langka (sedikit yang punya), makin mahal.
const NORMAL_STOCK = Object.freeze({ common: 8, uncommon: 5, rare: 3, epic: 2, legendary: 1, mythic: 0.5 }); // jumlah "wajar" per pemain
const SUPPLY_EXP = 0.25;
const SUPPLY_MIN = 0.6, SUPPLY_MAX = 1.2;
const HELD_TTL_MS = 30_000;
const heldQ = db.prepare('SELECT item_id, SUM(quantity) AS n FROM inventory WHERE quantity > 0 GROUP BY item_id');
let heldCache = { t: -Infinity, map: new Map() };
function heldOf(itemId, now) {
    if (Math.abs(now - heldCache.t) > HELD_TTL_MS) heldCache = { t: now, map: new Map(heldQ.all().map((r) => [r.item_id, r.n])) };
    return heldCache.map.get(itemId) || 0;
}
const refreshSupply = () => { heldCache = { t: -Infinity, map: new Map() }; };

function supplyFactor(itemId, tier, now = Date.now()) {
    const pop = Math.max(3, inflasi.state(now).pop);
    const x = (heldOf(itemId, now) + 1) / (pop * (NORMAL_STOCK[tier] || 5));
    return Math.min(SUPPLY_MAX, Math.max(SUPPLY_MIN, Math.pow(x, -SUPPLY_EXP)));
}

// Harga pasar sebuah item non-shop saat ini. base = nilai dasar item.
function marketPrice(itemId, base, now = Date.now()) {
    const p = base * inflasi.level(now) * factor(itemId, now) * supplyFactor(itemId, tierForValue(base), now);
    return Math.max(1, Math.round(p)); // tanpa batas atas
}
// Perubahan harga item non-shop dalam 24 jam (suplai dianggap sama, jadi yang terlihat gelombang + permintaan)
const marketChange = (itemId, base, now = Date.now()) => marketPrice(itemId, base, now) / marketPrice(itemId, base, now - DAY) - 1;

// Indeks sektor: rata-rata (tertimbang nilai dasar) harga pasar item dibanding harga wajarnya tanpa inflasi, dipakai harga saham di lib/trading.js.
// 1,00 = harga item sedang normal; >1 = item sektor itu sedang mahal (permintaan tinggi/langka), <1 = murah.
function sectorIndex(list, now = Date.now()) {
    const lv = inflasi.level(now);
    let num = 0, den = 0;
    for (const i of list) { num += (marketPrice(i.id, i.value, now) / (i.value * lv)) * i.value; den += i.value; }
    return den ? num / den : 1;
}

// Perubahan harga dalam 24 jam terakhir
function change(item, now = Date.now()) { return priceRaw(item, now) / priceRaw(item, now - DAY) - 1; }
const arrow = (pct) => (pct > 0.005 ? `▲ ${(pct * 100).toFixed(1)}%` : pct < -0.005 ? `▼ ${(Math.abs(pct) * 100).toFixed(1)}%` : '▬ stabil');

module.exports = { SHOP_PRICE_CAP, sectorIndex, priceRaw, marketPrice, marketChange, supplyFactor, refreshSupply, NORMAL_STOCK, price, sellPrice, factor, change, arrow, recordBuy, recordSell, ownLimit, limitError, getShopItem, SHOP_ITEMS, OWN_LIMIT, SELL_RATIO, weekKey, dayKey, cryptoShopMultiplier };
