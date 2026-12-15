// Tes aturan judi (taruhan maks 1 juta, all in, kunci judi saat minus, jeda 30 detik, rapor rugi) pada database sementara.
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

    // 2. parseBet: all in, batas atas 1 juta, batas bawah, input tidak valid
    setBal(1, 1234);
    assert.deepStrictEqual(taruhan.parseBet('all', jidOf(1)), { bet: 1234, allIn: true });
    for (const w of ['ALL', 'allin', 'all-in', 'semua']) assert.strictEqual(taruhan.parseBet(w, jidOf(1)).bet, 1234, w);
    assert.strictEqual(taruhan.parseBet('1.000', jidOf(1)).bet, 1000);
    assert.strictEqual(taruhan.parseBet('1.000.000', jidOf(1)).bet, 1_000_000, 'tepat di batas boleh');
    assert(taruhan.parseBet('1000001', jidOf(1)).error.includes('terlalu besar'), 'di atas 1 juta ditolak');
    for (const bad of ['9', '0', '-50', '10.5', 'abc', '', undefined]) assert.strictEqual(taruhan.parseBet(bad, jidOf(1)).bet, undefined, `harus ditolak: ${bad}`);
    setBal(4, 5_000_000);
    assert.deepStrictEqual(taruhan.parseBet('all', jidOf(4)), { bet: 1_000_000, allIn: true }, 'all in dibatasi 1 juta');
    setBal(2, 5);
    assert(taruhan.parseBet('all', jidOf(2)).error.includes('All in butuh saldo minimal'));
    setBal(3, -500);
    assert(taruhan.parseBet('all', jidOf(3)).error.includes('minus'), 'saldo minus tidak bisa berjudi');
    assert(taruhan.parseBet('100', jidOf(3)).error.includes('minus'), 'minus ditolak walau taruhan angka');

    // 3. pembulatan hadiah memakai bilangan bulat (45 x 1.4 harus 63, bukan 62)
    assert.strictEqual(taruhan.payout(45, 1.4), 63);
    assert.strictEqual(taruhan.payout(100, 1.9), 190);
    assert.strictEqual(taruhan.payout(100, 10), 1000);
    assert.strictEqual(taruhan.payout(100, 0), 0);

    // 4. taruhan besar di bawah 1 juta boleh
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
    assert(last().includes('1.000.000') && last().includes('all'));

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
    // saldo yang minus TIDAK bisa berjudi lagi di semua game, saldo tidak berubah
    skip();
    for (const play of [
        () => taruhan.koin(sock, mk(30), ['1000', 'angka']),
        () => taruhan.slot(sock, mk(30), ['100']),
        () => taruhan.dadu(sock, mk(30), ['100', 'besar']),
        () => taruhan.suit(sock, mk(30), ['100', 'batu']),
        () => kartu.cmdBlackjack(sock, mk(30), ['100']),
        () => kartu.cmdTebakAngka(sock, mk(30), ['100']),
    ]) {
        await play();
        assert(last().includes('tidak bisa berjudi') && last().includes('minus 900'), last());
        assert.strictEqual(bal(30), -900);
    }
    assert.strictEqual(taruhan.judiWait(jidOf(30)), 0, 'ditolak karena minus tidak memakai jeda');
    // setelah hutang lunas (saldo >= 0) boleh berjudi lagi; menang tercatat
    setBal(30, 0);
    queue = [...WIN];
    await taruhan.koin(sock, mk(30), ['1000', 'angka']);
    assert.strictEqual(bal(30), -1000 + 1900);
    setBal(30, -900); // kembalikan ke kondisi semula untuk tes rapor di bawah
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

    console.log('✅ Semua tes judi lolos');
})().catch((e) => { console.error(e); process.exit(1); }).finally(() => { Math.random = realRandom; });
