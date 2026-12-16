// Soal matematika bernomor untuk `.cerdas math`: 1.000 soal dari mudah ke sulit.
// Soal dibuat otomatis dengan acak bersemai (seed = nomor), jadi nomor yang sama SELALU soal yang sama,
// tidak ada dua nomor dengan teks soal sama, dan semua jawaban berupa bilangan bulat >= 0.
// (Bukan salinan dari buku/dokumen mana pun.)

const TOTAL = 1000;

// pengacak bersemai (mulberry32)
function rngFor(n, salt) {
    let a = (Math.imul(n, 2654435761) ^ Math.imul(salt + 1, 40503)) >>> 0;
    return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const ri = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const rp = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

// ---- pembuat soal per jenis; semuanya mengembalikan { q, a } ----
const G = {
    tambah(rng, besar) {
        const [lo, hi] = besar ? [101, 999] : [11, 99];
        const a = ri(rng, lo, hi); const b = ri(rng, lo, hi);
        return { q: `Hitung: ${a} + ${b} = ?`, a: a + b };
    },
    kurang(rng, besar) {
        const [lo, hi] = besar ? [1001, 9999] : [21, 99];
        let a = ri(rng, lo, hi); let b = ri(rng, besar ? 101 : 11, hi);
        if (b > a) [a, b] = [b, a];
        if (a === b) a += 1;
        return { q: `Hitung: ${a} − ${b} = ?`, a: a - b };
    },
    kali(rng, besar) {
        const a = besar ? ri(rng, 11, 30) : ri(rng, 12, 99);
        const b = besar ? ri(rng, 11, 30) : ri(rng, 3, 9);
        return { q: `Hitung: ${a} × ${b} = ?`, a: a * b };
    },
    bagi(rng, besar) {
        const b = besar ? ri(rng, 11, 25) : ri(rng, 2, 9);
        const r = besar ? ri(rng, 11, 60) : ri(rng, 11, 99);
        return { q: `Hitung: ${b * r} ÷ ${b} = ?`, a: r };
    },
    campur(rng) {
        const bentuk = ri(rng, 0, 5);
        if (bentuk === 0) { const a = ri(rng, 5, 60); const b = ri(rng, 2, 12); const c = ri(rng, 2, 12); return { q: `Hitung: ${a} + ${b} × ${c} = ?`, a: a + b * c }; }
        if (bentuk === 1) { const a = ri(rng, 3, 40); const b = ri(rng, 3, 40); const c = ri(rng, 2, 12); return { q: `Hitung: (${a} + ${b}) × ${c} = ?`, a: (a + b) * c }; }
        if (bentuk === 2) { const a = ri(rng, 4, 25); const b = ri(rng, 3, 15); const c = ri(rng, 1, a * b - 1); return { q: `Hitung: ${a} × ${b} − ${c} = ?`, a: a * b - c }; }
        if (bentuk === 3) { const a = ri(rng, 20, 99); const b = ri(rng, 10, 99); const c = ri(rng, 1, a + b - 1); return { q: `Hitung: ${a} + ${b} − ${c} = ?`, a: a + b - c }; }
        if (bentuk === 4) { const a = ri(rng, 3, 15); const b = ri(rng, 3, 15); const c = ri(rng, 3, 15); const d = ri(rng, 3, 15); return { q: `Hitung: ${a} × ${b} + ${c} × ${d} = ?`, a: a * b + c * d }; }
        const b = ri(rng, 3, 30); const a = b + ri(rng, 2, 40); const c = ri(rng, 2, 12);
        return { q: `Hitung: (${a} − ${b}) × ${c} = ?`, a: (a - b) * c };
    },
    persen(rng, pilihanP = [5, 10, 15, 20, 25, 30, 40, 50, 60, 75], maksBasis = 60) {
        const p = pick(rng, pilihanP);
        const basis = 20 * ri(rng, 2, maksBasis); // kelipatan 20 supaya hasil selalu bulat
        const potongan = (p * basis) / 100;
        if (rng() < 0.5) return { q: `Berapa ${p}% dari ${rp(basis)}?`, a: potongan };
        return { q: `Harga sebuah barang Rp${rp(basis)}. Jika didiskon ${p}%, berapa rupiah yang harus dibayar?`, a: basis - potongan };
    },
    pangkat(rng) {
        const bentuk = ri(rng, 0, 4);
        if (bentuk === 0) { const n = ri(rng, 11, 60); return { q: `Hitung: ${n}² = ?`, a: n * n }; }
        if (bentuk === 1) { const n = ri(rng, 4, 60); return { q: `Hitung: √${n * n} = ?`, a: n }; }
        if (bentuk === 2) { const n = ri(rng, 2, 15); return { q: `Hitung: ${n}³ = ?`, a: n ** 3 }; }
        if (bentuk === 3) { const a = ri(rng, 3, 15); const b = ri(rng, 3, 15); return { q: `Hitung: ${a}² + ${b}² = ?`, a: a * a + b * b }; }
        const n = ri(rng, 5, 16); return { q: `Hitung: 2^${n} = ?`, a: 2 ** n };
    },
    fpbkpk(rng) {
        const g = ri(rng, 2, 12);
        let x; let y;
        do { x = ri(rng, 2, 9); y = ri(rng, 2, 9); } while (x === y || gcd(x, y) !== 1);
        const A = g * x; const B = g * y;
        return rng() < 0.5 ? { q: `FPB dari ${A} dan ${B} adalah?`, a: g } : { q: `KPK dari ${A} dan ${B} adalah?`, a: g * x * y };
    },
    cerita(rng) {
        const bentuk = ri(rng, 0, 7);
        if (bentuk === 0) { const k = ri(rng, 3, 12); const p = 500 * ri(rng, 2, 30); return { q: `Budi membeli ${k} buku seharga Rp${rp(p)} per buku. Berapa rupiah total yang harus ia bayar?`, a: k * p }; }
        if (bentuk === 1) { const t = 1000 * ri(rng, 5, 90); const u = t + 1000 * ri(rng, 1, 60); return { q: `Ani punya uang Rp${rp(u)}. Ia membeli tas seharga Rp${rp(t)}. Berapa rupiah sisa uangnya?`, a: u - t }; }
        if (bentuk === 2) { const v = 5 * ri(rng, 8, 24); const h = ri(rng, 2, 9); return { q: `Mobil melaju ${v} km/jam selama ${h} jam. Berapa km jarak yang ditempuh?`, a: v * h }; }
        if (bentuk === 3) { const n = ri(rng, 3, 8); const rata = ri(rng, 60, 95); return { q: `Rata-rata nilai ${n} kali ujian adalah ${rata}. Berapa jumlah seluruh nilainya?`, a: n * rata }; }
        if (bentuk === 4) { const a = ri(rng, 20, 90); const b = ri(rng, 20, 90); const c = ri(rng, 5, a + b - 1); return { q: `Di kandang ada ${a} ayam dan ${b} bebek. Jika ${c} ekor dijual, berapa ekor yang tersisa?`, a: a + b - c }; }
        if (bentuk === 5) { const k = ri(rng, 4, 15); const m = ri(rng, 6, 24); const r = ri(rng, 1, k * m - 1); return { q: `Toko menerima ${k} kardus berisi ${m} botol per kardus. Jika ${r} botol pecah, berapa botol yang masih utuh?`, a: k * m - r }; }
        if (bentuk === 6) { const n = ri(rng, 3, 12); const bagian = 500 * ri(rng, 2, 40); return { q: `${n} orang membagi rata uang Rp${rp(n * bagian)}. Berapa rupiah bagian tiap orang?`, a: bagian }; }
        const p = ri(rng, 8, 60); const l = ri(rng, 5, 40);
        return rng() < 0.5 ? { q: `Persegi panjang berukuran ${p} cm × ${l} cm. Berapa cm² luasnya?`, a: p * l } : { q: `Persegi panjang berukuran ${p} cm × ${l} cm. Berapa cm kelilingnya?`, a: 2 * (p + l) };
    },
    tantangan(rng) {
        const bentuk = ri(rng, 0, 6);
        if (bentuk === 0) { const a = ri(rng, 101, 999); const b = ri(rng, 11, 29); return { q: `Hitung: ${a} × ${b} = ?`, a: a * b }; }
        if (bentuk === 1) { const n = ri(rng, 41, 99); return { q: `Hitung: ${n}² = ?`, a: n * n }; }
        if (bentuk === 2) { const a1 = ri(rng, 1, 20); const d = ri(rng, 2, 9); const k = ri(rng, 15, 60); return { q: `Suku ke-${k} dari deret ${a1}, ${a1 + d}, ${a1 + 2 * d}, ... adalah?`, a: a1 + (k - 1) * d }; }
        if (bentuk === 3) return G.persen(rng, [15, 35, 45, 65, 85], 100);
        if (bentuk === 4) { const a = ri(rng, 11, 30); const b = ri(rng, 11, 30); const c = ri(rng, 11, 30); const d = ri(rng, 11, 30); return { q: `Hitung: ${a} × ${b} + ${c} × ${d} = ?`, a: a * b + c * d }; }
        if (bentuk === 5) { const n = ri(rng, 30, 200); return { q: `Jumlah semua bilangan bulat dari 1 sampai ${n} adalah?`, a: (n * (n + 1)) / 2 }; }
        const a = ri(rng, 5, 40); const b = ri(rng, 5, 40); const d = ri(rng, 2, 30); const c = d + ri(rng, 2, 30);
        return { q: `Hitung: (${a} + ${b}) × (${c} − ${d}) = ?`, a: (a + b) * (c - d) };
    },
};

// Pembagian nomor -> topik, waktu menjawab, dan hadiah koin
const BAGIAN = [
    { sampai: 50, topik: 'Penjumlahan', gen: (r) => G.tambah(r, false) },
    { sampai: 100, topik: 'Penjumlahan', gen: (r) => G.tambah(r, true) },
    { sampai: 150, topik: 'Pengurangan', gen: (r) => G.kurang(r, false) },
    { sampai: 200, topik: 'Pengurangan', gen: (r) => G.kurang(r, true) },
    { sampai: 250, topik: 'Perkalian', gen: (r) => G.kali(r, false) },
    { sampai: 300, topik: 'Perkalian', gen: (r) => G.kali(r, true) },
    { sampai: 350, topik: 'Pembagian', gen: (r) => G.bagi(r, false) },
    { sampai: 400, topik: 'Pembagian', gen: (r) => G.bagi(r, true) },
    { sampai: 500, topik: 'Operasi Campuran', gen: (r) => G.campur(r) },
    { sampai: 600, topik: 'Persen', gen: (r) => G.persen(r) },
    { sampai: 700, topik: 'Pangkat & Akar', gen: (r) => G.pangkat(r) },
    { sampai: 800, topik: 'FPB & KPK', gen: (r) => G.fpbkpk(r) },
    { sampai: 900, topik: 'Soal Cerita', gen: (r) => G.cerita(r) },
    { sampai: 1000, topik: 'Tantangan', gen: (r) => G.tantangan(r) },
];
const waktuMs = (n) => (n <= 200 ? 30_000 : n <= 400 ? 40_000 : n <= 500 ? 45_000 : 60_000);
const hadiah = (n) => (n <= 400 ? 80 : n <= 700 ? 100 : 150);

// Jawaban untuk angka >= 1000 diterima dengan atau tanpa titik ribuan: "1250" atau "1.250"
const jawaban = (a) => (a >= 1000 ? `${a}/${rp(a)}` : String(a));

let cache = null;
function build() {
    const seen = new Set();
    const list = [];
    for (let n = 1; n <= TOTAL; n++) {
        const bagian = BAGIAN.find((b) => n <= b.sampai);
        let s;
        for (let salt = 0; salt < 200; salt++) {
            s = bagian.gen(rngFor(n, salt));
            if (!seen.has(s.q)) break;
        }
        seen.add(s.q);
        list.push({ nomor: n, topik: bagian.topik, q: s.q, nilai: s.a, a: jawaban(s.a), timeMs: waktuMs(n), reward: hadiah(n) });
    }
    return list;
}

// Soal nomor n (1..TOTAL)
function getSoal(n) {
    if (!cache) cache = build();
    return cache[n - 1] || null;
}

module.exports = { TOTAL, getSoal };
