// Tes perbaikan hasil audit: batas saldo vs bank, mines tidak hangus (idle/restart), quest adopsi, transfer. Jalankan: npm run test:audit
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-test-'));

const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const bank = require('../lib/bank');
const pet = require('../lib/pet');
const quest = require('../lib/quest');
const rugi = require('../lib/rugi');
let kartu = require('../lib/kartu');

const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const advance = (ms) => { offset += ms; };

const out = [];
const sock = { user: { id: '6280@s.whatsapp.net' }, sendMessage: async (to, c) => { out.push({ to, ...c }); } };
const last = () => out[out.length - 1].text || '';
const mk = (num, extra = {}) => ({ key: { remoteJid: '120363@g.us', participant: `${num}@s.whatsapp.net` }, message: { conversation: '', ...extra } });
const jid = (n) => `${n}@s.whatsapp.net`;
const setEco = (n, balance, bankAmt = 0) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=?, bank=? WHERE user_jid=?').run(balance, bankAmt, jid(n)); };
const row = (n) => stmts.getEconomy.get(jid(n));
const NO_SHUFFLE = () => 0.999999; // bom = kotak 1..3

(async () => {
    // 1. batas saldo memperhitungkan bank (dompet + bank <= batas)
    setEco(1, 0, MAX_BALANCE);
    economy.addBalance(jid(1), 10_000);
    assert.strictEqual(row(1).balance, 0, 'dompet tidak boleh bertambah saat bank sudah penuh');
    setEco(2, MAX_BALANCE - 10_000_000, 5_000_000);
    economy.addBalance(jid(2), 9_000_000);
    assert.strictEqual(row(2).balance, MAX_BALANCE - 5_000_000, 'dompet berhenti di sisa ruang');
    economy.addBalance(jid(2), 1);
    assert.strictEqual(row(2).balance, MAX_BALANCE - 5_000_000);
    // saldo yang sudah di atas batas tidak dikurangi
    setEco(3, MAX_BALANCE + 5, 0);
    economy.addBalance(jid(3), 100);
    assert.strictEqual(row(3).balance, MAX_BALANCE + 5);

    // 2. bunga bank tidak menembus batas
    setEco(4, MAX_BALANCE - 1_005_000, 1_000_000);
    bank.applyInterest(jid(4), Date.now());
    advance(3 * 86400_000);
    bank.applyInterest(jid(4), Date.now());
    const r4 = row(4);
    assert.ok(r4.balance + r4.bank <= MAX_BALANCE, `dompet+bank ${r4.balance + r4.bank} melewati batas`);
    setEco(5, MAX_BALANCE, 100_000);
    bank.applyInterest(jid(5), Date.now()); advance(2 * 86400_000);
    bank.applyInterest(jid(5), Date.now());
    assert.strictEqual(row(5).bank, 100_000, 'tidak ada bunga bila sudah di batas');

    // 3. transfer: ruang penerima menghitung bank (koin tidak lenyap)
    setEco(6, 5_000, 0);
    setEco(7, 0, MAX_BALANCE - 100);
    const target = jid(7);
    const tmsg = mk(6, { extendedTextMessage: { text: '', contextInfo: { mentionedJid: [target] } } });
    await economy.cmdTransfer(sock, tmsg, ['@7', '1000']);
    assert.match(last(), /melewati batas/);
    assert.strictEqual(row(6).balance, 5_000, 'saldo pengirim tidak boleh berkurang');
    await economy.cmdTransfer(sock, tmsg, ['@7', '100']);
    assert.strictEqual(row(7).balance, 100);

    // 4. quest peliharaan: adopsi ikut menghitung
    setEco(8, 10_000);
    const day = quest.dayKey();
    quest.record(jid(8), 'tidak-ada'); // memastikan baris quest dibuat
    await pet.cmdAdopt(sock, mk(8), ['burung', 'Kiki']);
    assert.match(last() + out[out.length - 1].text, /mengadopsi|Quest/);
    const trainQuest = quest.questsFor(jid(8), day).find((x) => x.type === 'train');
    if (trainQuest) assert.ok(out.some((o) => /Quest selesai/.test(o.text || '')), 'adopsi harus menyelesaikan quest peliharaan');

    // 5. mines: cashout otomatis saat idle (bukan hangus)
    advance(60_000);
    setEco(9, 10_000);
    await kartu.cmdMines(sock, mk(9), ['1000', '3'], {}, {}, NO_SHUFFLE);
    assert.strictEqual(row(9).balance, 9_000);
    await kartu.cmdBuka(sock, mk(9), ['10']); assert.match(last(), /Aman/);
    await kartu.cmdBuka(sock, mk(9), ['11']); assert.match(last(), /Aman/);
    const expected = Math.floor(1000 * Math.round(kartu.minesMultiplier(2, 3) * 10000) / 10000);
    advance(4 * 60 * 1000); // lewat 3 menit tanpa aksi
    await kartu.cmdBuka(sock, mk(9), ['12']);
    assert.match(last(), /Tidak ada permainan mines/);
    assert.strictEqual(row(9).balance, 9_000 + expected, 'idle harus dicairkan sesuai pengali, bukan hangus');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM kv WHERE key LIKE 'mines:%'").get().c, 0, 'state mines dibersihkan');
    // idle tanpa membuka kotak: taruhan kembali penuh
    advance(31_000);
    await kartu.cmdMines(sock, mk(9), ['500', '3'], {}, {}, NO_SHUFFLE);
    const before = row(9).balance;
    advance(4 * 60 * 1000);
    await kartu.cmdBuka(sock, mk(9), ['12']);
    assert.strictEqual(row(9).balance, before + 500);

    // 6. mines bertahan saat bot restart: state di kv dicairkan ketika modul dimuat ulang
    advance(31_000);
    setEco(10, 10_000);
    await kartu.cmdMines(sock, mk(10), ['2000', '3'], {}, {}, NO_SHUFFLE);
    await kartu.cmdBuka(sock, mk(10), ['20']); assert.match(last(), /Aman/);
    assert.strictEqual(row(10).balance, 8_000);
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM kv WHERE key LIKE 'mines:%'").get().c, 1);
    delete require.cache[require.resolve('../lib/kartu')]; // simulasi proses baru
    kartu = require('../lib/kartu');
    const refund = Math.floor(2000 * Math.round(kartu.minesMultiplier(1, 3) * 10000) / 10000);
    assert.strictEqual(row(10).balance, 8_000 + refund, 'restart tidak boleh menghanguskan taruhan mines');
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM kv WHERE key LIKE 'mines:%'").get().c, 0);
    await kartu.cmdBuka(sock, mk(10), ['21']); assert.match(last(), /Tidak ada permainan mines/);

    // 7. kena bom / cashout biasa membersihkan state
    advance(31_000);
    setEco(11, 10_000);
    await kartu.cmdMines(sock, mk(11), ['500', '3'], {}, {}, NO_SHUFFLE);
    await kartu.cmdBuka(sock, mk(11), ['1']); assert.match(last(), /BOOM/);
    assert.strictEqual(row(11).balance, 9_500);
    assert.strictEqual(db.prepare("SELECT COUNT(*) c FROM kv WHERE key LIKE 'mines:%'").get().c, 0);
    // statistik rugi tercatat sekali per game
    assert.strictEqual(stmts.getJudiStats.get(jid(11)).games, 1);

    console.log('✅ Semua tes audit lolos');
    process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
