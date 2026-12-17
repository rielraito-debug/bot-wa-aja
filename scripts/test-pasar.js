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
    const my = byTier('mythic'); await minigame.cmdSell(sock, m(1), [my.id, '1']); assert.strictEqual(owned(1, my.id), 0);
    give(1, MAX_BALANCE); await shop.cmdBuy(sock, m(1), [my.id, '1']); assert.strictEqual(owned(1, my.id), 1);

    // harga pasar: berubah tiap hari, tetap dalam rentang wajar, tidak melebihi batas saldo
    const base = Date.UTC(2028, 5, 1, 0, 0); // jauh di depan: pengaruh permintaan dari pembelian di atas sudah memudar
    const prices = new Set();
    for (let d = 0; d < 30; d++) {
        const t = base + d * 86400_000;
        for (const it of items.SHOP_ITEMS) {
            const p = pasar.price(it, t);
            assert.ok(p >= it.price * 0.8 && p <= Math.min(MAX_BALANCE, it.price * 1.2), `${it.id} hari ${d}: ${p}`);
            if (it.id === cm.id) prices.add(p);
        }
    }
    assert.ok(prices.size > 5, 'harga berubah dari hari ke hari');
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
    await minigame.cmdSell(sock, m(5), [gm.id, '1']); assert.strictEqual(bal(5) - b2, gm.value, 'item game dijual penuh');

    // lelang: tidak bisa menawar kalau melewati batas kepemilikan
    give(6, MAX_BALANCE); give(7, MAX_BALANCE);
    const myth2 = items.SHOP_ITEMS.filter((i) => i.tier === 'mythic')[1];
    stmts.addItem.run(jid(7), myth2.id, 1);
    await auction.cmdLelang(sock, m(7), [myth2.id, '1', '1000', '30']);
    stmts.addItem.run(jid(6), items.SHOP_ITEMS.filter((i) => i.tier === 'mythic')[1].id, 1); // 6 sudah punya 1 mythic itu
    const aid = db.prepare('SELECT id FROM auctions ORDER BY id DESC LIMIT 1').get().id;
    await auction.cmdBid(sock, m(6), [String(aid), '2000']);
    assert.ok(/maksimal boleh dimiliki/.test(last()), last());
    console.log('✅ Semua tes pasar lolos');
})().catch((e) => { console.error('❌ pasar', e); process.exit(1); });
