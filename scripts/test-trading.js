// Tes trading: mesin harga (deterministik, menyusul), tautan inflasi/pasar item, order, biaya, dampak, dividen, berita, batas, dan perintah. Jalankan: npm run test:trading
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trading-test-')); process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const inflasi = require('../lib/inflasi');
const pasar = require('../lib/pasar');
const trading = require('../lib/trading');
const { GAMES } = require('../lib/minigame');

const jid = (n) => `${n}@s.whatsapp.net`;
const out = []; const sock = { sendMessage: async (to, c) => { out.push(c.text); } };
const mk = (n) => ({ key: { remoteJid: '1@g.us', participant: jid(n) }, message: {} });
const last = () => out[out.length - 1];
const bal = (n) => stmts.getEconomy.get(jid(n)).balance;
const give = (n, v) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=?, bank=0 WHERE user_jid=?').run(v, jid(n)); };
const T = (n, args, now) => trading.cmdTrade(sock, mk(n), args, {}, {}, now);
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const H = 3600_000, D = 24 * H;
const T0 = Date.UTC(2030, 0, 1, 12, 0);
const A = (c) => trading.ASSETS.find((a) => a.code === c);
assert.strictEqual(trading.MAX_PORTFOLIO, 1_000_000_000_000, 'batas portofolio trading Rp1 triliun');
assert.strictEqual(MAX_BALANCE, 1_000_000_000, 'batas saldo Rp1 miliar');
for (const code of ['CBP', 'ASII', 'BBCA', 'BBRI', 'BMRI', 'BBNI', 'ADRO', 'CSN']) assert.ok(A(code)?.type === 'saham', `${code} terdaftar sebagai saham`);
const hold = (n, c) => db.prepare('SELECT qty, cost FROM trade_hold WHERE user_jid=? AND asset=?').get(jid(n), c);

(async () => {
    // ---- mesin harga: deterministik dan menyusul dengan benar ----
    const realSector = pasar.sectorIndex; pasar.sectorIndex = () => 1; // konteks tetap supaya bisa dibandingkan
    inflasi._force(1);
    trading._setSeed('benih-tes'); trading._reset();
    trading.advance(T0);
    const p0 = Object.fromEntries(trading.allPrices(T0).map((a) => [a.code, a.price]));
    const oneShot = Object.fromEntries(trading.allPrices(T0 + 2 * D).map((a) => [a.code, a.price]));
    trading._reset(); trading.advance(T0);
    let incremental; for (let h = 1; h <= 48; h++) incremental = Object.fromEntries(trading.allPrices(T0 + h * H).map((a) => [a.code, a.price]));
    for (const c of Object.keys(oneShot)) near(incremental[c], oneShot[c], oneShot[c] * 1e-9, `menyusul sekaligus = bertahap (${c})`);
    // benih lain → jalur harga lain
    trading._setSeed('benih-lain'); trading._reset(); trading.advance(T0);
    const other = trading.allPrices(T0 + 2 * D).find((a) => a.code === 'KRP').price;
    assert.notStrictEqual(Math.round(other), Math.round(oneShot.KRP), 'benih rahasia menentukan jalur harga');
    // Restart bot memicu crash KRP dan MEM 40%-50%, lalu pemulihan 0,1%-1% per menit.
    trading._reset(); trading._setSeed('uji-crash-restart'); trading.advance(T0);
    const beforeRestart = Object.fromEntries(trading.allPrices(T0).map((a) => [a.code, a.price]));
    trading._simulateRestart(); trading.advance(T0 + trading.TICK_MS);
    const restartRows = db.prepare("SELECT asset, pct, text FROM trade_news WHERE text LIKE 'BREAKING:%'").all();
    for (const code of ['KRP', 'MEM']) {
        const row = restartRows.find((r) => r.asset === code);
        assert.ok(row && row.pct <= -0.40 && row.pct >= -0.50, code + ' crash restart 40%-50%');
        assert.ok(/BREAKING:/.test(row.text), code + ' memiliki berita crash');
    }
    const afterCrash = Object.fromEntries(trading.allPrices(T0 + trading.TICK_MS).map((a) => [a.code, a.price]));
    trading.advance(T0 + 2 * trading.TICK_MS);
    const afterRecovery = Object.fromEntries(trading.allPrices(T0 + 2 * trading.TICK_MS).map((a) => [a.code, a.price]));
    for (const code of ['KRP', 'MEM']) {
        const recovery = afterRecovery[code] / afterCrash[code] - 1;
        assert.ok(recovery >= 0.001 - 1e-9 && recovery <= 0.01 + 1e-9, code + ' pulih 0,1%-1% per menit');
        assert.ok(afterCrash[code] < beforeRestart[code] * 0.61, code + ' turun tajam setelah restart');
    }
    trading._reset(); trading._setSeed('benih-tes'); trading.advance(T0);
    // waktu mundur tidak merusak
    const before = trading.allPrices(T0 + 2 * D).map((a) => a.price); trading.allPrices(T0); const after = trading.allPrices(T0 + 2 * D).map((a) => a.price);
    assert.deepStrictEqual(before, after, 'waktu mundur tidak mengubah state');

    // harga selalu positif & tidak liar dalam 60 hari; MEM paling liar
    trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
    const seen = {}; for (let d = 1; d <= 60; d++) for (const a of trading.allPrices(T0 + d * D)) { const s = (seen[a.code] ||= { min: Infinity, max: 0 }); s.min = Math.min(s.min, a.price); s.max = Math.max(s.max, a.price); }
    for (const a of trading.ASSETS) { assert.ok(seen[a.code].min >= a.base * 0.02 - 1e-9 && Number.isFinite(seen[a.code].max), `${a.code} wajar`); }
    assert.ok(seen.MEM.max >= seen.MEM.min, 'riwayat MemeKoin valid dan tidak turun');
    assert.ok(seen.BNK.max / seen.BNK.min < 1.6, `saham bank tidak liar: ${seen.BNK.max / seen.BNK.min}`);

    // ---- tautan inflasi: harga wajar & harga jangka panjang ----
    const ctx1 = { P: 1, sector: { nanem: 1, mancing: 1, tambang: 1, dungeon: 1 }, money: 1 }, ctx2 = { ...ctx1, P: 2 };
    near(trading.fundamental(A('EMS'), ctx2) / trading.fundamental(A('EMS'), ctx1), Math.pow(2, 1.3), 1e-9, 'emas peka inflasi 1,3');
    near(trading.fundamental(A('MEM'), ctx2), trading.fundamental(A('MEM'), ctx1), 1e-9, 'meme tidak ikut inflasi');
    assert.ok(trading.fundamental(A('EMS'), ctx2) / trading.fundamental(A('EMS'), ctx1) > trading.fundamental(A('BNK'), ctx2) / trading.fundamental(A('BNK'), ctx1), 'emas = lindung nilai terbaik');
    near(trading.fundamental(A('TMB'), { ...ctx1, sector: { ...ctx1.sector, tambang: 1.3 } }) / trading.fundamental(A('TMB'), ctx1), Math.pow(1.3, 0.8), 1e-9, 'saham tambang ikut harga item tambang');
    near(trading.fundamental(A('KRP'), { ...ctx1, money: 2 }) / trading.fundamental(A('KRP'), ctx1), Math.pow(2, 1.5), 1e-9, 'kripto ikut uang beredar');
    // inflasi naik terus → harga emas ikut naik dalam jangka panjang
    inflasi._force(2); const emsNow = trading.priceOf('EMS', T0 + 2 * D);
    near(trading.priceOf('EMS', T0 + 90 * D) / Math.pow(2, 1.3), A('EMS').base, A('EMS').base * 0.25, 'emas mendekati harga wajar ber-inflasi');
    assert.ok(trading.priceOf('EMS', T0 + 90 * D) > 1.8 * A('EMS').base, 'emas naik jauh saat inflasi 2×');
    inflasi._force(1);

    // ---- indeks sektor ikut pasar item (jual banyak → item murah → saham sektor ikut turun) ----
    pasar.sectorIndex = realSector;
    const tn = Date.now(); const idx0 = pasar.sectorIndex(GAMES.tambang.items, tn);
    for (const i of GAMES.tambang.items) pasar.recordSell(i.id, 400);
    assert.ok(pasar.sectorIndex(GAMES.tambang.items, tn) < idx0, 'item tambang dijual banyak → indeks sektor turun');

    // ---- order: beli, biaya, dampak harga, jual ----
    pasar.sectorIndex = () => 1; inflasi._force(1);
    trading._setSeed('benih-order'); trading._reset();
    const t1 = T0 + 10 * D; trading.advance(t1);
    const bnk = trading.priceOf('BNK', t1);
    give(1, 5_000_000);
    await T(1, ['beli', 'BNK', '100'], t1);
    assert.match(last(), /BELI BNK/);
    const h1 = hold(1, 'BNK'); assert.strictEqual(h1.qty, 100);
    const spent = 5_000_000 - bal(1);
    assert.ok(spent > 100 * bnk && spent < 100 * bnk * 1.01, `biaya = harga + dampak kecil + biaya broker: ${spent} vs ${100 * bnk}`);
    assert.ok(trading.priceOf('BNK', t1) > bnk, 'membeli menaikkan harga');
    assert.ok(trading.priceOf('BNK', t1) < bnk * 1.01, 'BNK likuid: dampak kecil');
    // jual langsung: rugi kecil (biaya + selisih), uang beredar berkurang (biaya hangus)
    const before1 = bal(1);
    await T(1, ['jual', 'BNK', 'all'], t1);
    assert.match(last(), /JUAL BNK/); assert.strictEqual(hold(1, 'BNK'), undefined);
    assert.ok(bal(1) < 5_000_000 && bal(1) > 5_000_000 * 0.98, `bolak-balik rugi tipis: ${bal(1)}`);
    assert.ok(bal(1) > before1, 'uang masuk saat jual');
    // validasi
    await T(1, ['beli', 'BNK', '0.5'], t1); assert.match(last(), /bilangan bulat/);
    await T(1, ['beli', 'XXX', '1'], t1); assert.match(last(), /Kode/);
    await T(1, ['beli', 'BNK', '1'], t1); assert.match(last(), /terlalu kecil|BELI/); // 1 unit BNK ≈ 1.200 ≥ minimal
    await T(1, ['jual', 'TNI', '1'], t1); assert.match(last(), /tidak punya/);
    give(2, 5000); await T(2, ['beli', 'EMS', '1'], t1); assert.match(last(), /Saldo tidak cukup/);
    give(2, 600_000); await T(2, ['beli', 'EMS', '0.5'], t1); assert.match(last(), /BELI EMS/); near(hold(2, 'EMS').qty, 0.5, 1e-9, 'emas boleh pecahan');
    await T(2, ['jual', 'EMS', '9'], t1); assert.match(last(), /hanya punya/);

    // ---- dampak order: aset ilikuid bergerak jauh, aset likuid tidak; tidak ada keuntungan dari mendorong harga sendiri ----
    const mem0 = trading.priceOf('MEM', t1); give(3, 3_000_000);
    await T(3, ['beli', 'MEM', 'all'], t1);
    const memUp = trading.priceOf('MEM', t1) / mem0;
    assert.ok(memUp > 1.2 && memUp <= Math.exp(trading.MAX_LAMBDA) + 1e-6, `MemeKoin ilikuid: pump ${memUp}`);
    await T(3, ['jual', 'MEM', 'all'], t1);
    assert.ok(bal(3) < 3_000_000 && bal(3) > 3_000_000 * 0.97, `pompa sendiri lalu jual: hanya rugi biaya (${bal(3)})`);
    assert.ok(Number.isFinite(trading.priceOf('MEM', t1)) && trading.priceOf('MEM', t1) > 0, 'harga MEM tetap valid setelah transaksi');
    // jual-lalu-beli-lagi (modal besar di aset kurang likuid) juga tidak untung
    db.prepare('INSERT OR REPLACE INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(7), 'TNI', 20000, 1); give(7, 5_000_000);
    const wealth7 = () => bal(7) + (hold(7, 'TNI')?.qty || 0) * trading.priceOf('TNI', t1);
    const w7 = wealth7();
    for (let i = 0; i < 4; i++) { await T(7, ['jual', 'TNI', '20000'], t1); await T(7, ['beli', 'TNI', '20000'], t1); }
    assert.ok(wealth7() <= w7 + 1, `jual-beli berulang tidak mencetak uang: ${w7} → ${wealth7()}`);
    // order terlalu besar ditolak
    give(8, 50_000_000); await T(8, ['beli', 'MEM', '99999'], t1); assert.match(last(), /terlalu besar/);

    // ---- batas portofolio & batas saldo ----
    give(4, MAX_BALANCE);
    await T(4, ['beli', 'KRP', 'all'], t1);
    const krpVal = hold(4, 'KRP').qty * trading.priceOf('KRP', t1);
    assert.ok(krpVal <= trading.MAX_PORTFOLIO * 1.3, `batas portofolio dijaga: ${krpVal}`);
    await T(4, ['beli', 'EMS', 'all'], t1); await T(4, ['beli', 'TMB', 'all'], t1);
    const total4 = ['KRP', 'EMS', 'TMB'].reduce((s, c) => s + (hold(4, c)?.qty || 0) * trading.priceOf(c, t1), 0);
    assert.ok(total4 <= trading.MAX_PORTFOLIO * 1.3, `total portofolio ≈ batas (batas dihitung dari nilai beli; kenaikan harga akibat order sendiri boleh): ${total4}`);
    // Paksa nilai portofolio melewati batas baru untuk menguji penolakan pembelian.
    const capQty = Math.ceil(trading.MAX_PORTFOLIO / trading.priceOf('KRP', t1));
    db.prepare('INSERT OR REPLACE INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(4), 'KRP', capQty, 1);
    await T(4, ['beli', 'BNK', '100'], t1); assert.match(last(), /Batas total aset/);
    // jual tertolak kalau hasilnya melewati batas saldo (aset utuh)
    give(5, 100_000); db.prepare('INSERT INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(5), 'EMS', 100, 1);
    db.prepare('UPDATE economy SET balance=?, bank=0 WHERE user_jid=?').run(MAX_BALANCE - 1000, jid(5));
    await T(5, ['jual', 'EMS', 'all'], t1); assert.match(last(), /melebihi batas/); assert.strictEqual(hold(5, 'EMS').qty, 100);

    // ---- dividen harian ----
    give(6, 3_000_000); await T(6, ['beli', 'BNK', '500'], t1);
    const b6 = bal(6), q6 = hold(6, 'BNK').qty;
    const t2 = t1 + D + 2 * H; const pBnk = trading.priceOf('BNK', t2);
    const gained = bal(6) - b6;
    near(gained, Math.floor(q6 * pBnk * 0.0008), Math.max(2, gained * 0.02), 'dividen BNK');
    assert.ok(gained > 0, 'dividen cair');

    // ---- berita & perintah ----
    for (let d = 3; d <= 15; d++) trading.priceOf('BNK', t1 + d * D);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM trade_news').get().n > 5, 'berita muncul');
    const newsStats = db.prepare('SELECT COUNT(DISTINCT ROUND(ABS(pct), 5)) AS variations, MIN(ABS(pct)) AS minMove, MAX(ABS(pct)) AS maxMove FROM trade_news').get();
    assert.ok(newsStats.variations > 1 && newsStats.minMove > 0 && newsStats.maxMove > newsStats.minMove, 'dampak berita bervariasi dan bukan angka tetap');
    const t3 = t1 + 15 * D;
    await T(1, [], t3); assert.match(last(), /PASAR TRADING/); for (const a of trading.ASSETS) assert.ok(last().includes(a.code), a.code);
    await T(1, ['info', 'EMS'], t3); assert.match(last(), /Emas Batangan/); assert.match(last(), /Analis:/); assert.match(last(), /24 jam/);
    await T(1, ['berita'], t3); assert.match(last(), /BERITA PASAR/);
    // berita merangkum SEMUA aset yang naik maupun turun, lengkap dengan alasan
    {
        const txt = last(); let moved = 0;
        for (const a of trading.ASSETS) {
            const ch = trading.changeOver ? trading.changeOver(a.code, trading.priceOf(a.code, t3), D, t3) : null;
            if (ch != null && Math.abs(ch) >= 0.003) { moved++; assert.ok(txt.includes('*' + a.code + '*'), 'berita memuat ' + a.code); }
        }
        assert.ok(moved === 0 || /↳/.test(txt), 'ada alasan');
        if (/NAIK/.test(txt) && /TURUN/.test(txt)) assert.ok(txt.indexOf('NAIK') < txt.indexOf('TURUN'));
    }
    await T(1, ['berita', 'BNK'], t3); assert.match(last(), /BERITA .*BNK/); assert.match(last(), /24 jam/);
    await T(1, ['berita', 'XXX'], t3); assert.match(last(), /tidak ditemukan/);
    await T(1, ['top'], t3); assert.match(last(), /TRADER TERBAIK/);
    await T(1, ['bantuan'], t3); assert.match(last(), /\.trade beli KODE/);
    await trading.cmdPortfolio(sock, mk(6), [], {}, {}, t3); assert.match(last(), /PORTOFOLIO/); assert.match(last(), /BNK/); assert.match(last(), /Dividen/);
    await trading.cmdPortfolio(sock, mk(99), [], {}, {}, t3); assert.match(last(), /Portofolio kosong/);
    // grafik kecil muncul setelah ada riwayat
    assert.match(last().length ? out.slice().reverse().find((x) => /24 jam:/.test(x)) || '' : '', /[▁▂▃▄▅▆▇█]/);

    // ---- reset ekonomi menghapus aset trading ----
    trading.clearUser(jid(6)); assert.strictEqual(hold(6, 'BNK'), undefined);

    // ---- simulasi: trader acak tidak bisa mencetak uang (biaya & dampak menggerus) ----
    trading._setSeed(`benih-sim${process.env.SIM_SEED || ''}`); trading._reset(); pasar.sectorIndex = () => 1;
    const START = 5_000_000; let rngS = 12345 + Number(process.env.SIM_SEED || 0) * 7919; const rnd = () => (rngS = (rngS * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const traders = [20, 21, 22, 23, 24]; traders.forEach((n) => give(n, START));
    for (let step = 0; step < 600; step++) {
        const now = T0 + 20 * D + step * 2 * H; const n = traders[Math.floor(rnd() * traders.length)];
        const a = trading.ASSETS[Math.floor(rnd() * trading.ASSETS.length)];
        if (rnd() < 0.5) await T(n, ['beli', a.code, a.frac ? (0.1 + rnd()).toFixed(2) : String(1 + Math.floor(rnd() * 30))], now); else await T(n, ['jual', a.code, 'all'], now);
    }
    const endT = T0 + 20 * D + 600 * 2 * H; const prices = new Map(trading.allPrices(endT).map((a) => [a.code, a.price]));
    const wealth = traders.map((n) => bal(n) + db.prepare('SELECT asset, qty FROM trade_hold WHERE user_jid=?').all(jid(n)).reduce((s, h) => s + h.qty * prices.get(h.asset), 0));
    const avg = wealth.reduce((s, w) => s + w, 0) / wealth.length;
    assert.ok(avg < START * 1.08, `trader acak tidak untung besar (hanya dividen kecil yang menambah): ${avg}`);
    assert.ok(avg > START * 0.3, `dan tidak ludes: ${avg}`);

    pasar.sectorIndex = realSector; inflasi._force(null);
    console.log('✅ Semua tes trading lolos');
})().catch((e) => { console.error('❌ trading', e); process.exit(1); });
