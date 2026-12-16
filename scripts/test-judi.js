// Tes aturan judi (taruhan tanpa batas, all in, saldo minus, jeda 30 detik, rapor rugi) pada database sementara.
// Jalankan: npm run test:judi
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'judi-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const taruhan = require('../lib/taruhan');
const kartu = require('../lib/kartu');
const rugi = require('../lib/rugi');

// ---- alat bantu: jam palsu, acak palsu, soket palsu ----
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const advance = (ms) => { offset += ms; };

const realRandom = Math.random;
let queue = [];
Math.random = () => (queue.length ? queue.shift() : 0.5);
const card = (rank) => [(rank - 1) / 13 + 0.001, 0]; // 1 kartu = 2 angka acak (nilai, jenis)

const out = [];
const sock = { sendMessage: async (_to, content) => { out.push(content.text); } };
const mk = (num) => ({ key: { remoteJid: '120363@g.us', participant: `${num}@s.whatsapp.net` } });
const jidOf = (num) => `${num}@s.whatsapp.net`;
const bal = (num) => stmts.getEconomy.get(jidOf(num)).balance;
const setBal = (num, n) => { economy.ensureUser(jidOf(num)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(n, jidOf(num)); };
const stats = (num) => stmts.getJudiStats.get(jidOf(num));
const last = () => out[out.length - 1];
const skip = () => advance(taruhan.JUDI_COOLDOWN_MS + 1);
// koin: pilihan 'angka' menang bila acak < 0.5, kalah bila >= 0.5
const WIN = [0.1], LOSE = [0.9];

(async () => {
    // 1. jeda judi 30 detik
    assert.strictEqual(taruhan.JUDI_COOLDOWN_MS, 30_000);

    // 2. parseBet: all in, tanpa batas atas, batas bawah, input tidak valid
    setBal(1, 1234);
    assert.deepStrictEqual(taruhan.parseBet('all', jidOf(1)), { bet: 1234, allIn: true });
    for (const w of ['ALL', 'allin', 'all-in', 'semua']) assert.strictEqual(taruhan.parseBet(w, jidOf(1)).bet, 1234, w);
    assert.strictEqual(taruhan.parseBet('1.000', jidOf(1)).bet, 1000);
    assert.strictEqual(taruhan.parseBet('101000', jidOf(1)).bet, 101_000, 'batas 5000 lama harus hilang');
    assert(taruhan.parseBet('101235', jidOf(1)).error.includes('kebesaran'), 'hutang melebihi batas harus ditolak');
    assert.strictEqual(rugi.MAX_HUTANG, 100_000);
    for (const bad of ['9', '0', '-50', '10.5', 'abc', '', undefined]) assert.strictEqual(taruhan.parseBet(bad, jidOf(1)).bet, undefined, `harus ditolak: ${bad}`);
    assert(taruhan.parseBet('1000000000001', jidOf(1)).error.includes('kebesaran'));
    setBal(4, 2_000_000_000_000);
    assert(taruhan.parseBet('1000000000001', jidOf(4)).error.includes('terlalu besar'), 'pagar teknis');
    assert.strictEqual(taruhan.parseBet('all', jidOf(4)).bet, 1_000_000_000_000);
    setBal(2, 5);
    assert(taruhan.parseBet('all', jidOf(2)).error.includes('All in butuh saldo minimal'));
    setBal(3, -500);
    assert(taruhan.parseBet('all', jidOf(3)).error, 'saldo minus tidak bisa all in');

    // 3. pembulatan hadiah memakai bilangan bulat (45 x 1.4 harus 63, bukan 62)
    assert.strictEqual(taruhan.payout(45, 1.4), 63);
    assert.strictEqual(taruhan.payout(100, 1.9), 190);
    assert.strictEqual(taruhan.payout(100, 10), 1000);
    assert.strictEqual(taruhan.payout(100, 0), 0);

    // 4. taruhan lebih dari 5000 (batas lama) sekarang boleh
    setBal(10, 100_000);
    queue = [...WIN];
    await taruhan.koin(sock, mk(10), ['50000', 'angka']);
    assert(last().includes('Menang'), last());
    assert.strictEqual(bal(10), 100_000 - 50_000 + 95_000);

    // 5. jeda 30 detik antar taruhan semua game; format salah tidak memakai jeda
    await taruhan.koin(sock, mk(10), ['100', 'angka']);
    assert(/Tunggu \*(\d+) detik\*/.test(last()), last());
    assert(Number(last().match(/\*(\d+) detik\*/)[1]) >= 29, 'jeda harus ~30 detik');
    const before = bal(10);
    await taruhan.slot(sock, mk(10), ['100']);
    await kartu.cmdBlackjack(sock, mk(10), ['100']);
    await kartu.cmdTebakAngka(sock, mk(10), ['100']);
    assert(out.slice(-3).every((t) => t.includes('Tunggu')), 'semua game berbagi jeda yang sama');
    assert.strictEqual(bal(10), before, 'saldo tidak boleh berubah saat kena jeda');
    advance(15_000);
    assert(taruhan.judiWait(jidOf(10)) > 0, 'setelah 15 detik masih harus menunggu');
    advance(15_001);
    assert.strictEqual(taruhan.judiWait(jidOf(10)), 0, 'setelah 30 detik boleh lagi');
    skip();
    await taruhan.koin(sock, mk(11), ['abc', 'angka']); // format salah
    assert(last().includes('Format'), last());
    assert.strictEqual(taruhan.judiWait(jidOf(11)), 0, 'format salah tidak boleh memakai jeda');
    assert(last().includes('hutang maksimal') && last().includes('all'));

    // 6. all in: kalah -> saldo 0; menang -> saldo 1.9x
    skip(); setBal(20, 1000);
    queue = [...LOSE];
    await taruhan.koin(sock, mk(20), ['all', 'angka']);
    assert(last().includes('ALL IN') && last().includes('Kalah *-1.000*'), last());
    assert.strictEqual(bal(20), 0);
    skip(); setBal(21, 1000);
    queue = [...WIN];
    await taruhan.koin(sock, mk(21), ['allin', 'angka']);
    assert.strictEqual(bal(21), 1900);

    // 7. bertaruh melebihi saldo -> saldo minus (hutang), tampil peringatan hutang
    skip(); setBal(30, 100);
    queue = [...LOSE];
    await taruhan.koin(sock, mk(30), ['1000', 'angka']);
    assert.strictEqual(bal(30), -900);
    assert(last().includes('HUTANG 900'), last());
    // saat saldo minus, judi dikunci (taruhan angka maupun all in) dan saldo tidak berubah
    skip();
    await taruhan.koin(sock, mk(30), ['100', 'angka']);
    assert(last().includes('dikunci'), last());
    await kartu.cmdBlackjack(sock, mk(30), ['100']);
    assert(last().includes('dikunci'), last());
    assert.strictEqual(bal(30), -900);
    // setelah hutang lunas (saldo 50) bisa berjudi lagi; menang
    setBal(30, 50);
    skip();
    queue = [...WIN];
    await taruhan.koin(sock, mk(30), ['1000', 'angka']);
    assert.strictEqual(bal(30), 50 - 1000 + 1900);
    // batas hutang: dari saldo 950 taruhan maks 950 + 100000
    skip();
    await taruhan.koin(sock, mk(30), ['101000', 'angka']);
    assert(last().includes('kebesaran') && last().includes('100.950'), last());
    // .balance menampilkan hutang
    setBal(31, -2500);
    await economy.cmdBalance(sock, mk(31));
    assert(last().includes('HUTANG 2.500'), last());
    // daily menutup hutang secara alami (saldo bertambah dari minus)
    await economy.cmdDaily(sock, mk(31));
    assert(bal(31) > -2500);

    // 8. pembelian/transfer tetap butuh saldo cukup (tidak bisa pakai hutang)
    setBal(32, -100);
    assert.strictEqual(economy.subBalance(jidOf(32), 1), false);
    assert.strictEqual(bal(32), -100);

    // 9. rapor rugi tercatat benar
    // pemain 30: 2 main, 1 kalah (rugi 1000), 1 menang (untung 900)
    let s = stats(30);
    assert.strictEqual(s.games, 2);
    assert.strictEqual(s.wins, 1); assert.strictEqual(s.losses, 1);
    assert.strictEqual(s.total_bet, 2000);
    assert.strictEqual(s.total_lost, 1000); assert.strictEqual(s.total_won, 900);
    assert.strictEqual(s.biggest_loss, 1000); assert.strictEqual(s.biggest_win, 900);
    await rugi.cmdRugi(sock, mk(30), []);
    assert(last().includes('RAPOR JUDI') && last().includes('Rugi bersih *100*'), last());
    await rugi.cmdRugi(sock, mk(99), []);
    assert(last().includes('belum pernah berjudi'), last());
    // seri dicatat sebagai seri (suit sama): batu vs batu -> acak 0 => 'batu'
    skip(); setBal(33, 500);
    queue = [0];
    await taruhan.suit(sock, mk(33), ['100', 'batu']);
    assert(last().includes('Seri'), last());
    assert.strictEqual(stats(33).draws, 1);
    assert.strictEqual(stats(33).total_lost, 0);
    // .rugi top: hanya yang rugi bersih, urut terbesar
    await rugi.cmdRugi(sock, mk(30), ['top']);
    const top = last();
    assert(top.includes('TOP 10 PALING RUGI'), top);
    assert(top.indexOf('@20') < top.indexOf('@30') || !top.includes('@21'), 'pemain untung bersih tidak boleh ada di top rugi');
    assert(!top.includes('@21'), 'pemain 21 untung bersih, tidak boleh muncul');
    assert(top.includes('@20') && top.includes('@30'));

    // 10. blackjack: taruhan > saldo boleh, menang/kalah tercatat
    skip(); setBal(40, 100);
    queue = [...card(10), ...card(7), ...card(10), ...card(9)]; // kamu 17, bandar 19
    await kartu.cmdBlackjack(sock, mk(40), ['1000']);
    assert.strictEqual(bal(40), -900, 'taruhan ditahan, saldo minus');
    await kartu.cmdStand(sock, mk(40));
    assert(last().includes('KAMU KALAH') && last().includes('HUTANG 900'), last());
    assert.strictEqual(stats(40).losses, 1); assert.strictEqual(stats(40).total_lost, 1000);
    skip(); setBal(41, 300);
    queue = [...card(10), ...card(9), ...card(10), ...card(7)]; // kamu 19, bandar 17
    await kartu.cmdBlackjack(sock, mk(41), ['all']);
    assert(last().includes('ALL IN'), last());
    await kartu.cmdStand(sock, mk(41));
    assert(last().includes('KAMU MENANG'));
    assert.strictEqual(bal(41), 600);
    assert.strictEqual(stats(41).wins, 1); assert.strictEqual(stats(41).total_won, 300);

    // 11. tebak angka: all in, kalah setelah 6 tebakan dicatat; tidak bisa mulai blackjack saat masih main
    skip(); setBal(50, 250);
    queue = [0.5]; // rahasia = 1 + floor(0.5*100) = 51
    await kartu.cmdTebakAngka(sock, mk(50), ['all']);
    assert(last().includes('ALL IN'), last());
    assert.strictEqual(bal(50), 0);
    skip();
    await kartu.cmdBlackjack(sock, mk(50), ['100']);
    assert(last().includes('tebak angka berjalan'), last());
    assert.strictEqual(bal(50), 0, 'taruhan baru tidak boleh dipotong');
    for (let i = 0; i < 6; i++) await kartu.cmdAngka(sock, mk(50), ['1']);
    assert(last().includes('Kesempatan habis') && last().includes('Rugi *250*'), last());
    assert.strictEqual(stats(50).total_lost, 250);
    // tebak benar di tebakan ke-5: 45 x 1.4 = 63
    skip(); setBal(51, 100);
    queue = [0.5];
    await kartu.cmdTebakAngka(sock, mk(51), ['45']);
    for (let i = 0; i < 4; i++) await kartu.cmdAngka(sock, mk(51), ['1']);
    await kartu.cmdAngka(sock, mk(51), ['51']);
    assert.strictEqual(bal(51), 100 - 45 + 63);

    // 12. permainan kedaluwarsa dianggap kalah dan tercatat
    skip(); setBal(60, 1000);
    queue = [...card(10), ...card(7), ...card(10), ...card(9)];
    await kartu.cmdBlackjack(sock, mk(60), ['400']);
    advance(4 * 60 * 1000);
    await kartu.cmdHit(sock, mk(60));
    assert(last().includes('Tidak ada permainan'), last());
    assert.strictEqual(stats(60).losses, 1); assert.strictEqual(stats(60).total_lost, 400);
    assert.strictEqual(bal(60), 600);

    // 13. total statistik konsisten: untung - rugi = perubahan saldo karena judi (pemain 30)
    s = stats(30);
    assert.strictEqual(s.total_won - s.total_lost, -100);

    // 14. reset uang grup
    const resetUang = require('../lib/resetUang');
    const G = '120363@g.us';
    const meta = { participants: [
        { id: '7001@lid', phoneNumber: '62811@s.whatsapp.net' }, // satu orang, tersimpan sebagai LID
        { id: '62822@s.whatsapp.net' },
    ] };
    sock.groupMetadata = async () => meta;
    const owner = { key: { remoteJid: G, participant: '1@s.whatsapp.net' } };
    setBal(7001, 800); setBal(62822, -300); setBal(62999, 555); // 62999 bukan anggota grup
    db.prepare("INSERT OR REPLACE INTO cooldowns VALUES ('7001@s.whatsapp.net','work',?)").run(Date.now() + 99999);
    taruhan.parseBet; // sentuh modul
    rugi.catat(jidOf(7001), 100, 0); rugi.catat(jidOf(62999), 100, 0);
    // lelang aktif: penjual 7001, penawar 62999 (luar grup) menahan 500
    stmts.addItem.run(jidOf(7001), 'batu', 1); stmts.removeItem.run(1, jidOf(7001), 'batu');
    const info = stmts.createAuction.run(G, jidOf(7001), 'batu', 1, 100, 100, Date.now() + 99999, Date.now());
    stmts.placeBid.run(500, jidOf(62999), Date.now() + 99999, info.lastInsertRowid);
    // permainan blackjack yang sedang jalan milik 7001
    skip(); queue = [...card(10), ...card(7), ...card(10), ...card(9)];
    await kartu.cmdBlackjack(sock, { key: { remoteJid: G, participant: jidOf(7001) } }, ['100']);

    await resetUang.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Belum ada permintaan'), last());
    assert.strictEqual(bal(7001), 700, 'tanpa konfirmasi tidak ada yang berubah');
    await resetUang.cmdResetUang(sock, owner, []);
    assert(last().includes('RESET UANG GRUP') && last().includes('resetuang ya'), last());
    advance(61_000);
    await resetUang.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Belum ada permintaan'), 'konfirmasi kedaluwarsa setelah 60 detik');
    await resetUang.cmdResetUang(sock, owner, []);
    await resetUang.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('UANG GRUP DIRESET'), last());
    assert.strictEqual(stmts.getEconomy.get(jidOf(7001)), undefined, 'anggota (via LID) direset');
    assert.strictEqual(stmts.getEconomy.get(jidOf(62822)), undefined);
    assert.strictEqual(stmts.getEconomy.get(jidOf(62811)), undefined);
    assert.strictEqual(bal(62999), 555 + 500, 'non-anggota tidak direset; penawar lelang dapat uang tahanannya kembali');
    assert.strictEqual(stats(7001), undefined); assert(stats(62999));
    assert.strictEqual(stmts.getCooldown.get(jidOf(7001), 'work'), undefined);
    assert.strictEqual(stmts.getAuction.get(info.lastInsertRowid).status, 'cancelled');
    assert.strictEqual(stmts.getItem.get(jidOf(7001), 'batu').quantity, 1, 'item lelang kembali ke penjual');
    await kartu.cmdHit(sock, { key: { remoteJid: G, participant: jidOf(7001) } });
    assert(last().includes('Tidak ada permainan'), 'blackjack yang berjalan dibatalkan');
    // setelah reset mulai dari 0 dan bisa dipakai lagi
    assert.strictEqual(economy.getBalance(jidOf(7001)), 0);

    console.log('✅ Semua tes judi lolos');
})().catch((e) => { console.error(e); process.exit(1); }).finally(() => { Math.random = realRandom; });
