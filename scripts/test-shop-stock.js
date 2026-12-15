// Tes stok global item shop pada database sementara. Jalankan: node scripts/test-shop-stock.js
// Tidak bergantung pada harga item: saldo diset sangat besar lewat SQL langsung.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'shop-stock-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const { cmdShop, cmdBuy, getRemainingStock } = require('../lib/shop');
const items = require('../lib/items');

const jidOf = (n) => `${n}@s.whatsapp.net`;
const setBal = (n, v) => { economy.ensureUser(jidOf(n)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jidOf(n)); };
const bal = (n) => stmts.getEconomy.get(jidOf(n)).balance;
const inv = (n, id) => (stmts.getItem.get(jidOf(n), id) || { quantity: 0 }).quantity;
const ctx = (n) => { const out = []; return { out, sock: { sendMessage: async (_t, m) => out.push(m.text) }, msg: { key: { remoteJid: 'g@g.us', participant: jidOf(n) } } }; };
const buy = async (n, id, qty) => { const c = ctx(n); await cmdBuy(c.sock, c.msg, qty ? [id, String(qty)] : [id]); return c.out[0]; };
const firstOf = (tier) => items.SHOP_ITEMS.find((i) => i.tier === tier);
const RICH = 1_000_000_000_000;

(async () => {
    // 1. batas stok per tier sesuai aturan
    const expected = { common: null, uncommon: 6, rare: 6, epic: 6, legendary: 3, mythic: 1 };
    for (const [tier, limit] of Object.entries(expected)) {
        const list = items.SHOP_ITEMS.filter((i) => i.tier === tier);
        assert(list.length > 0, tier);
        for (const it of list) assert.strictEqual(items.getStockLimit(it), limit, `${it.id} (${tier})`);
    }

    for (const n of [1, 2, 3]) setBal(n, RICH);

    // 2. mitos: stok 1 -> pembeli pertama berhasil, berikutnya HABIS dan saldo tidak terpotong
    const mythic = firstOf('mythic');
    assert((await buy(1, mythic.id)).includes('BERHASIL'));
    assert.strictEqual(bal(1), RICH - mythic.price);
    assert((await buy(2, mythic.id)).includes('HABIS'));
    assert.strictEqual(bal(2), RICH); assert.strictEqual(inv(2, mythic.id), 0);

    // 3. legendaris: stok 3 -> boleh beli 2, lalu minta 2 lagi ditolak dengan info sisa 1
    const leg = firstOf('legendary');
    assert((await buy(1, leg.id, 2)).includes('BERHASIL'));
    const msg = await buy(2, leg.id, 2);
    assert(msg.includes('Sisa stok: *1*'), msg);
    assert.strictEqual(bal(2), RICH);
    assert((await buy(2, leg.id)).includes('BERHASIL'));
    assert((await buy(3, leg.id)).includes('HABIS'));
    assert.strictEqual(getRemainingStock(leg), 0);

    // 4. tier epik/langka/lumayan: stok 6
    for (const tier of ['epic', 'rare', 'uncommon']) {
        const it = firstOf(tier);
        assert((await buy(1, it.id, 6)).includes('BERHASIL'), tier);
        assert((await buy(2, it.id)).includes('HABIS'), tier);
    }

    // 5. umum: unlimited, tidak dicatat di shop_stock
    const common = firstOf('common');
    assert((await buy(1, common.id, 500)).includes('BERHASIL'));
    assert.strictEqual(getRemainingStock(common), Infinity);
    assert.strictEqual(stmts.getStockSold.get(common.id), undefined);

    // 6. saldo kurang tidak mengurangi stok; stok & saldo atomik saat langkah akhir gagal
    const mythic2 = items.SHOP_ITEMS.filter((i) => i.tier === 'mythic')[1];
    setBal(3, 5);
    assert((await buy(3, mythic2.id)).includes('Saldo tidak cukup'));
    assert.strictEqual(getRemainingStock(mythic2), 1);
    setBal(3, RICH);
    const orig = stmts.addItem.run;
    stmts.addItem.run = () => { throw new Error('boom'); };
    await assert.rejects(buy(3, mythic2.id));
    stmts.addItem.run = orig;
    assert.strictEqual(bal(3), RICH, 'saldo ter-rollback');
    assert.strictEqual(getRemainingStock(mythic2), 1, 'stok ter-rollback');

    // 7. .shop menampilkan sisa stok / HABIS / ∞ dan menyembunyikan .beli untuk yang habis
    const c = ctx(1);
    await cmdShop(c.sock, c.msg, []);
    const text = c.out[0];
    assert(text.includes('HABIS') && text.includes('Stok: ∞') && text.includes('Sisa stok:'), text);
    assert(!text.includes(`.beli ${mythic.id}`), 'item habis tidak menampilkan perintah beli');
    assert(text.includes(`.beli ${mythic2.id}`), 'item masih ada tetap tampil');

    console.log('✅ Semua tes stok shop lolos');
})().catch((e) => { console.error(e); process.exit(1); });
