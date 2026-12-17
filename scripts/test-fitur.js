// Tes quest, bank, rob, gacha, mines, dan backup pada database sementara. Jalankan: npm run test:fitur
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fitur-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const quest = require('../lib/quest');
const bank = require('../lib/bank');
const gacha = require('../lib/gacha');
const robbank = require('../lib/robbank');
const kartu = require('../lib/kartu');
const backup = require('../lib/backup');
const items = require('../lib/items');

const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const advance = (ms) => { offset += ms; };

const out = [];
const sock = { user: { id: '6280@s.whatsapp.net' }, sendMessage: async (to, c) => { out.push({ to, ...c }); } };
const last = () => out[out.length - 1].text || '';
const mk = (num, extra = {}) => ({ key: { remoteJid: '120363@g.us', participant: `${num}@s.whatsapp.net` }, message: { conversation: '', ...extra } });
const jid = (n) => `${n}@s.whatsapp.net`;
const setBal = (n, v) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=?, bank=0 WHERE user_jid=?').run(v, jid(n)); };
const bal = (n) => stmts.getEconomy.get(jid(n)).balance;
const seq = (...v) => { let i = 0; return () => v[i++ % v.length]; };

(async () => {
    // ---- quest ----
    const day = quest.dayKey();
    const todays = quest.questsFor(jid(1), day);
    assert.strictEqual(todays.length, 3);
    assert.deepStrictEqual(todays.map((x) => x.id), quest.questsFor(jid(1), day).map((x) => x.id)); // deterministik
    setBal(1, 0);
    const q0 = todays[0];
    for (let i = 0; i < q0.target - 1; i++) assert.strictEqual(quest.record(jid(1), q0.type), '');
    const note = quest.record(jid(1), q0.type);
    assert.match(note, /Quest selesai/); assert.strictEqual(bal(1), q0.reward);
    assert.strictEqual(quest.record(jid(1), q0.type), ''); // tidak dibayar dua kali
    assert.strictEqual(bal(1), q0.reward);
    let total = q0.reward;
    for (const qq of todays.slice(1)) { for (let i = 0; i < qq.target; i++) quest.record(jid(1), qq.type); total += qq.reward; }
    assert.strictEqual(bal(1), total + quest.ALL_BONUS); // bonus semua selesai, sekali saja
    quest.record(jid(1), q0.type);
    assert.strictEqual(bal(1), total + quest.ALL_BONUS);
    await quest.cmdQuest(sock, mk(1)); assert.match(last(), /3\/3|\(3\/3\)/);
    advance(86400_000); // hari berikutnya: quest baru
    await quest.cmdQuest(sock, mk(1)); assert.match(last(), /\(0\/3\)/);

    // ---- bank ----
    setBal(2, 10_000);
    await bank.cmdDeposit(sock, mk(2), ['4.000']); assert.match(last(), /Disimpan/);
    assert.strictEqual(bal(2), 6000);
    await bank.cmdDeposit(sock, mk(2), ['999999']); assert.match(last(), /tidak cukup/);
    await bank.cmdTarik(sock, mk(2), ['9000']); assert.match(last(), /tidak cukup/);
    advance(3 * 86400_000);
    await bank.cmdBank(sock, mk(2)); assert.match(last(), /Bunga baru/);
    const row = stmts.getEconomy.get(jid(2)); assert.strictEqual(row.bank, 4120); // 1% x3 hari, majemuk dibulatkan ke bawah
    await bank.cmdTarik(sock, mk(2), ['all']); assert.strictEqual(bal(2), 6000 + 4120);
    setBal(3, -500); await bank.cmdDeposit(sock, mk(3), ['all']); assert.match(last(), /kosong atau sedang berutang/);

    // ---- rob ----
    setBal(4, 5000); setBal(5, 10_000);
    const target = (n) => ({ extendedTextMessage: { contextInfo: { mentionedJid: [jid(n)] } } });
    await bank.cmdRob(sock, mk(4, target(4)), [], {}, {}); assert.match(last(), /diri sendiri/);
    await bank.cmdRob(sock, mk(4, target(5)), [], {}, {}, seq(0.1, 0.5)); assert.match(last(), /ROB BERHASIL/);
    const stolen = bal(4) - 5000; assert.ok(stolen >= 5_000 && stolen <= 100_000, stolen); assert.strictEqual(bal(5), 10_000 - stolen);
    await bank.cmdRob(sock, mk(4, target(5)), [], {}, {}); assert.match(last(), /Polisi masih mengawasi/);
    advance(31 * 60_000); // cooldown habis, tapi korban masih dilindungi? (perisai 15 menit sudah lewat)
    setBal(6, 5000); setBal(7, 8000);
    await bank.cmdRob(sock, mk(6, target(7)), [], {}, {}, seq(0.9)); assert.match(last(), /ROB GAGAL/);
    assert.ok(bal(6) < 5000 && bal(7) > 8000 && bal(6) + bal(7) === 13000);
    setBal(8, 5_000); setBal(9, 500);
    await bank.cmdRob(sock, mk(8, target(9)), [], {}, {}); assert.match(last(), /terlalu tipis/);
    // koin di bank tidak ikut dirampok (dompet kosong)
    setBal(10, 100_000); await bank.cmdDeposit(sock, mk(10), ['all']); setBal(11, 5000);
    await bank.cmdRob(sock, mk(11, target(10)), [], {}, {}); assert.match(last(), /terlalu tipis/);

    // ---- gacha ----
    await gacha.cmdGacha(sock, mk(12), [], {}, {}); assert.match(last(), /GACHA/);
    setBal(12, 500); await gacha.cmdGacha(sock, mk(12), ['bronze'], {}, {}); assert.match(last(), /Saldo tidak cukup/);
    assert.strictEqual(bal(12), 500);
    setBal(12, 50_000);
    const around = (a, b, msg) => assert.ok(Math.abs(a - b) <= Math.max(5, b * 0.005), `${msg}: ${a} vs ${b}`); // harga peti ikut pasar (realtime)
    const cost5 = gacha.cratePrice(items.CRATES.bronze) * 5;
    await gacha.cmdGacha(sock, mk(12), ['bronze', '5'], {}, {}, seq(0.0)); // selalu hadiah pertama (Rongsokan)
    around(50_000 - bal(12), cost5, 'biaya 5 peti perunggu'); assert.strictEqual(stmts.getItem.get(jid(12), 'gc_rongsok').quantity, 5);
    assert.ok(items.getItemMeta('gc_rongsok')); assert.match(last(), /Rongsokan/);
    await gacha.cmdGacha(sock, mk(12), ['bronze', '99'], {}, {}); assert.match(last(), /1–10/);
    setBal(12, 150_000);
    const costG = gacha.cratePrice(items.CRATES.gold);
    await gacha.cmdGacha(sock, mk(12), ['gold'], {}, {}, seq(0.999)); // hadiah terakhir = jackpot
    assert.match(last(), /JACKPOT/); around(150_000 - bal(12), costG, 'biaya peti emas');
    for (const [k, c] of Object.entries(items.CRATES)) {
        const w = c.drops.reduce((s, d) => s + d.weight, 0);
        const rtp = c.drops.reduce((s, d) => s + d.value * d.weight, 0) / w / c.price;
        assert.ok(Number.isFinite(rtp) && rtp > 0, `${k} RTP ${rtp}`);
    }

    // ---- key card & .robbank ----
    const gold = items.CRATES.gold.drops;
    const kc = gold.find((d) => d.id === 'gc_keycard'), hn = gold.find((d) => d.id === 'gc_hati_naga');
    assert.ok(kc && hn && kc.weight > 0 && hn.weight > 0 && kc.weight < hn.weight, 'Key Card harus lebih langka daripada Hati Naga');
    assert.strictEqual(gold.reduce((s, d) => s + d.weight, 0), 100);
    assert.ok(items.getItemMeta('gc_keycard'));
    const RB = (n, r, t) => robbank.cmdRobBank(sock, mk(n), [], {}, {}, r, t);
    setBal(20, 3_000_000);
    await RB(20, seq(0.0)); assert.match(last(), /Key Card/); assert.strictEqual(bal(20), 3_000_000);  // tanpa Key Card
    stmts.addItem.run(jid(21), 'gc_keycard', 1); setBal(21, 2_499_999);
    await RB(21, seq(0.0)); assert.match(last(), /2\.500\.000|2,5|2500000/); assert.strictEqual(stmts.getItem.get(jid(21), 'gc_keycard').quantity, 1); // uang kurang, Key Card tidak terpakai
    // berhasil: rng < 0.08, hadiah minimum sesuai konfigurasi
    stmts.addItem.run(jid(20), 'gc_keycard', 2);
    await RB(20, seq(0.0, 0.0)); assert.match(last(), /ROB BANK BERHASIL/);
    assert.strictEqual(bal(20), 3_000_000 + robbank.REWARD_MIN); assert.strictEqual(stmts.getItem.get(jid(20), 'gc_keycard').quantity, 1);
    await RB(20, seq(0.0)); assert.match(last(), /Polisi masih berjaga/); // cooldown, Key Card tidak terpakai
    assert.strictEqual(stmts.getItem.get(jid(20), 'gc_keycard').quantity, 1);
    // gagal: rng >= 0.08 → denda 1 juta, Key Card hangus
    advance(robbank.COOLDOWN_MS + 1000);
    await RB(20, seq(0.08)); assert.match(last(), /ROB BANK GAGAL/);
    assert.strictEqual(bal(20), 3_000_000 + robbank.REWARD_MIN - robbank.FINE); assert.strictEqual(stmts.getItem.get(jid(20), 'gc_keycard').quantity, 0);
    assert.strictEqual(robbank.SUCCESS_CHANCE, 0.08);
    // peluang nyata ≈ 8%
    let win = 0; const N = 20000;
    for (let i = 0; i < N; i++) { stmts.addItem.run(jid(22), 'gc_keycard', 1); setBal(22, 3_000_000); advance(robbank.COOLDOWN_MS + 1); await RB(22, Math.random); if (/BERHASIL/.test(last())) win++; }
    assert.ok(Math.abs(win / N - 0.08) < 0.02, `peluang ${win / N}`);

    // ---- mines ----
    assert.ok(Math.abs(kartu.minesMultiplier(1, 3) - 0.95 * 25 / 22) < 1e-9);
    assert.ok(kartu.minesMultiplier(5, 3) > kartu.minesMultiplier(4, 3));
    setBal(13, 10_000);
    const NO_SHUFFLE = () => 0.999999; // urutan tetap 1..25 → bom di kotak 1..3? (lihat bawah)
    await kartu.cmdMines(sock, mk(13), ['1000', '3'], {}, {}, NO_SHUFFLE); assert.match(last(), /MINES/);
    assert.strictEqual(bal(13), 9000);
    await kartu.cmdMines(sock, mk(13), ['1000'], {}, {}); assert.match(last(), /masih punya permainan mines/);
    await kartu.cmdCashout(sock, mk(13)); assert.match(last(), /Buka minimal satu/);
    // dengan rng konstan tinggi, tidak ada pertukaran: bom = 3 elemen pertama array = kotak 1,2,3
    await kartu.cmdBuka(sock, mk(13), ['10']); assert.match(last(), /Aman/);
    await kartu.cmdBuka(sock, mk(13), ['10']); assert.match(last(), /sudah dibuka/);
    await kartu.cmdBuka(sock, mk(13), ['30']); assert.match(last(), /1–25/);
    await kartu.cmdBuka(sock, mk(13), ['11']); assert.match(last(), /Aman/);
    await kartu.cmdCashout(sock, mk(13)); assert.match(last(), /CASHOUT/);
    const expect = Math.floor(1000 * kartu.minesMultiplier(2, 3));
    assert.strictEqual(bal(13), 9000 + expect);
    // kena bom
    advance(51_000); // cooldown judi bersama 50 detik
    await kartu.cmdMines(sock, mk(13), ['500', '3'], {}, {}, NO_SHUFFLE);
    await kartu.cmdBuka(sock, mk(13), ['1']); assert.match(last(), /BOOM/); assert.match(last(), /💣/);
    assert.strictEqual(bal(13), 9000 + expect - 500);
    await kartu.cmdBuka(sock, mk(13), ['5']); assert.match(last(), /Tidak ada permainan mines/);
    await kartu.cmdMines(sock, mk(13), ['500', '99'], {}, {}); assert.match(last(), /1–10/);

    // ---- backup ----
    const { buffer, fileName } = await backup.makeBackup();
    assert.ok(buffer.length > 1000 && fileName.endsWith('.db.gz'));
    const raw = require('zlib').gunzipSync(buffer);
    assert.strictEqual(raw.slice(0, 15).toString(), 'SQLite format 3');
    assert.deepStrictEqual(backup.ownerJids({ owner: { number: '0812-5371', multi: ['62999'] } }), ['08125371@s.whatsapp.net', '62999@s.whatsapp.net']);
    out.length = 0;
    await backup.cmdBackup(sock, mk(1), [], {}, { owner: { number: '62811' } });
    assert.ok(out.some((o) => o.document && o.to === '62811@s.whatsapp.net' && o.fileName.endsWith('.db.gz')));

    console.log('✅ Semua tes fitur baru lulus');
    process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
