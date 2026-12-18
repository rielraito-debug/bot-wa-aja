// Tes pasar: batas kepemilikan per tier, harga naik-turun, selisih jual, dan lelang. Jalankan: npm run test:pasar
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pasar-test-'));
const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const pasar = require('../lib/pasar');
const items = require('../lib/items');
const shop = require('../lib/shop');
const minigame = require('../lib/minigame');
const auction = require('../lib/auction');
require('../lib/inflasi')._force(1); // tes ini menguji batas & gelombang harga; inflasi diuji terpisah di test-inflasi.js

const out = []; const sock = { sendMessage: async (to, c) => { out.push(c.text); } };
const last = () => out[out.length - 1];
const G = '1@g.us'; const jid = (n) => `${n}@s.whatsapp.net`;
const m = (n) => ({ key: { remoteJid: G, participant: jid(n) }, message: {} });
const give = (n, v) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jid(n)); };
const owned = (n, id) => stmts.getItem.get(jid(n), id)?.quantity || 0;
const bal = (n) => stmts.getEconomy.get(jid(n)).balance;

(async () => {
    // batas per tier
    assert.deepStrictEqual(pasar.OWN_LIMIT, { mythic: 1, legendary: 2, epic: 3, rare: 4, uncommon: 5, common: Infinity });
    const byTier = (t) => items.SHOP_ITEMS.find((i) => i.tier === t);
    give(1, MAX_BALANCE);
    for (const [tier, lim] of [['mythic', 1], ['legendary', 2], ['epic', 3], ['rare', 4], ['uncommon', 5]]) {
        const it = byTier(tier); give(1, MAX_BALANCE);
        for (let i = 0; i < lim; i++) { await shop.cmdBuy(sock, m(1), [it.id, '1']); assert.ok(/BERHASIL/.test(last()), `${tier} #${i + 1}: ${last()}`); give(1, MAX_BALANCE); }
        await shop.cmdBuy(sock, m(1), [it.id, '1']);
        assert.ok(/maksimal boleh dimiliki/.test(last()) && owned(1, it.id) === lim, `${tier} dibatasi ${lim}`);
    }
    // beli banyak sekaligus melebihi batas ditolak tanpa memotong saldo
    const ep = items.SHOP_ITEMS.filter((i) => i.tier === 'epic')[1]; give(2, MAX_BALANCE);
    await shop.cmdBuy(sock, m(2), [ep.id, '4']);
    assert.ok(/maksimal/.test(last()) && owned(2, ep.id) === 0 && bal(2) === MAX_BALANCE, 'tolak 4 > batas 3, saldo utuh');
    await shop.cmdBuy(sock, m(2), [ep.id, '3']); assert.strictEqual(owned(2, ep.id), 3);
    // common unlimited
    const cm = byTier('common'); give(3, 1_000_000);
    await shop.cmdBuy(sock, m(3), [cm.id, '200']); assert.strictEqual(owned(3, cm.id), 200, 'common tidak dibatasi');
    // dijual lalu boleh beli lagi (batas = jumlah yang dimiliki)
    const my = byTier('mythic'); give(1, 1_000_000); await minigame.cmdSell(sock, m(1), [my.id, '1']); assert.strictEqual(owned(1, my.id), 0);
    give(1, MAX_BALANCE); await shop.cmdBuy(sock, m(1), [my.id, '1']); assert.strictEqual(owned(1, my.id), 1);

    // harga pasar: berubah tiap hari, tetap dalam rentang wajar, tidak melebihi batas saldo
    const base = Date.UTC(2028, 5, 1, 0, 0); // jauh di depan: pengaruh permintaan dari pembelian di atas sudah memudar
    const prices = new Set();
    for (let d = 0; d < 30; d++) {
        const t = base + d * 86400_000;
        for (const it of items.SHOP_ITEMS) {
            const p = pasar.price(it, t);
            assert.ok(p >= Math.min(pasar.SHOP_PRICE_CAP, it.price * 0.8) && p <= Math.min(pasar.SHOP_PRICE_CAP, Math.floor(MAX_BALANCE / 1.06), it.price * 1.2), `${it.id} hari ${d}: ${p}`);
            if (it.id === cm.id) prices.add(p);
        }
    }
    assert.ok(prices.size > 5, 'harga berubah dari hari ke hari');
    // batas harga shop 100 juta: tetap berlaku walau inflasi di level tertinggi, dan beli/jual/nilai inventory memakai batas yang sama
    assert.strictEqual(pasar.SHOP_PRICE_CAP, 100_000_000, 'batas harga item shop 100 juta');
    {
        const infl = require('../lib/inflasi'); infl._force(infl.MAX_LEVEL);
        for (let d = 0; d < 30; d++) {
            const t = base + d * 86400_000;
            for (const it of items.SHOP_ITEMS) {
                assert.ok(pasar.price(it, t) <= pasar.SHOP_PRICE_CAP, `${it.id} beli ≤ 100jt (hari ${d}): ${pasar.price(it, t)}`);
                assert.ok(pasar.priceRaw(it, t) <= pasar.SHOP_PRICE_CAP, `${it.id} nilai pasar ≤ 100jt`);
                assert.ok(pasar.sellPrice(it, t) <= pasar.SHOP_PRICE_CAP * pasar.SELL_RATIO, `${it.id} jual ≤ 80jt`);
            }
        }
        const myth = items.SHOP_ITEMS.find((i) => i.tier === 'mythic');
        assert.strictEqual(pasar.price(myth, base), pasar.SHOP_PRICE_CAP, 'item mitos saat inflasi tertinggi menempel di batas 100jt, tidak lebih');
        infl._force(1);
    }
    assert.notStrictEqual(pasar.price(items.SHOP_ITEMS.find((i) => i.tier === 'epic'), base), pasar.price(items.SHOP_ITEMS.find((i) => i.tier === 'epic'), base + 3600_000), 'harga bergerak dalam hitungan jam (realtime)');
    { const e = items.SHOP_ITEMS.find((i) => i.tier === 'epic'); let maxStep = 0; for (let m = 0; m < 600; m += 1) maxStep = Math.max(maxStep, Math.abs(pasar.price(e, base + (m + 1) * 60_000) / pasar.price(e, base + m * 60_000) - 1)); assert.ok(maxStep < 0.01, `harga bergerak halus (loncatan maks per menit ${maxStep})`); }
    // permintaan: banyak dibeli → harga naik, memudar seiring waktu
    const t0 = base + 5 * 86400_000, it0 = byTier('rare');
    const p0 = pasar.price(it0, t0);
    pasar.recordBuy(it0.id, 10, t0);
    assert.ok(pasar.price(it0, t0) > p0, 'permintaan menaikkan harga');
    { const r = pasar.price(it0, t0 + 1000) / p0; assert.ok(r > 1.10 && r < 1.20, `sekitar +15% untuk 10 unit, dapat ${r}`); }
    pasar.recordSell(it0.id, 30, t0); // banyak dijual → turun, batas bawah -30%
    assert.ok(pasar.price(it0, t0) < p0);
    // selisih jual: tidak bisa untung dengan beli lalu jual
    give(5, 1_000_000); const sh = byTier('rare');
    const before = bal(5);
    await shop.cmdBuy(sock, m(5), [sh.id, '1']); await minigame.cmdSell(sock, m(5), [sh.id, '1']);
    assert.ok(bal(5) < before, 'beli-lalu-jual selalu rugi');
    // item hasil game tetap dijual sesuai nilainya
    const gm = items.allItemMetas().find((i) => !i.buyable);
    stmts.addItem.run(jid(5), gm.id, 1); const b2 = bal(5);
    await minigame.cmdSell(sock, m(5), [gm.id, '1']); assert.strictEqual(bal(5) - b2, gm.value - Math.floor(gm.value * 0.06), 'item game dijual setelah pajak 6%');

    // lelang: tidak bisa menawar kalau melewati batas kepemilikan
    give(6, MAX_BALANCE); give(7, MAX_BALANCE);
    const myth2 = items.SHOP_ITEMS.filter((i) => i.tier === 'mythic')[1];
    stmts.addItem.run(jid(7), myth2.id, 1);
    await auction.cmdLelang(sock, m(7), [myth2.id, '1', '1000', '30']);
    stmts.addItem.run(jid(6), items.SHOP_ITEMS.filter((i) => i.tier === 'mythic')[1].id, 1); // 6 sudah punya 1 mythic itu
    const aid = db.prepare('SELECT id FROM auctions ORDER BY id DESC LIMIT 1').get().id;
    await auction.cmdBid(sock, m(6), [String(aid), '2000']);
    assert.ok(/maksimal boleh dimiliki/.test(last()), last());

    // ---- pasar item non-shop (inventory): suplai & permintaan ----
    pasar.refreshSupply();
    const fishId = 'ikan_lele', fishBase = items.getItemMeta(fishId).base, tn = Date.now() + 40 * 86400_000;
    const sup0 = pasar.supplyFactor(fishId, items.tierForValue(fishBase), tn);
    for (let i = 20; i < 40; i++) stmts.addItem.run(jid(i), fishId, 500); // 10.000 ikan lele beredar
    pasar.refreshSupply();
    const sup1 = pasar.supplyFactor(fishId, items.tierForValue(fishBase), tn);
    assert.ok(sup1 < sup0, `banyak yang menyimpan → harga turun (${sup0} → ${sup1})`);
    assert.ok(sup1 >= 0.6 && sup0 <= 1.2, 'faktor suplai dibatasi 0,6–1,2');
    assert.ok(pasar.marketPrice(fishId, fishBase, tn) < Math.round(fishBase * 1.3), 'harga tidak liar');
    // item yang sama tapi sedikit yang punya → relatif lebih mahal dari yang banyak beredar
    const rareId = 'gc_telur_naga', rareBase = items.getItemMeta(rareId).base;
    assert.ok(pasar.supplyFactor(rareId, items.tierForValue(rareBase), tn) > sup1, 'item langka/sedikit beredar lebih mahal');
    // menjual banyak menurunkan harga item itu; inventory menampilkan tren
    stmts.addItem.run(jid(8), fishId, 40); const pBefore = pasar.marketPrice(fishId, fishBase, Date.now());
    await minigame.cmdSell(sock, m(8), [fishId, '40']);
    assert.ok(/Harga jual pasar/.test(last()), 'pesan jual menampilkan harga pasar');
    assert.ok(pasar.marketPrice(fishId, fishBase, Date.now()) < pBefore, 'dijual banyak → harga turun');
    stmts.addItem.run(jid(8), fishId, 1); await minigame.cmdInventory(sock, m(8), []);
    assert.ok(/[▲▼▬]/.test(last()) && /Panah = tren harga/.test(last()), 'inventory menampilkan tren harga');
    // jual massal juga menekan harga
    const pB2 = pasar.marketPrice(fishId, fishBase, Date.now());
    stmts.addItem.run(jid(8), fishId, 30); await minigame.cmdSell(sock, m(8), ['all', 'ikan', 'ya']);
    assert.ok(/JUAL MASSAL BERHASIL/.test(last()), last());
    assert.ok(pasar.marketPrice(fishId, fishBase, Date.now()) < pBefore, 'setelah dijual banyak, harga tetap tertekan');

    // ---- nilai inventory & harga jual juga dibatasi 100jt (sama dengan harga beli, supaya tidak ada celah beli murah-jual mahal) ----
    {
        const inflasi = require('../lib/inflasi'); const mythic = byTier('mythic'); const tt = Date.now();
        inflasi._force(3);
        const raw = pasar.priceRaw(mythic, tt);
        assert.strictEqual(raw, pasar.SHOP_PRICE_CAP, `harga pasar mitos dipotong di 100jt (${raw})`);
        assert.strictEqual(pasar.price(mythic, tt), pasar.SHOP_PRICE_CAP, 'harga beli shop = batas 100jt');
        assert.strictEqual(items.getItemMeta(mythic.id).value, raw, 'nilai inventory = harga pasar yang sudah dibatasi');
        assert.strictEqual(items.getItemMeta(mythic.id).base, mythic.price);
        // beli lalu jual di inflasi tertinggi tetap rugi (tidak bisa cetak uang lewat selisih harga)
        assert.ok(pasar.sellPrice(mythic, tt) < pasar.price(mythic, tt), 'jual < beli di batas atas');
        // harga jual melebihi ruang saldo ditolak (tidak hangus diam-diam), item tetap utuh
        stmts.addItem.run(jid(9), mythic.id, 1); give(9, MAX_BALANCE - 1000);
        await minigame.cmdSell(sock, m(9), [mythic.id, '1']);
        assert.ok(/melebihi batas/.test(last()) && owned(9, mythic.id) === 1 && bal(9) === MAX_BALANCE - 1000, last());
        inflasi._force(1);
        // naik di bawah batas: nilai & harga jual ikut naik tanpa terpotong
        const my2 = byTier('epic'); inflasi._force(2.5);
        assert.ok(items.getItemMeta(my2.id).value > my2.price * 2, 'nilai epik ikut naik tinggi');
        inflasi._force(1);
    }
    console.log('✅ Semua tes pasar lolos');
})().catch((e) => { console.error('❌ pasar', e); process.exit(1); });
