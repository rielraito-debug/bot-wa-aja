// Tes .cerdas math (soal matematika bernomor). Jalankan: node scripts/test-kuis-math.js
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kuis-math-test-'));

const assert = require('assert');
const { stmts } = require('../lib/db');
const mathSoal = require('../lib/kuis-math');
const kuis = require('../lib/kuis');

const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const num = (s) => Number(String(s).replace(/\./g, ''));

// 1. generator: 1000 soal, unik, stabil, jawaban bulat >= 0, bisa diketik dengan/tanpa titik ribuan
assert.strictEqual(mathSoal.TOTAL, 1000);
const texts = new Set();
for (let n = 1; n <= 1000; n++) {
    const s = mathSoal.getSoal(n);
    assert.strictEqual(s.nomor, n);
    assert(Number.isInteger(s.nilai) && s.nilai >= 0 && s.nilai < 1e7, `nomor ${n}: ${s.nilai}`);
    assert(!texts.has(s.q), `soal ganda di nomor ${n}: ${s.q}`);
    texts.add(s.q);
    const variants = s.a.split('/');
    assert(variants.includes(String(s.nilai)), `nomor ${n}`);
    if (s.nilai >= 1000) assert.strictEqual(variants.length, 2);
    assert(s.timeMs >= 30_000 && s.reward > 0);
}
assert.strictEqual(mathSoal.getSoal(0), null); assert.strictEqual(mathSoal.getSoal(1001), null);
assert.strictEqual(mathSoal.getSoal(25).q, mathSoal.getSoal(25).q);

// 2. kebenaran jawaban dihitung ulang dari teks soal
const evalExpr = (e) => {
    const js = e.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/²/g, '**2').replace(/³/g, '**3').replace(/\^/g, '**').replace(/√(\d+)/g, 'Math.sqrt($1)');
    assert(/^[0-9+\-*/().\sMathsqrt]+$/.test(js), js);
    return Function(`"use strict"; return (${js});`)();
};
let dicek = 0;
for (let n = 1; n <= 1000; n++) {
    const s = mathSoal.getSoal(n);
    let m;
    if ((m = s.q.match(/^Hitung: (.+) = \?$/))) { assert.strictEqual(evalExpr(m[1]), s.nilai, `${n}: ${s.q}`); dicek++; }
    else if ((m = s.q.match(/^Berapa (\d+)% dari ([\d.]+)\?$/))) { assert.strictEqual((Number(m[1]) * num(m[2])) / 100, s.nilai, s.q); dicek++; }
    else if ((m = s.q.match(/^Harga sebuah barang Rp([\d.]+)\. Jika didiskon (\d+)%/))) { assert.strictEqual(num(m[1]) - (Number(m[2]) * num(m[1])) / 100, s.nilai, s.q); dicek++; }
    else if ((m = s.q.match(/^FPB dari (\d+) dan (\d+)/))) { assert.strictEqual(gcd(+m[1], +m[2]), s.nilai, s.q); dicek++; }
    else if ((m = s.q.match(/^KPK dari (\d+) dan (\d+)/))) { assert.strictEqual((+m[1] * +m[2]) / gcd(+m[1], +m[2]), s.nilai, s.q); dicek++; }
    else if ((m = s.q.match(/^Suku ke-(\d+) dari deret (\d+), (\d+),/))) { assert.strictEqual(+m[2] + (+m[1] - 1) * (+m[3] - +m[2]), s.nilai, s.q); dicek++; }
    else if ((m = s.q.match(/^Jumlah semua bilangan bulat dari 1 sampai (\d+)/))) { assert.strictEqual((+m[1] * (+m[1] + 1)) / 2, s.nilai, s.q); dicek++; }
}
assert(dicek >= 700, `hanya ${dicek} soal yang diverifikasi ulang`);
// topik per rentang nomor
assert.strictEqual(mathSoal.getSoal(1).topik, 'Penjumlahan'); assert.strictEqual(mathSoal.getSoal(150).topik, 'Pengurangan');
assert.strictEqual(mathSoal.getSoal(300).topik, 'Perkalian'); assert.strictEqual(mathSoal.getSoal(400).topik, 'Pembagian');
assert.strictEqual(mathSoal.getSoal(900).topik, 'Soal Cerita'); assert.strictEqual(mathSoal.getSoal(1000).topik, 'Tantangan');

// 3. perintah .cerdas math lewat sock palsu
(async () => {
    const out = [];
    const sock = { sendMessage: async (_t, m) => out.push(m) };
    const chat = '120363@g.us';
    const msgFrom = (n) => ({ key: { remoteJid: chat, participant: `${n}@s.whatsapp.net` } });
    const last = () => out[out.length - 1].text;
    const jawab = async (n, teks) => kuis.checkAnswer(sock, msgFrom(n), teks);

    // nomor berurutan; soal yang belum selesai menahan soal berikutnya (nomor tidak maju)
    await kuis.cmdCerdas(sock, msgFrom(1), ['math']);
    assert(last().includes('Matematika · Penjumlahan · No. 1/1000'), last());
    assert(last().includes(mathSoal.getSoal(1).q) && last().includes('30 detik') && last().includes('80 koin'), last());
    await kuis.cmdCerdas(sock, msgFrom(2), ['math']);
    assert(last().includes('Masih ada soal'), last());
    // petunjuk angka tidak membocorkan jawaban
    await kuis.cmdHint(sock, msgFrom(2));
    const jwb1 = mathSoal.getSoal(1).a;
    assert(last().includes('Petunjuk') && last().includes(`${jwb1.length} digit`) && !/\d{3}/.test(last().replace(`${jwb1.length} digit`, '')), last());
    // jawaban salah diabaikan, benar dapat koin (setengah karena memakai petunjuk)
    assert.strictEqual(await jawab(3, '0'), false);
    const sebelum = (stmts.getEconomy.get('3@s.whatsapp.net') || { balance: 0 }).balance;
    assert.strictEqual(await jawab(3, mathSoal.getSoal(1).a.split('/')[0]), true);
    assert(last().includes('Benar') && last().includes('+40 koin'), last());
    assert.strictEqual(stmts.getEconomy.get('3@s.whatsapp.net').balance - sebelum, 40);

    // soal berikutnya nomor 2
    await kuis.cmdCerdas(sock, msgFrom(1), ['math']);
    assert(last().includes('No. 2/1000'), last());
    await kuis.cmdNyerah(sock, msgFrom(1));
    assert(last().includes('Jawabannya'));

    // lompat ke nomor tertentu, lalu lanjut dari nomor itu; angka >= 1000 diterima dengan titik
    await kuis.cmdCerdas(sock, msgFrom(1), ['math', '60']);
    assert(last().includes('No. 60/1000') && last().includes('Rp') === false, last());
    assert.strictEqual(await jawab(4, '1.505'), true, 'jawaban dengan titik ribuan diterima');
    await kuis.cmdCerdas(sock, msgFrom(1), ['mtk']);
    assert(last().includes('No. 61/1000'), last());
    assert.strictEqual(await jawab(4, mathSoal.getSoal(61).a.split('/')[0]), true);

    // hadiah & waktu naik di soal sulit
    await kuis.cmdCerdas(sock, msgFrom(1), ['math', '1000']);
    assert(last().includes('Tantangan') && last().includes('60 detik') && last().includes('150 koin'), last());
    assert.strictEqual(await jawab(4, mathSoal.getSoal(1000).a.split('/')[0]), true);
    // setelah nomor 1000 kembali ke 1
    await kuis.cmdCerdas(sock, msgFrom(1), ['math']);
    assert(last().includes('No. 1/1000'), last());
    await kuis.cmdNyerah(sock, msgFrom(1));

    // nomor tidak valid: ditolak tanpa memajukan nomor
    for (const bad of ['0', '1001', 'abc', '-5', '2.5']) {
        await kuis.cmdCerdas(sock, msgFrom(1), ['math', bad]);
        assert(last().includes('Nomor soal matematika 1-1000'), `${bad}: ${last()}`);
    }
    await kuis.cmdCerdas(sock, msgFrom(1), ['math']);
    assert(last().includes('No. 2/1000'), 'nomor tidak maju oleh input yang salah');
    await kuis.cmdNyerah(sock, msgFrom(1));

    // nomor dihitung per chat
    const chat2 = '999@g.us';
    await kuis.cmdCerdas(sock, { key: { remoteJid: chat2, participant: '1@s.whatsapp.net' } }, ['math']);
    assert(last().includes('No. 1/1000'), 'chat lain mulai dari 1');
    await kuis.cmdNyerah(sock, { key: { remoteJid: chat2, participant: '1@s.whatsapp.net' } });

    // daftar kategori menyebut math; kategori lain tetap jalan
    await kuis.cmdCerdas(sock, msgFrom(1), ['list']);
    assert(last().includes('.cerdas math'));
    await kuis.cmdCerdas(sock, msgFrom(1), ['sejarah']);
    assert(last().includes('CERDAS CERMAT — Sejarah'), last());
    await kuis.cmdNyerah(sock, msgFrom(1));

    console.log('✅ Semua tes .cerdas math lolos');
})().catch((e) => { console.error(e); process.exit(1); });
