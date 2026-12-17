// Tes inflasi: indeks dari uang beredar, harga lengket, aset langka lebih sensitif, batas, reset, dan dampak ke shop/gacha. Jalankan: npm run test:inflasi
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'inflasi-test-')); process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const inflasi = require('../lib/inflasi');
const pasar = require('../lib/pasar');
const items = require('../lib/items');
const gacha = require('../lib/gacha');

const jid = (n) => `${n}@s.whatsapp.net`;
const setAll = (v, n = 6) => { for (let i = 1; i <= n; i++) { economy.ensureUser(jid(i)); db.prepare('UPDATE economy SET balance=?, bank=0 WHERE user_jid=?').run(v, jid(i)); } };
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} vs ${b}`);
const H = 3600_000, D = 24 * H;
const out = []; const sock = { sendMessage: async (to, c) => { out.push(c.text); } };
const mk = (n) => ({ key: { remoteJid: '1@g.us', participant: jid(n) }, message: {} });

(async () => {
    const T0 = Date.UTC(2030, 0, 1);
    // ekonomi kosong → harga normal
    assert.strictEqual(inflasi.level(T0), 1);
    // acuan diambil saat ada ≥3 pemain berharta; indeks mulai 1,00
    setAll(100_000);
    near(inflasi.level(T0 + 10 * 60_000), 1, 1e-9, 'awal 1,00');
    assert.strictEqual(inflasi.state(T0 + 10 * 60_000).ref, 100_000);

    // uang per pemain naik 2× → harga naik pelan (lengket), akhirnya mendekati 2^0,6
    setAll(200_000);
    const t1 = T0 + 20 * 60_000;
    const early = inflasi.level(t1 + 6 * 60_000); // cache 5 menit sudah lewat
    assert.ok(early > 1 && early < 1.02, `lengket: ${early}`);
    near(inflasi.level(T0 + 4 * D), Math.pow(2, inflasi.ELASTISITAS), 0.03, 'mendekati target');
    const P = inflasi.level(T0 + 4 * D);

    // aset langka lebih sensitif saat inflasi
    const lv = (tier) => inflasi.itemLevel(tier, T0 + 4 * D, P);
    assert.ok(lv('mythic') > lv('legendary') && lv('legendary') > lv('epic') && lv('epic') > lv('common'), 'makin langka makin sensitif');
    near(lv('common'), P, 1e-9, 'item umum = indeks');
    near(lv('mythic'), Math.pow(P, 1.5), 1e-9, 'mitos = indeks^1,5');
    // saat deflasi aset langka turun lebih landai
    assert.ok(inflasi.itemLevel('mythic', 0, 0.8) > inflasi.itemLevel('common', 0, 0.8), 'deflasi: aset langka lebih tahan');

    // harga shop mengikuti inflasi: rasio harga dengan/tanpa inflasi = itemLevel
    const common = items.SHOP_ITEMS.find((i) => i.tier === 'common'), epic = items.SHOP_ITEMS.find((i) => i.tier === 'epic');
    const tt = T0 + 4 * D;
    inflasi._force(1); const base1 = pasar.price(epic, tt), c1 = pasar.price(common, tt + 7 * D);
    inflasi._force(P); const base2 = pasar.price(epic, tt), c2 = pasar.price(common, tt + 7 * D);
    near(base2 / base1, inflasi.itemLevel('epic', tt, P), 0.01, 'harga epik ikut inflasi');
    near(c2 / c1, P, 0.02, 'harga umum ikut inflasi');
    // nilai item game & harga peti gacha ikut inflasi
    const fish = items.allItemMetas().find((i) => i.id === 'ikan_lele');
    inflasi._force(1); const f1 = items.getItemMeta('ikan_lele').value; inflasi._force(2); const f2 = items.getItemMeta('ikan_lele').value;
    near(f2 / f1, 2, 0.01, 'nilai ikan ×2 saat indeks 2');
    assert.strictEqual(items.getItemMeta('ikan_lele').base, require('../lib/minigame').GAMES.mancing.items[0].value, 'nilai dasar tersimpan');
    assert.strictEqual(items.getItemMeta('ikan_lele').tier, items.tierForValue(require('../lib/minigame').GAMES.mancing.items[0].value), 'tier tidak berubah karena inflasi');
    // gacha: harga peti & hadiah naik bersama → RTP tetap
    for (const [k, c] of Object.entries(items.CRATES)) {
        const w = c.drops.reduce((s, d) => s + d.weight, 0), baseRtp = c.drops.reduce((s, d) => s + d.value * d.weight, 0) / w / c.price;
        for (const lvl of [1, 2, 1.37]) {
            inflasi._force(lvl);
            const rtp = c.drops.reduce((s, d) => s + items.getItemMeta(d.id).value * d.weight, 0) / w / gacha.cratePrice(c);
            assert.ok(Math.abs(rtp - baseRtp) < 0.02, `${k} RTP berubah (indeks ${lvl}): ${rtp} vs ${baseRtp}`);
        }
    }
    inflasi._force(2);
    economy.addBalance(jid(1), 5_000_000); db.prepare('UPDATE economy SET balance=1000000 WHERE user_jid=?').run(jid(1));
    const cp = gacha.cratePrice(items.CRATES.bronze);
    await gacha.cmdGacha(sock, mk(1), ['bronze'], {}, {}, () => 0);
    near(1_000_000 - stmts.getEconomy.get(jid(1)).balance, cp, Math.max(5, cp * 0.005), 'harga peti ikut indeks');
    assert.ok(cp > items.CRATES.bronze.price * 1.5, `peti perunggu naik saat indeks 2: ${cp}`);
    inflasi._force(null);

    // satu orang super kaya tidak menggeser harga (maks 5× median)
    inflasi.reset(); setAll(100_000); const tw = T0 + 30 * D; inflasi.level(tw);
    db.prepare('UPDATE economy SET balance=50000000 WHERE user_jid=?').run(jid(1));
    const whale = inflasi.level(tw + 10 * D);
    const expected = Math.pow((5 * 100_000 + inflasi.WHALE_MULT * 100_000) / 6 / 100_000, inflasi.ELASTISITAS);
    near(whale, expected, 0.03, 'pembatas orang kaya (maks 5× median)');

    // deflasi: uang tersedot → harga turun, tidak di bawah MIN_LEVEL
    inflasi.reset(); setAll(1_000_000); const td = T0 + 60 * D; inflasi.level(td);
    setAll(1000); // 1000× lebih sedikit
    near(inflasi.level(td + 20 * D), inflasi.MIN_LEVEL, 1e-6, 'lantai deflasi');
    // inflasi dibatasi MAX_LEVEL
    inflasi.reset(); setAll(1000); const ti = T0 + 100 * D; inflasi.level(ti); setAll(4_000_000);
    near(inflasi.level(ti + 30 * D), inflasi.MAX_LEVEL, 1e-6, 'batas atas inflasi');

    // tren 24 jam tercatat dari log per jam
    inflasi.reset(); setAll(100_000); const tl = T0 + 200 * D; inflasi.level(tl);
    setAll(150_000); inflasi.level(tl + 12 * H); inflasi.level(tl + 25 * H);
    const ch = inflasi.changeOver(D, tl + 26 * H); assert.ok(ch != null && ch > 0, `tren 24 jam ${ch}`);

    // reset ekonomi mengambil acuan ulang → indeks kembali 1,00
    inflasi.reset(); setAll(10_000); near(inflasi.level(T0 + 300 * D), 1, 1e-9, 'setelah reset');

    // perintah .inflasi
    await inflasi.cmdInflasi(sock, mk(1)); assert.match(out[out.length - 1], /Indeks harga/); assert.match(out[out.length - 1], /Mitos \(maks 1\)/);
    console.log('✅ Semua tes inflasi lolos');
})().catch((e) => { console.error('❌ inflasi', e); process.exit(1); });
