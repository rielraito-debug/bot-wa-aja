// Tes trading: aset & indeks, mesin harga (deterministik, menyusul), batas 1%/menit, margin call acak, NVDA/IHSG ikut komponen,
// tautan inflasi/pasar item, order, biaya, dampak, dividen, berita, batas, migrasi aset lama, dan perintah. Jalankan: npm run test:trading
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
const H = 3600_000, D = 24 * H, M = 60_000;
const T0 = Date.UTC(2030, 0, 1, 12, 0);
const A = (c) => trading.ASSETS.find((a) => a.code === c);
const snap = (t) => new Map(trading.allPrices(t).map((a) => [a.code, a.price]));
const hold = (n, c) => db.prepare('SELECT qty, cost FROM trade_hold WHERE user_jid=? AND asset=?').get(jid(n), c);
const TRADING = ['BTC', 'FRX', 'ETH', 'MC'], BANK = ['BRI', 'JPM'], GUILD = ['MNC', 'PTN', 'DGN', 'ADRO'];
const bigRows = () => db.prepare('SELECT ts, asset, pct, text FROM trade_news WHERE pct <= -0.03 ORDER BY id').all();

assert.strictEqual(trading.MAX_PORTFOLIO, 1_000_000_000_000, 'batas portofolio trading Rp1 triliun');
assert.strictEqual(MAX_BALANCE, 1_000_000_000, 'batas saldo Rp1 miliar');

// ---- daftar aset & kelompok sesuai permintaan ----
assert.deepStrictEqual(trading.ASSETS.map((a) => a.code).sort(), [...BANK, 'CSN', ...GUILD, ...TRADING, 'NVDA', 'IHSG'].sort(), 'daftar aset persis sesuai rancangan');
for (const c of BANK) assert.strictEqual(A(c).group, 'bank', `${c} saham bank`);
assert.strictEqual(A('JPM').name.includes('JPMorgan Chase'), true, 'bank dunia = JPMorgan Chase');
assert.strictEqual(A('CSN').group, 'judi', 'CSN saham judi');
for (const c of GUILD) assert.strictEqual(A(c).group, 'guild', `${c} saham guild`);
for (const c of GUILD.filter((x) => x !== 'PTN' || true)) assert.ok(A(c).sector, `${c} mengikuti harga item sektornya`);
assert.deepStrictEqual([A('MNC').sector, A('PTN').sector, A('DGN').sector, A('ADRO').sector], ['mancing', 'nanem', 'dungeon', 'tambang']);
for (const c of TRADING) { assert.strictEqual(A(c).group, 'trading', `${c} grup trading`); assert.ok(A(c).trading && A(c).frac !== undefined, `${c} trading`); }
assert.deepStrictEqual(A('NVDA').index.slice().sort(), TRADING.slice().sort(), 'NVDA = gabungan semua trading');
assert.deepStrictEqual(A('IHSG').index.slice().sort(), [...BANK, 'CSN', ...GUILD].sort(), 'IHSG = gabungan semua bank + guild + judi');
assert.strictEqual(A('NVDA').base - A('IHSG').base, 5000, 'IHSG 5 ribu lebih murah dari NVDA');
assert.ok(trading.TRADING_TICK_MOVE < 0.005 && trading.MARGIN_MAX === 0.5, 'gerak normal < 0,5%/menit (+ berita 0,5% = di bawah 1%); margin call maks 50%');

(async () => {
    // ---- mesin harga: deterministik dan menyusul dengan benar ----
    const realSector = pasar.sectorIndex; pasar.sectorIndex = () => 1; // konteks tetap supaya bisa dibandingkan
    inflasi._force(1);
    trading._setSeed('benih-tes'); trading._reset();
    trading.advance(T0);
    const oneShot = Object.fromEntries([...snap(T0 + 2 * D)]);
    trading._reset(); trading.advance(T0);
    let incremental; for (let h = 1; h <= 48; h++) incremental = Object.fromEntries([...snap(T0 + h * H)]);
    for (const c of Object.keys(oneShot)) near(incremental[c], oneShot[c], oneShot[c] * 1e-9, `menyusul sekaligus = bertahap (${c})`);
    // benih lain → jalur harga lain
    trading._setSeed('benih-lain'); trading._reset(); trading.advance(T0);
    assert.notStrictEqual(Math.round(snap(T0 + 2 * D).get('BTC')), Math.round(oneShot.BTC), 'benih rahasia menentukan jalur harga');
    trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
    // waktu mundur tidak merusak
    const before = trading.allPrices(T0 + 2 * D).map((a) => a.price); trading.allPrices(T0); const after = trading.allPrices(T0 + 2 * D).map((a) => a.price);
    assert.deepStrictEqual(before, after, 'waktu mundur tidak mengubah state');

    // ---- indeks gabungan: NVDA & IHSG selalu = rata-rata komponen (harga ÷ harga dasar) × harga dasar indeks ----
    for (const t of [T0, T0 + 3 * H, T0 + D, T0 + 6 * D]) {
        const p = snap(t);
        for (const ia of trading.ASSETS.filter((a) => a.index)) {
            const expect = ia.base * (ia.index.reduce((s, c) => s + p.get(c) / A(c).base, 0) / ia.index.length);
            near(p.get(ia.code), expect, expect * 1e-9, `${ia.code} = gabungan komponen`);
        }
    }

    // ---- batas 1% per menit untuk grup TRADING (di luar menit margin call), dan margin call bisa memukul NVDA ----
    trading._setSeed('benih-menit'); trading._reset(); trading.advance(T0);
    {
        let prev = snap(T0), worstUp = 0, worstDown = 0, calls = 0;
        for (let k = 1; k <= 4320; k++) { // 3 hari, menit demi menit
            const t = T0 + k * M, cur = snap(t);
            const crashed = new Set(db.prepare('SELECT asset FROM trade_news WHERE ts=? AND pct <= -0.03').all(t).map((r) => r.asset));
            for (const c of TRADING) {
                const ch = cur.get(c) / prev.get(c) - 1;
                if (crashed.has(c)) { calls++; continue; }
                worstUp = Math.max(worstUp, ch); worstDown = Math.min(worstDown, ch);
            }
            prev = cur;
        }
        assert.ok(worstUp <= 0.01 && worstDown >= -0.01, `trading di luar margin call bergerak maks 1%/menit: naik ${worstUp}, turun ${worstDown}`);
        assert.ok(worstUp > 0.0005, 'trading memang bisa naik');
    }

    // ---- margin call acak: waktu acak, besar 3%-50%, NVDA ikut turun, ada cooldown, berita realistis ----
    trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
    const events = new Map(); // "ts:asset" → baris
    const nvdaMargin = new Map(); // berita > 7 hari dibersihkan, jadi dikumpulkan selama simulasi
    for (let d = 1; d <= 30; d++) { snap(T0 + d * D); for (const r of bigRows()) events.set(`${r.ts}:${r.asset}`, r); for (const r of db.prepare("SELECT ts, pct FROM trade_news WHERE asset='NVDA' AND text LIKE '%margin call%'").all()) nvdaMargin.set(r.ts, r.pct); }
    const crashes = [...events.values()].filter((r) => TRADING.includes(r.asset)).sort((x, y) => x.ts - y.ts);
    assert.ok(crashes.length >= 20, `margin call/down muncul secara acak dalam sebulan: ${crashes.length}`);
    for (const r of crashes) assert.ok(r.pct <= -0.03 + 1e-9 && r.pct >= -0.5 - 1e-9, `jatuh 3%-50%: ${r.pct}`);
    assert.ok(crashes.some((r) => r.pct <= -0.3), 'ada yang jatuh dalam (≥30%)');
    assert.ok(crashes.every((r) => /MARGIN CALL|BREAKING|Kepanikan|Pompa harga|Gelombang jual|Lonjakan volatilitas|EFEK DOMINO/.test(r.text)), 'berita margin call/down realistis & beralasan');
    const times = [...new Set(crashes.map((r) => r.ts))].sort((a, b) => a - b), gaps = times.slice(1).map((x, i) => x - times[i]);
    assert.ok(new Set(gaps).size > times.length / 2, 'jarak antar kejadian bervariasi (acak)');
    assert.ok(times.every((x) => x % M === 0), 'kejadian jatuh pada tick menit');
    for (const c of TRADING) { const ts = crashes.filter((r) => r.asset === c).map((r) => r.ts); for (let i = 1; i < ts.length; i++) assert.ok(ts[i] - ts[i - 1] >= trading.MARGIN_COOLDOWN_MS, `${c} cooldown margin call`); }
    // NVDA (gabungan trading) ikut turun tiap ada trading jatuh; IHSG tidak terpengaruh margin call
    for (const ts of times) assert.ok(nvdaMargin.get(ts) < 0, 'NVDA ikut turun saat trading jatuh');
    // jalur berbeda untuk benih berbeda → waktu kejadian berbeda
    trading._setSeed('benih-lain'); trading._reset(); trading.advance(T0);
    for (let d = 1; d <= 10; d++) snap(T0 + d * D);
    const otherTimes = new Set(bigRows().filter((r) => TRADING.includes(r.asset)).map((r) => r.ts));
    assert.ok(![...otherTimes].every((x) => times.includes(x)) || otherTimes.size === 0, 'benih lain → waktu margin call lain');

    // ---- detail satu kejadian: jatuh pas di menitnya, NVDA ikut, lalu pulih bertahap (maks 1%/menit) ----
    {
        const ev = crashes.find((r) => r.asset === 'MC') || crashes[0], te = ev.ts, c = ev.asset;
        trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
        for (let t = T0 + D; t < te - 10 * M; t += D) snap(t);
        snap(te - 10 * M); trading.allPrices(te - 2 * M);
        const pre = snap(te - M), at = snap(te), nvPre = pre.get('NVDA'), nvAt = at.get('NVDA');
        assert.ok(at.get(c) / pre.get(c) - 1 < -0.025, `${c} jatuh tepat di menit kejadian (${at.get(c) / pre.get(c) - 1})`);
        assert.ok(nvAt < nvPre, 'NVDA turun di menit yang sama');
        let prev = at.get(c), up = 0, max = 0;
        for (let k = 1; k <= 12 * 60; k++) { const cur = snap(te + k * M).get(c), ch = cur / prev - 1; if (ch > 0) up++; max = Math.max(max, ch); prev = cur; }
        assert.ok(prev > at.get(c) * 1.01, `${c} pulih setelah margin call (${at.get(c)} → ${prev})`);
        assert.ok(max <= 0.01, `pemulihan maks 1%/menit: ${max}`);
        assert.ok(up > 60, 'pemulihan bertahap');
    }

    // ---- harga selalu positif & tidak liar dalam 60 hari ----
    trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
    const seen = {}; for (let d = 1; d <= 60; d++) for (const a of trading.allPrices(T0 + d * D)) { const s = (seen[a.code] ||= { min: Infinity, max: 0 }); s.min = Math.min(s.min, a.price); s.max = Math.max(s.max, a.price); }
    for (const a of trading.ASSETS) { assert.ok(seen[a.code].min >= a.base * 0.02 - 1e-9 && Number.isFinite(seen[a.code].max), `${a.code} wajar`); }
    assert.ok(seen.BRI.max / seen.BRI.min < 1.6, `saham bank tidak liar: ${seen.BRI.max / seen.BRI.min}`);
    assert.ok(seen.BTC.max / seen.BTC.min < 20, `BTC tidak meledak: ${seen.BTC.max / seen.BTC.min}`);
    assert.ok(seen.NVDA.max < A('NVDA').base * 20 && seen.MC.max < A('MC').base * 1000, 'tidak ada pertumbuhan majemuk liar (penyebab harga shop 600jt dulu)');

    // ---- tautan inflasi: harga wajar & harga jangka panjang ----
    const ctx1 = { P: 1, sector: { nanem: 1, mancing: 1, tambang: 1, dungeon: 1 }, money: 1 }, ctx2 = { ...ctx1, P: 2 };
    near(trading.fundamental(A('BRI'), ctx2) / trading.fundamental(A('BRI'), ctx1), Math.pow(2, 0.9), 1e-9, 'bank peka inflasi 0,9');
    near(trading.fundamental(A('MC'), ctx2), trading.fundamental(A('MC'), ctx1), 1e-9, 'meme tidak ikut inflasi');
    near(trading.fundamental(A('ADRO'), { ...ctx1, sector: { ...ctx1.sector, tambang: 1.3 } }) / trading.fundamental(A('ADRO'), ctx1), Math.pow(1.3, 0.8), 1e-9, 'saham tambang ikut harga item tambang');
    near(trading.fundamental(A('BTC'), { ...ctx1, money: 2 }) / trading.fundamental(A('BTC'), ctx1), Math.pow(2, 1.5), 1e-9, 'Bitcoin ikut uang beredar');
    inflasi._force(2);
    assert.ok(trading.priceOf('JPM', T0 + 90 * D) > 1.5 * A('JPM').base, 'bank naik jauh saat inflasi 2×');
    near(trading.priceOf('JPM', T0 + 90 * D) / Math.pow(2, 0.8), A('JPM').base, A('JPM').base * 0.3, 'bank mendekati harga wajar ber-inflasi');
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
    const bri = trading.priceOf('BRI', t1);
    give(1, 5_000_000);
    await T(1, ['beli', 'BRI', '100'], t1);
    assert.match(last(), /BELI BRI/);
    const h1 = hold(1, 'BRI'); assert.strictEqual(h1.qty, 100);
    const spent = 5_000_000 - bal(1);
    assert.ok(spent > 100 * bri && spent < 100 * bri * 1.01, `biaya = harga + dampak kecil + biaya broker: ${spent} vs ${100 * bri}`);
    assert.ok(trading.priceOf('BRI', t1) > bri, 'membeli menaikkan harga');
    assert.ok(trading.priceOf('BRI', t1) < bri * 1.01, 'BRI likuid: dampak kecil');
    // jual langsung: rugi kecil (biaya + selisih), uang beredar berkurang (biaya hangus)
    const before1 = bal(1);
    await T(1, ['jual', 'BRI', 'all'], t1);
    assert.match(last(), /JUAL BRI/); assert.strictEqual(hold(1, 'BRI'), undefined);
    assert.ok(bal(1) < 5_000_000 && bal(1) > 5_000_000 * 0.98, `bolak-balik rugi tipis: ${bal(1)}`);
    assert.ok(bal(1) > before1, 'uang masuk saat jual');
    // validasi
    await T(1, ['beli', 'BRI', '0.5'], t1); assert.match(last(), /bilangan bulat/);
    await T(1, ['beli', 'XXX', '1'], t1); assert.match(last(), /Kode/);
    await T(1, ['beli', 'BNK', '1'], t1); assert.match(last(), /Kode/); // kode lama sudah tidak ada
    await T(1, ['beli', 'BRI', '1'], t1); assert.match(last(), /terlalu kecil|BELI/);
    await T(1, ['jual', 'PTN', '1'], t1); assert.match(last(), /tidak punya/);
    give(2, 5000); await T(2, ['beli', 'ETH', '1'], t1); assert.match(last(), /Saldo tidak cukup/);
    give(2, 600_000); await T(2, ['beli', 'ETH', '0.5'], t1); assert.match(last(), /BELI ETH/); near(hold(2, 'ETH').qty, 0.5, 1e-9, 'trading boleh pecahan');
    await T(2, ['jual', 'ETH', '9'], t1); assert.match(last(), /hanya punya/);
    // indeks bisa dibeli & dijual seperti saham biasa
    give(10, 2_000_000); await T(10, ['beli', 'NVDA', '50'], t1); assert.match(last(), /BELI NVDA/); assert.strictEqual(hold(10, 'NVDA').qty, 50);
    await T(10, ['jual', 'NVDA', 'all'], t1); assert.match(last(), /JUAL NVDA/); assert.ok(bal(10) < 2_000_000 && bal(10) > 2_000_000 * 0.98, `indeks bolak-balik rugi tipis: ${bal(10)}`);
    give(10, 2_000_000); await T(10, ['beli', 'IHSG', '50'], t1); assert.match(last(), /BELI IHSG/);

    // ---- dampak order: aset ilikuid bergerak jauh, aset likuid tidak; tidak ada keuntungan dari mendorong harga sendiri ----
    const mc0 = trading.priceOf('MC', t1); give(3, 3_000_000);
    await T(3, ['beli', 'MC', 'all'], t1);
    const mcUp = trading.priceOf('MC', t1) / mc0;
    assert.ok(mcUp > 1.2 && mcUp <= Math.exp(trading.MAX_LAMBDA) + 1e-6, `Meme Coin ilikuid: pump ${mcUp}`);
    await T(3, ['jual', 'MC', 'all'], t1);
    assert.ok(bal(3) < 3_000_000 && bal(3) > 3_000_000 * 0.97, `pompa sendiri lalu jual: hanya rugi biaya (${bal(3)})`);
    assert.ok(Number.isFinite(trading.priceOf('MC', t1)) && trading.priceOf('MC', t1) > 0, 'harga MC tetap valid setelah transaksi');
    // jual-lalu-beli-lagi (modal besar di aset kurang likuid) juga tidak untung
    db.prepare('INSERT OR REPLACE INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(7), 'PTN', 20000, 1); give(7, 5_000_000);
    const wealth7 = () => bal(7) + (hold(7, 'PTN')?.qty || 0) * trading.priceOf('PTN', t1);
    const w7 = wealth7();
    for (let i = 0; i < 4; i++) { await T(7, ['jual', 'PTN', '20000'], t1); await T(7, ['beli', 'PTN', '20000'], t1); }
    assert.ok(wealth7() <= w7 + 1, `jual-beli berulang tidak mencetak uang: ${w7} → ${wealth7()}`);
    // order terlalu besar ditolak
    give(8, 50_000_000); await T(8, ['beli', 'MC', '99999'], t1); assert.match(last(), /terlalu besar/);

    // ---- batas portofolio & batas saldo ----
    give(4, MAX_BALANCE);
    await T(4, ['beli', 'BTC', 'all'], t1);
    const btcVal = hold(4, 'BTC').qty * trading.priceOf('BTC', t1);
    assert.ok(btcVal <= trading.MAX_PORTFOLIO * 1.3, `batas portofolio dijaga: ${btcVal}`);
    await T(4, ['beli', 'ETH', 'all'], t1); await T(4, ['beli', 'ADRO', 'all'], t1);
    const total4 = ['BTC', 'ETH', 'ADRO'].reduce((s, c) => s + (hold(4, c)?.qty || 0) * trading.priceOf(c, t1), 0);
    assert.ok(total4 <= trading.MAX_PORTFOLIO * 1.3, `total portofolio ≈ batas (batas dihitung dari nilai beli; kenaikan harga akibat order sendiri boleh): ${total4}`);
    // Paksa nilai portofolio melewati batas baru untuk menguji penolakan pembelian.
    const capQty = Math.ceil(trading.MAX_PORTFOLIO / trading.priceOf('BTC', t1));
    db.prepare('INSERT OR REPLACE INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(4), 'BTC', capQty, 1);
    await T(4, ['beli', 'BRI', '100'], t1); assert.match(last(), /Batas total aset/);
    // jual tertolak kalau hasilnya melewati batas saldo (aset utuh)
    give(5, 100_000); db.prepare('INSERT INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)').run(jid(5), 'ETH', 100, 1);
    db.prepare('UPDATE economy SET balance=?, bank=0 WHERE user_jid=?').run(MAX_BALANCE - 1000, jid(5));
    await T(5, ['jual', 'ETH', 'all'], t1); assert.match(last(), /melebihi batas/); assert.strictEqual(hold(5, 'ETH').qty, 100);

    // ---- dividen harian ----
    give(6, 3_000_000); await T(6, ['beli', 'BRI', '500'], t1);
    const b6 = bal(6), q6 = hold(6, 'BRI').qty;
    const t2 = t1 + D + 2 * H; const pBri = trading.priceOf('BRI', t2);
    const gained = bal(6) - b6;
    near(gained, Math.floor(q6 * pBri * 0.0009), Math.max(2, gained * 0.02), 'dividen BRI');
    assert.ok(gained > 0, 'dividen cair');

    // ---- berita & perintah ----
    for (let d = 3; d <= 15; d++) trading.priceOf('BRI', t1 + d * D);
    assert.ok(db.prepare('SELECT COUNT(*) AS n FROM trade_news').get().n > 5, 'berita muncul');
    const newsStats = db.prepare('SELECT COUNT(DISTINCT ROUND(ABS(pct), 5)) AS variations, MIN(ABS(pct)) AS minMove, MAX(ABS(pct)) AS maxMove FROM trade_news').get();
    assert.ok(newsStats.variations > 1 && newsStats.minMove > 0 && newsStats.maxMove > newsStats.minMove, 'dampak berita bervariasi dan bukan angka tetap');
    const hourlyIdx = db.prepare("SELECT COUNT(*) AS n FROM trade_news WHERE asset IN ('NVDA','IHSG') AND text LIKE 'Indeks %'").get().n;
    assert.ok(hourlyIdx > 0, 'ada berita ringkasan indeks NVDA/IHSG');
    const t3 = t1 + 15 * D;
    await T(1, [], t3); assert.match(last(), /PASAR TRADING/); for (const a of trading.ASSETS) assert.ok(last().includes(a.code), a.code);
    for (const label of ['Saham Bank', 'Saham Judi', 'Saham Guild', 'Trading \\(Timothy Ronald\\)', 'Indeks Gabungan']) assert.match(last(), new RegExp(label));
    assert.match(last(), /margin call/i);
    await T(1, ['info', 'BTC'], t3); assert.match(last(), /Bitcoin/); assert.match(last(), /Analis:/); assert.match(last(), /24 jam/); assert.match(last(), /margin call/i);
    await T(1, ['info', 'NVDA'], t3); assert.match(last(), /Komponen/); assert.match(last(), /BTC/);
    await T(1, ['info', 'IHSG'], t3); assert.match(last(), /Komponen/); assert.match(last(), /BRI/);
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
    await T(1, ['berita', 'BRI'], t3); assert.match(last(), /BERITA .*BRI/); assert.match(last(), /24 jam/);
    await T(1, ['berita', 'XXX'], t3); assert.match(last(), /tidak ditemukan/);
    await T(1, ['top'], t3); assert.match(last(), /TRADER TERBAIK/);
    await T(1, ['bantuan'], t3); assert.match(last(), /\.trade beli KODE/); assert.match(last(), /margin call/);
    await trading.cmdPortfolio(sock, mk(6), [], {}, {}, t3); assert.match(last(), /PORTOFOLIO/); assert.match(last(), /BRI/); assert.match(last(), /Dividen/);
    await trading.cmdPortfolio(sock, mk(99), [], {}, {}, t3); assert.match(last(), /Portofolio kosong/);
    // grafik kecil muncul setelah ada riwayat
    assert.match(out.slice().reverse().find((x) => /24 jam:/.test(x)) || '', /[▁▂▃▄▅▆▇█]/);

    // ---- berita pasar menonjolkan margin call terbaru (+ NVDA ikut) ----
    {
        trading._setSeed('benih-tes'); trading._reset(); trading.advance(T0);
        const ev = crashes[0];
        for (let t = T0 + D; t < ev.ts; t += D) snap(t);
        const tn2 = ev.ts + 20 * M; snap(tn2);
        await T(1, ['berita'], tn2); assert.match(last(), /Margin call \/ jatuh besar/); assert.match(last(), /MARGIN CALL|BREAKING|Kepanikan|Pompa|Gelombang|Lonjakan|EFEK DOMINO/);
        assert.ok(last().includes('NVDA'), 'NVDA tampil di berita saat trading jatuh');
        await T(1, ['berita', ev.asset], tn2); assert.match(last(), /Jatuh besar 24 jam/);
        await T(1, ['info', ev.asset], tn2); assert.match(last(), /Margin call terakhir/);
    }

    // ---- reset ekonomi menghapus aset trading ----
    trading.clearUser(jid(6)); assert.strictEqual(hold(6, 'BRI'), undefined);

    // ---- migrasi: holding aset lama dicairkan ke saldo (maks 3× modal, tidak melewati batas saldo), data lama dibersihkan ----
    {
        trading._reset(); trading.advance(T0);
        db.prepare("INSERT OR REPLACE INTO trade_state (asset, price, shock) VALUES ('KRP', 3000000, 1), ('MEM', 5000000000, 1), ('BNK', 1500, 1)").run();
        db.prepare("INSERT INTO trade_news (ts, asset, pct, text) VALUES (?, 'KRP', -0.4, 'berita lama')").run(T0);
        const ins = db.prepare('INSERT OR REPLACE INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?)');
        give(31, 1000); ins.run(jid(31), 'KRP', 2, 4_000_000);          // pasar 6jt, modal 4jt → cair 6jt
        give(32, 1000); ins.run(jid(32), 'MEM', 1000, 100);             // pasar sangat besar, modal 100 → maks 3× modal = 300
        give(33, 1000); ins.run(jid(33), 'BNK', 10, 12000);             // rugi: pasar 15.000 vs modal 12.000 → 15.000 (≤ 36.000)
        give(34, MAX_BALANCE - 500); ins.run(jid(34), 'KRP', 2, 4_000_000); // saldo hampir penuh → tidak melewati batas saldo
        give(35, 1000); ins.run(jid(35), 'BRI', 3, 12000);              // aset baru tidak disentuh
        stmts.delKv.run('trade_v2_migrated');
        const r = trading.migrateLegacy();
        assert.strictEqual(bal(31), 1000 + 6_000_000, 'holding lama dicairkan pada harga terakhir');
        assert.strictEqual(bal(32), 1000 + 300, 'pencairan dibatasi 3× modal');
        assert.strictEqual(bal(33), 1000 + 15_000, 'rugi dicairkan sesuai harga pasar');
        assert.ok(bal(34) <= MAX_BALANCE, 'tidak melewati batas saldo');
        assert.strictEqual(bal(35), 1000); assert.strictEqual(hold(35, 'BRI').qty, 3);
        for (const n of [31, 32, 33, 34]) assert.strictEqual(db.prepare('SELECT COUNT(*) AS n FROM trade_hold WHERE user_jid=? AND asset IN (?,?,?)').get(jid(n), 'KRP', 'MEM', 'BNK').n, 0, `holding lama ${n} dihapus`);
        assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM trade_state WHERE asset IN ('KRP','MEM','BNK')").get().n, 0, 'harga aset lama dihapus');
        assert.strictEqual(db.prepare("SELECT COUNT(*) AS n FROM trade_news WHERE asset='KRP'").get().n, 0, 'berita aset lama dihapus');
        assert.ok(r.refunded >= 6_000_000 && r.users >= 3, 'ringkasan migrasi');
        assert.deepStrictEqual(trading.migrateLegacy(), { refunded: 0, users: 0 }, 'migrasi hanya sekali');
        // pasar tetap berfungsi setelah aset lama dibersihkan
        assert.ok(trading.allPrices(T0 + H).length === trading.ASSETS.length, 'semua aset baru punya harga');
    }

    // ---- margin call massal (owner): semua saham & trading −40%, NVDA & IHSG ikut jatuh, trading pulih bertahap ----
    {
        trading._setSeed('benih-massal'); trading._reset(); pasar.sectorIndex = () => 1; inflasi._force(1);
        const tm = T0 + 5 * D; trading.advance(tm);
        const pre = snap(tm);
        const rows = trading.forceMarginCallAll(0.4, tm);
        const post = snap(tm);
        for (const a of trading.ASSETS.filter((x) => !x.index)) near(post.get(a.code) / pre.get(a.code), 0.6, 0.0005, `${a.code} turun 40%`);
        for (const c of ['NVDA', 'IHSG']) { const r = post.get(c) / pre.get(c); assert.ok(r > 0.58 && r < 0.62, `${c} ikut turun ±40%: ${r}`); }
        assert.strictEqual(rows.length, trading.ASSETS.length, 'semua aset tercatat');
        const nb = db.prepare("SELECT COUNT(*) AS n FROM trade_news WHERE ts=? AND text LIKE 'MARGIN CALL MASSAL%'").get(Math.floor(tm / M) * M).n;
        assert.strictEqual(nb, trading.ASSETS.filter((x) => !x.index).length, 'berita margin call massal untuk tiap saham');
        let prev = post.get('BTC'); for (let k = 1; k <= 600; k++) { const cur = snap(tm + k * M).get('BTC'); assert.ok(cur / prev - 1 <= 0.01, 'pemulihan maks 1%/menit'); prev = cur; }
        assert.ok(prev > post.get('BTC') * 1.02, 'BTC pulih bertahap setelah margin call massal');
        await trading.cmdMarginCallAll(sock, mk(1), ['abc']); assert.match(last(), /Format/);
        await trading.cmdMarginCallAll(sock, mk(1), ['80']); assert.match(last(), /Format/);
        await trading.cmdMarginCallAll(sock, mk(1), ['40']); assert.match(last(), /MARGIN CALL MASSAL −40%/); assert.match(last(), /NVDA/);
        trading._reset(); pasar.sectorIndex = () => 1;
    }

    // ---- stabilkan inflasi: indeks langsung 1,00 dan harga shop kembali ke dasar ----
    {
        inflasi._force(null); inflasi.reset();
        db.prepare('DELETE FROM economy').run(); // hanya 6 pemain uji yang dihitung sebagai uang beredar
        for (let n = 40; n < 46; n++) give(n, 20_000);
        inflasi.state(Date.now()); // acuan terkunci di 20.000 per pemain
        for (let n = 40; n < 46; n++) give(n, 200_000); // uang beredar ×10 → inflasi
        stmts.setKv.run('inflasi_ts', String(Date.now() - 7 * 86400_000)); inflasi.state(Date.now() + 6 * 60_000);
        assert.ok(inflasi.level(Date.now() + 6 * 60_000) > 1.5, 'inflasi tinggi sebelum distabilkan');
        const r = inflasi.stabilize(Date.now());
        assert.ok(r.before > 1.5, 'indeks sebelum'); near(r.after, 1, 1e-6, 'indeks langsung 1,00');
        near(inflasi.level(Date.now()), 1, 1e-3, 'level stabil'); assert.match(inflasi.label(inflasi.level()), /Stabil/);
        const myth = require('../lib/items').SHOP_ITEMS.find((i) => i.tier === 'mythic'); near(pasar.priceRaw(myth, Date.now()) / myth.price, 1, 0.25, 'harga shop kembali ke sekitar harga dasar');
        await inflasi.cmdStabilkan(sock, mk(1)); assert.match(last(), /INFLASI DISTABILKAN/);
        inflasi.reset(); inflasi._force(null);
    }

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
