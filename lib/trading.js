// Trading: pasar saham, komoditas, dan kripto fiktif yang terhubung dengan inflasi (lib/inflasi.js) dan pasar item (lib/pasar.js).
//
// Cara kerja harga (disimulasikan tiap menit, dihitung "menyusul" saat ada yang membuka pasar, jadi tidak butuh timer):
//  - Tiap aset punya HARGA WAJAR (fundamental) = harga dasar × inflasi^β × indeks sektor^γ × faktor uang beredar × efek berita.
//    • Emas β besar → naik saat inflasi (lindung nilai). Saham pertanian/perikanan/tambang/dungeon mengikuti harga item sejenis di pasar.
//    • BitKoin mengikuti uang beredar per pemain. MemeKoin: sangat liar, cenderung turun, sering pump & dump.
//  - Harga asli bergerak acak (volatilitas per aset + faktor pasar bersama + tren bull/bear) dan pelan-pelan tertarik ke harga wajar.
//  - Berita acak menggeser harga (langsung) dan harga wajar (sebagian, memudar dalam beberapa hari).
//  - Order pemain menggeser harga: harga = harga awal × e^(±jumlah unit / kedalaman pasar). Dampaknya bergantung pada jumlah unit saja
//    (tidak bisa dicurangi dengan jual-lalu-beli-lagi), dan aset ilikuid seperti MemeKoin gampang dipompa.
//  - Biaya broker 0,25% tiap transaksi (hangus, jadi penyedot uang) dan dividen harian untuk saham.
// Angka acak diambil dari kunci rahasia server (HMAC), jadi tidak bisa ditebak dari luar.
const crypto = require('crypto');
const { db, stmts, MAX_BALANCE } = require('./db');
const economy = require('./economy');
const inflasi = require('./inflasi');
const pasar = require('./pasar');
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

const TICK_MS = 60_000; // harga dan berita diperbarui setiap menit
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const WITA = 8 * HOUR_MS;
const TICKS_PER_DAY = 1440;
const MAX_STEPS = 10080;               // maksimal menyusul 7 hari (bot mati lebih lama dari itu: lompat)
const REV_HALF_LIFE_DAYS = 7;         // harga tertarik ke harga wajar dengan waktu paruh 7 hari
const K_REV = Math.LN2 / (REV_HALF_LIFE_DAYS * TICKS_PER_DAY);
const SHOCK_DECAY = Math.pow(0.5, 1 / (2 * TICKS_PER_DAY)); // efek berita memudar, waktu paruh 2 hari
const MAX_TICK_MOVE = 0.01;           // pembatas gerak (circuit breaker) per menit, di luar berita
const FEE_RATE = 0.0025;
const MIN_FEE = 10;
const MIN_ORDER = 1000;               // nilai order minimal
const MAX_PORTFOLIO = 1_000_000_000;   // nilai maksimal seluruh aset trading satu pemain (saat membeli)
const MAX_LAMBDA = 0.3;               // satu order maksimal menggeser harga ±30% (lebih besar dari itu: pecah jadi beberapa order)

// type: saham | komoditas | kripto. beta = kepekaan ke inflasi, sector/gamma = ikut harga item sektor, money = ikut uang beredar,
// vol = volatilitas harian, rho = korelasi ke pasar, evt = rata-rata berita per hari, mag = rentang besar berita, liq = likuiditas (koin),
// div = dividen harian (rasio harga), drift = tren harian bawaan, frac = boleh pecahan
const ASSETS = Object.freeze([
    { code: 'BNK', name: 'Bank Nusantara', emoji: '🏦', type: 'saham', base: 1200, beta: 0.9, vol: 0.015, rho: 0.6, evt: 0.3, mag: [0.001, 0.003], liq: 60_000_000, div: 0.0008 },
    { code: 'TNI', name: 'Tani Makmur', emoji: '🌾', type: 'saham', base: 850, beta: 0.8, sector: 'nanem', gamma: 0.8, vol: 0.02, rho: 0.5, evt: 0.35, mag: [0.001, 0.003], liq: 30_000_000, div: 0.0008 },
    { code: 'IKN', name: 'Samudra Perikanan', emoji: '🎣', type: 'saham', base: 1500, beta: 0.8, sector: 'mancing', gamma: 0.8, vol: 0.02, rho: 0.5, evt: 0.35, mag: [0.03, 0.08], liq: 30_000_000, div: 0.0008 },
    { code: 'TMB', name: 'Tambang Raya', emoji: '⛏️', type: 'saham', base: 3200, beta: 0.8, sector: 'tambang', gamma: 0.8, vol: 0.03, rho: 0.55, evt: 0.4, mag: [0.001, 0.006], liq: 30_000_000, div: 0.0005 },
    { code: 'DGN', name: 'Dungeon Corp', emoji: '🗡️', type: 'saham', base: 5500, beta: 0.7, sector: 'dungeon', gamma: 0.8, vol: 0.035, rho: 0.6, evt: 0.45, mag: [0.001, 0.008], liq: 20_000_000, div: 0 },
    { code: 'CBP', name: 'CBP', emoji: '🏢', type: 'saham', base: 1800, beta: 0.9, vol: 0.018, rho: 0.55, evt: 0.28, mag: [0.001, 0.004], liq: 55_000_000, div: 0.0007 },
    { code: 'ASII', name: 'Astra International', emoji: '🚗', type: 'saham', base: 5200, beta: 0.9, vol: 0.018, rho: 0.6, evt: 0.32, mag: [0.001, 0.004], liq: 75_000_000, div: 0.0008 },
    { code: 'BBCA', name: 'Bank Central Asia', emoji: '🏦', type: 'saham', base: 9200, beta: 0.85, vol: 0.014, rho: 0.55, evt: 0.32, mag: [0.001, 0.003], liq: 100_000_000, div: 0.0008 },
    { code: 'BBRI', name: 'Bank Rakyat Indonesia', emoji: '🏦', type: 'saham', base: 4300, beta: 0.9, vol: 0.018, rho: 0.6, evt: 0.3, mag: [0.001, 0.004], liq: 90_000_000, div: 0.0009 },
    { code: 'BMRI', name: 'Bank Mandiri', emoji: '🏦', type: 'saham', base: 6100, beta: 0.9, vol: 0.017, rho: 0.6, evt: 0.3, mag: [0.001, 0.004], liq: 85_000_000, div: 0.0008 },
    { code: 'BBNI', name: 'Bank Negara Indonesia', emoji: '🏦', type: 'saham', base: 5000, beta: 0.9, vol: 0.019, rho: 0.6, evt: 0.28, mag: [0.001, 0.004], liq: 70_000_000, div: 0.0008 },
    { code: 'ADRO', name: 'Alamtri Resources', emoji: '⛏️', type: 'saham', base: 2600, beta: 0.85, sector: 'tambang', gamma: 0.45, vol: 0.025, rho: 0.58, evt: 0.3, mag: [0.001, 0.005], liq: 65_000_000, div: 0.001 },
    { code: 'CSN', name: 'CSN', emoji: '🏭', type: 'saham', base: 1400, beta: 0.85, vol: 0.02, rho: 0.55, evt: 0.25, mag: [0.001, 0.004], liq: 45_000_000, div: 0.0006 },
    // Saham bank & perbankan global
    { code: 'BRI', name: 'Bank Rakyat Indonesia', emoji: '🏦', type: 'saham', group: 'bank', base: 4300, beta: 0.9, vol: 0.012, rho: 0.6, evt: 0.3, mag: [0.001, 0.003], liq: 90_000_000, div: 0.0009 },
    { code: 'JPM', name: 'JPMorgan Chase', emoji: '🌐', type: 'saham', group: 'bank', base: 18_500, beta: 0.7, vol: 0.011, rho: 0.55, evt: 0.25, mag: [0.001, 0.003], liq: 120_000_000, div: 0.0007 },
    // Saham ekonomi guild
    { code: 'MNC', name: 'Mancing Corp', emoji: '🎣', type: 'saham', group: 'guild', base: 1500, beta: 0.5, sector: 'mancing', gamma: 0.8, vol: 0.014, rho: 0.45, evt: 0.28, mag: [0.001, 0.003], liq: 35_000_000, div: 0.0005 },
    { code: 'PTN', name: 'Petani Nusantara', emoji: '🌾', type: 'saham', group: 'guild', base: 1200, beta: 0.5, sector: 'nanem', gamma: 0.8, vol: 0.014, rho: 0.45, evt: 0.28, mag: [0.001, 0.003], liq: 35_000_000, div: 0.0005 },
    // Trading ala Timothy Ronald
    { code: 'BTC', name: 'Bitcoin', emoji: '₿', type: 'kripto', group: 'trading', base: 2_500_000, beta: 0, money: 1.2, vol: 0.018, rho: 0.7, evt: 0.65, mag: [0.001, 0.004], liq: 100_000_000, frac: true },
    { code: 'FRX', name: 'Forex', emoji: '💱', type: 'forex', group: 'trading', base: 15_000, beta: 0, vol: 0.006, rho: -0.1, evt: 0.35, mag: [0.001, 0.002], liq: 90_000_000, frac: true },
    { code: 'ETH', name: 'Ethereum', emoji: '◆', type: 'kripto', group: 'trading', base: 1_250_000, beta: 0, money: 1.0, vol: 0.02, rho: 0.65, evt: 0.55, mag: [0.001, 0.004], liq: 80_000_000, frac: true },
    { code: 'MC', name: 'Meme Coin', emoji: '🐸', type: 'kripto', group: 'trading', base: 120, beta: 0, vol: 0.035, rho: 0.5, evt: 0.5, mag: [0.001, 0.005], liq: 8_000_000, drift: -0.005, frac: true },
    // Indeks gabungan (dihitung dari aset penyusunnya, bukan bergerak sendiri)
    { code: 'NVDA', name: 'NVIDIA — indeks gabungan trading', emoji: '🟩', type: 'index', group: 'index', indexKind: 'trading', base: 10_000, beta: 0, vol: 0, rho: 0, evt: 0, mag: [0, 0], liq: 150_000_000 },
    { code: 'IHSG', name: 'IHSG — indeks gabungan ekonomi', emoji: '🇮🇩', type: 'index', group: 'index', indexKind: 'ihsg', base: 5_000, beta: 0, vol: 0, rho: 0, evt: 0, mag: [0, 0], liq: 150_000_000 },
    { code: 'EMS', name: 'Emas Batangan', emoji: '🥇', type: 'komoditas', base: 250_000, beta: 1.3, vol: 0.01, rho: -0.2, evt: 0.15, mag: [0.001, 0.002], liq: 80_000_000, div: 0, frac: true },
    { code: 'KRP', name: 'BitKoin', emoji: '₿', type: 'kripto', base: 2_500_000, beta: 0, money: 1.5, vol: 0.035, rho: 0.7, evt: 0.8, mag: [0.001, 0.02], liq: 100_000_000, div: 0, frac: true },
    { code: 'MEM', name: 'MemeKoin', emoji: '🐸', type: 'kripto', base: 120, beta: 0, vol: 0.15, rho: 0.5, evt: 1.5, mag: [0.001, 0.05], liq: 5_000_000, div: 0, drift: -0.03, frac: true },
]);
const BY_CODE = new Map(ASSETS.map((a) => [a.code, a]));
const TYPE_LABEL = { saham: '📊 Saham', komoditas: '🪙 Komoditas', kripto: '🪙 Kripto', forex: '💱 Forex', index: '📉 Indeks Gabungan' };

const NEWS = {
    BNK: {
        pos: ['Bank sentral memangkas suku bunga acuan, kredit diperkirakan tumbuh.', 'Bank Nusantara mencatat lonjakan laba bersih dan kredit bermasalah turun.', 'Akuisisi bank digital disetujui regulator, prospek ekspansi menguat.', 'Kepercayaan nasabah pulih setelah audit independen mengonfirmasi kondisi likuiditas sehat.'],
        neg: ['Audit menemukan dugaan kredit fiktif oleh sejumlah pejabat, regulator membuka penyelidikan.', 'Kebocoran data nasabah memicu pemeriksaan otoritas dan kekhawatiran investor.', 'Rasio kredit macet meningkat setelah sejumlah debitur besar gagal bayar.', 'Direksi diperiksa terkait dugaan manipulasi laporan keuangan.'],
    },
    TNI: {
        pos: ['Panen raya mencatat hasil di atas perkiraan, pasokan pangan diproyeksi melimpah.', 'Kontrak pengadaan pupuk dan benih baru mendorong prospek pendapatan.', 'Teknologi irigasi baru meningkatkan produktivitas lahan mitra.', 'Ekspor hasil pertanian mendapat akses pasar baru di kawasan Asia.'],
    },
    IKN: {
        pos: ['Permintaan ekspor ikan meningkat setelah kontrak pasokan baru ditandatangani.', 'Sertifikasi mutu membuka akses produk perikanan ke pasar premium.', 'Hasil budidaya meningkat berkat teknologi pakan dan tambak baru.', 'Harga ikan dunia menguat akibat pasokan dari negara pesaing menurun.'],
        neg: ['Temuan dugaan pencemaran di area budidaya memicu audit lingkungan.', 'Penyakit ikan menyebar di sejumlah tambak mitra, produksi diperkirakan terganggu.', 'Otoritas memperketat aturan tangkap setelah laporan penangkapan berlebih.', 'Kontainer ekspor tertahan karena temuan pelanggaran standar rantai dingin.'],
    },
    TMB: {
        pos: ['Survei menemukan cadangan mineral baru, prospek produksi meningkat.', 'Harga komoditas logam dunia melonjak setelah pasokan global mengetat.', 'Izin ekspansi tambang disetujui setelah kajian lingkungan rampung.', 'Kontrak penjualan jangka panjang dengan pembeli industri resmi diteken.'],
        neg: ['Penyelidikan dugaan korupsi izin tambang membuat proyek ekspansi tertunda.', 'Operasional dihentikan sementara setelah audit menemukan pelanggaran keselamatan.', 'Harga mineral dunia melemah karena permintaan industri turun.', 'Aksi mogok pekerja menghambat pengiriman hasil tambang.', 'Laporan pencemaran sungai memicu pemeriksaan dan potensi denda lingkungan.'],
    },
    DGN: {
        pos: ['Penemuan area eksplorasi baru meningkatkan pasokan artefak langka.', 'Tim ekspedisi berhasil membuka jalur dungeon yang sebelumnya tertutup.', 'Permintaan perlengkapan langka melonjak setelah turnamen besar diumumkan.'],
        neg: ['Insiden ekspedisi membuat akses dungeon utama ditutup untuk evaluasi.', 'Dugaan manipulasi hasil ekspedisi memicu investigasi pengelola.', 'Pasokan artefak membanjir setelah eksplorasi besar-besaran, harga pasar melemah.'],
    },
    EMS: {
        pos: ['Ketegangan geopolitik mendorong investor beralih ke aset lindung nilai.', 'Bank sentral sejumlah negara menambah cadangan emas.', 'Inflasi global membuat permintaan emas fisik meningkat.'],
        neg: ['Data inflasi melandai, minat terhadap aset lindung nilai berkurang.', 'Penguatan mata uang utama menekan permintaan emas.', 'Investor mengambil keuntungan setelah reli harga emas berkepanjangan.'],
    },
    KRP: {
        pos: ['ETF kripto mencatat arus dana masuk besar selama beberapa sesi perdagangan.', 'Perusahaan pembayaran besar mulai menerima BitKoin untuk transaksi.', 'Pembaruan jaringan sukses memangkas biaya transaksi dan menarik pengguna baru.', 'Dana institusi masuk setelah regulasi aset digital memberi kepastian hukum.', 'Adopsi dompet digital melonjak, volume transaksi BitKoin mencetak rekor.'],
    },
    MEM: {
        pos: ['MemeKoin viral setelah komunitas global mengumumkan kampanye adopsi.', 'Bursa besar mengumumkan pencatatan MemeKoin, volume perdagangan melonjak.', 'Integrasi MemeKoin ke gim populer memicu gelombang pembelian komunitas.', 'Tokoh teknologi menyebut proyek MemeKoin dalam konferensi, minat pasar meningkat.'],
    },
};
NEWS.BTC = { pos: ['Arus dana institusi ke produk Bitcoin menguat setelah minat investor pulih.', 'Aktivitas jaringan Bitcoin meningkat dan volume transaksi spot bertambah.'], neg: ['Arus keluar ETF dan aksi ambil untung menekan Bitcoin.', 'Likuidasi posisi leverage meningkat setelah volatilitas pasar global melonjak.'] };
NEWS.ETH = { pos: ['Aktivitas aplikasi terdesentralisasi meningkat dan biaya jaringan lebih efisien.', 'Arus masuk dana institusi mendukung prospek Ethereum.'], neg: ['Aktivitas jaringan melemah dan investor mengurangi eksposur aset berisiko.', 'Penurunan likuiditas pasar kripto memicu aksi jual Ethereum.'] };
NEWS.FRX = { pos: ['Data ekonomi dan ekspektasi kebijakan moneter memperkuat mata uang utama terhadap sekeranjang valuta.', 'Arus modal masuk ke pasar valuta meningkat setelah data tenaga kerja melampaui perkiraan.'], neg: ['Perbedaan kebijakan suku bunga antarnegara menekan nilai tukar dalam perdagangan valuta.', 'Data ekonomi melemah dan volatilitas pasar valuta meningkat.'] };
NEWS.MC = { pos: ['Komunitas Meme Coin mencatat kenaikan pengguna aktif dan volume perdagangan.', 'Listing pada platform perdagangan baru mendorong minat spekulatif Meme Coin.'], neg: ['Pemegang besar melepas token dan likuiditas Meme Coin menipis.', 'Minat komunitas mereda setelah reli spekulatif kehilangan momentum.'] };
NEWS.BRI = { pos: ['Pertumbuhan kredit mikro dan kualitas aset membaik, memperkuat prospek BRI.', 'Laporan kinerja menunjukkan peningkatan laba dan penurunan kredit bermasalah.'], neg: ['Kenaikan biaya dana dan risiko kredit menekan proyeksi laba BRI.', 'Investor mencermati kenaikan kredit bermasalah pada segmen pinjaman mikro.'] };
NEWS.JPM = { pos: ['Pendapatan perbankan investasi dan kualitas kredit JPMorgan melampaui ekspektasi.', 'Kinerja bisnis wealth management menguat dan menopang laba JPMorgan Chase.'], neg: ['Proyeksi biaya kredit meningkat di tengah ketidakpastian ekonomi global.', 'Regulator memperketat pengawasan risiko dan kebutuhan modal perbankan besar.'] };
NEWS.MNC = { pos: ['Hasil tangkapan dan permintaan ikan meningkat sehingga pendapatan sektor perikanan menguat.', 'Harga jual hasil mancing naik seiring pasokan pasar yang lebih terbatas.'], neg: ['Pasokan ikan berlebih menekan harga jual dan margin usaha perikanan.', 'Permintaan hasil laut melemah sehingga prospek sektor perikanan terkoreksi.'] };
NEWS.PTN = { pos: ['Hasil panen meningkat dan permintaan komoditas pertanian menopang pendapatan petani.', 'Harga hasil panen menguat setelah pasokan musiman berkurang.'], neg: ['Panen berlimpah menekan harga komoditas pertanian.', 'Biaya pupuk dan operasional meningkat sehingga margin sektor pertanian menyusut.'] };
NEWS.saham = {
    pos: ['{n} membukukan pertumbuhan laba dan prospek usaha menguat.', 'Permintaan produk {n} meningkat setelah kontrak bisnis baru diumumkan.', 'Investor institusi menambah kepemilikan {n} karena prospek jangka panjang membaik.'],
    neg: ['{n} menghadapi tekanan biaya operasional dan proyeksi laba diturunkan.', 'Persaingan usaha meningkat, investor menilai ulang prospek {n}.', 'Laporan keuangan {n} memicu kekhawatiran pasar setelah target kinerja tidak tercapai.'],
};
const HOT_NEWS = {
    BNK: {
        pos: ['Bank Nusantara mengumumkan laba tahunan berlipat dan investor institusi masuk besar-besaran.', 'Akuisisi strategis bernilai jumbo disetujui; saham Bank Nusantara menjadi sorotan pasar.', 'Audit khusus membuktikan aset bank jauh di atas perkiraan, kepercayaan publik melonjak.'],
        neg: ['Skandal korupsi besar-besaran terungkap; sejumlah petinggi Bank Nusantara ditetapkan sebagai tersangka.', 'Dokumen audit mengungkap dugaan penggelapan dana jumbo dan regulator membekukan sejumlah transaksi.', 'Krisis likuiditas mencuat setelah nasabah korporasi menarik dana besar-besaran.']
    },
    TNI: {
        pos: ['Tani Makmur mendapat kontrak pangan nasional bernilai fantastis dan menjadi sorotan publik.', 'Teknologi pertanian revolusioner meningkatkan hasil panen secara drastis; investor berebut masuk.', 'Ekspor pangan Tani Makmur menembus pasar global setelah kesepakatan besar diumumkan.']
    },
    IKN: {
        pos: ['Kontrak ekspor ikan bernilai jumbo diumumkan; saham Samudra Perikanan ramai diburu publik.', 'Penemuan teknologi budidaya baru melipatgandakan kapasitas produksi dan menarik investor besar.'],
        neg: ['Skandal korupsi besar dalam izin perikanan terungkap; kontrak utama dibekukan.', 'Wabah penyakit ikan meluas dan memaksa penutupan sejumlah fasilitas produksi utama.', 'Pencemaran besar di kawasan budidaya memicu pencabutan izin dan gugatan bernilai jumbo.']
    },
    TMB: {
        pos: ['Penemuan deposit mineral raksasa diumumkan; Tambang Raya menjadi incaran investor global.', 'Kontrak ekspor mineral bernilai fantastis dan izin ekspansi besar mengangkat prospek perusahaan.'],
        neg: ['Skandal korupsi tambang berskala besar terbongkar; izin utama dibekukan dan petinggi diperiksa.', 'Temuan kerusakan lingkungan masif memicu penghentian operasi dan ancaman denda besar.', 'Cadangan mineral utama dilaporkan jauh di bawah estimasi setelah audit independen.']
    },
    DGN: {
        pos: ['Ekspedisi menemukan dungeon kelas mitos dengan artefak bernilai luar biasa; saham Dungeon Corp diburu.', 'Dungeon Corp memenangkan hak eksklusif eksplorasi wilayah baru yang sangat kaya artefak.'],
        neg: ['Korupsi besar dalam pengelolaan dungeon terungkap; izin eksplorasi utama dibekukan.', 'Bencana ekspedisi menghancurkan fasilitas dungeon utama dan menghentikan operasi perusahaan.']
    },
    EMS: {
        pos: ['Krisis geopolitik global memicu lonjakan permintaan emas sebagai aset perlindungan.', 'Bank sentral besar mengumumkan pembelian emas dalam skala rekor.'],
        neg: ['Kesepakatan damai global dan penguatan mata uang memicu aksi jual besar-besaran emas.', 'Audit menemukan cadangan emas sejumlah lembaga jauh lebih besar dari perkiraan sehingga premi pasar anjlok.']
    },
    KRP: {
        pos: ['ETF BitKoin mencatat arus dana masuk bersejarah; adopsi institusi mengguncang pasar kripto.', 'Perusahaan teknologi raksasa mengumumkan BitKoin sebagai aset cadangan strategis.', 'Regulasi global memberi kepastian hukum dan mendorong gelombang adopsi BitKoin.']
    },
    MEM: {
        pos: ['Bursa kripto papan atas mengumumkan listing MemeKoin; komunitas global memicu reli besar.', 'Tokoh publik kelas dunia mendukung MemeKoin dan volume perdagangan melonjak tajam.', 'MemeKoin resmi terintegrasi ke platform besar dengan jutaan pengguna.']
    }
};

const RARE_DROP_ASSETS = new Set(['KRP', 'MEM', 'TNI']);
const COMPOSITE_ASSETS = new Set(['NVDA', 'IHSG']);
const COMPOSITE_MEMBERS = Object.freeze({
    NVDA: ['BTC', 'FRX', 'ETH', 'MC'],
    IHSG: ['BNK', 'BRI', 'JPM', 'BBCA', 'BBRI', 'BMRI', 'BBNI', 'TNI', 'PTN', 'IKN', 'MNC', 'TMB', 'ADRO', 'DGN', 'CSN']
});


db.exec(`
CREATE TABLE IF NOT EXISTS trade_state (asset TEXT PRIMARY KEY, price REAL NOT NULL, shock REAL NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS trade_candle (asset TEXT NOT NULL, hour INTEGER NOT NULL, o REAL NOT NULL, h REAL NOT NULL, l REAL NOT NULL, c REAL NOT NULL, PRIMARY KEY (asset, hour));
CREATE TABLE IF NOT EXISTS trade_news (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, asset TEXT NOT NULL, pct REAL NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS trade_hold (user_jid TEXT NOT NULL, asset TEXT NOT NULL, qty REAL NOT NULL, cost REAL NOT NULL, PRIMARY KEY (user_jid, asset));
CREATE TABLE IF NOT EXISTS trade_stats (user_jid TEXT PRIMARY KEY, realized REAL NOT NULL DEFAULT 0, fees REAL NOT NULL DEFAULT 0, divs REAL NOT NULL DEFAULT 0, trades INTEGER NOT NULL DEFAULT 0);
`);
const q = {
    states: db.prepare('SELECT asset, price, shock FROM trade_state'),
    setState: db.prepare('INSERT INTO trade_state (asset, price, shock) VALUES (?,?,?) ON CONFLICT(asset) DO UPDATE SET price=excluded.price, shock=excluded.shock'),
    candle: db.prepare('SELECT o, h, l, c FROM trade_candle WHERE asset=? AND hour=?'),
    setCandle: db.prepare('INSERT INTO trade_candle (asset, hour, o, h, l, c) VALUES (?,?,?,?,?,?) ON CONFLICT(asset, hour) DO UPDATE SET h=excluded.h, l=excluded.l, c=excluded.c'),
    candles: db.prepare('SELECT hour, o, h, l, c FROM trade_candle WHERE asset=? AND hour>=? ORDER BY hour'),
    firstCandle: db.prepare('SELECT hour, o FROM trade_candle WHERE asset=? ORDER BY hour LIMIT 1'),
    pruneCandle: db.prepare('DELETE FROM trade_candle WHERE hour < ?'),
    addNews: db.prepare('INSERT INTO trade_news (ts, asset, pct, text) VALUES (?,?,?,?)'),
    news: db.prepare('SELECT ts, asset, pct, text FROM trade_news ORDER BY id DESC LIMIT ?'),
    newsOf: db.prepare('SELECT ts, pct, text FROM trade_news WHERE asset=? ORDER BY id DESC LIMIT ?'),
    pruneNews: db.prepare('DELETE FROM trade_news WHERE id <= (SELECT MAX(id) FROM trade_news) - 300'),
    clearProtectedBadNews: db.prepare("DELETE FROM trade_news WHERE asset='TNI' AND pct < 0"),
    hold: db.prepare('SELECT qty, cost FROM trade_hold WHERE user_jid=? AND asset=?'),
    holds: db.prepare('SELECT asset, qty, cost FROM trade_hold WHERE user_jid=? AND qty > 0'),
    holders: db.prepare('SELECT user_jid, qty FROM trade_hold WHERE asset=? AND qty > 0'),
    setHold: db.prepare('INSERT INTO trade_hold (user_jid, asset, qty, cost) VALUES (?,?,?,?) ON CONFLICT(user_jid, asset) DO UPDATE SET qty=excluded.qty, cost=excluded.cost'),
    delHold: db.prepare('DELETE FROM trade_hold WHERE user_jid=? AND asset=?'),
    stats: db.prepare('SELECT realized, fees, divs, trades FROM trade_stats WHERE user_jid=?'),
    addStats: db.prepare('INSERT INTO trade_stats (user_jid, realized, fees, divs, trades) VALUES (?,?,?,?,?) ON CONFLICT(user_jid) DO UPDATE SET realized=realized+excluded.realized, fees=fees+excluded.fees, divs=divs+excluded.divs, trades=trades+excluded.trades'),
    top: db.prepare('SELECT user_jid, realized, trades FROM trade_stats WHERE trades > 0 ORDER BY realized DESC LIMIT ?'),
    delUserHold: db.prepare('DELETE FROM trade_hold WHERE user_jid=?'),
    delUserStats: db.prepare('DELETE FROM trade_stats WHERE user_jid=?'),
};
// Hapus hanya headline TNI lama yang bertentangan dengan aturan penurunan khususnya.
q.clearProtectedBadNews.run();
const kvGet = (k) => stmts.getKv.get(k)?.value;
const kvSet = (k, v) => stmts.setKv.run(k, String(v));

// ---------- angka acak rahasia ----------
let seed = null;
function getSeed() {
    if (seed) return seed;
    seed = kvGet('trade_seed');
    if (!seed) { seed = crypto.randomBytes(24).toString('hex'); kvSet('trade_seed', seed); }
    return seed;
}
function unit(key) {
    const h = crypto.createHmac('sha256', getSeed()).update(key).digest();
    return (h.readUInt32BE(0) * 2097152 + (h.readUInt32BE(4) >>> 11)) / 9007199254740992; // [0,1)
}
function gauss(key) {
    const u1 = Math.max(unit(`${key}:a`), 1e-12), u2 = unit(`${key}:b`);
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// ---------- konteks pasar (inflasi, item, uang beredar) ----------
function marketContext(now) {
    const P = inflasi.level(now);
    const sector = {};
    try {
        const { GAMES } = require('./minigame');
        const { DROP_ITEMS } = require('./dungeon');
        sector.nanem = pasar.sectorIndex(GAMES.nanem.items, now);
        sector.mancing = pasar.sectorIndex(GAMES.mancing.items, now);
        sector.tambang = pasar.sectorIndex(GAMES.tambang.items, now);
        sector.dungeon = pasar.sectorIndex(DROP_ITEMS, now);
    } catch (e) {}
    const st = inflasi.state(now);
    const money = st.pc && st.ref ? clamp(st.pc / st.ref, 0.2, 5) : 1;
    return { P, sector, money };
}
function fundamental(a, ctx, shock = 1) {
    let f = a.base * Math.pow(ctx.P, a.beta || 0);
    if (a.sector) f *= Math.pow(ctx.sector[a.sector] || 1, a.gamma || 1);
    if (a.money) f *= Math.pow(ctx.money, a.money);
    return f * shock;
}
function updateCompositeIndexes(states, previous, t, candles) {
    for (const code of ['NVDA', 'IHSG']) {
        const a = BY_CODE.get(code), members = COMPOSITE_MEMBERS[code], state = states.get(code);
        if (!a || !state) continue;
        const changes = members.map((m) => {
            const before = previous.get(m), after = states.get(m)?.price;
            return before > 0 && after > 0 ? after / before - 1 : 0;
        });
        const avg = changes.reduce((x, y) => x + y, 0) / Math.max(1, changes.length);
        const cap = code === 'NVDA' ? 0.01 : 0.01;
        state.price = Math.max(floorPrice(a), Math.min(ceilingPrice(a), state.price * (1 + clamp(avg, -cap, cap))));
        touchCandle(candles, code, t, state.price);
    }
}
const floorPrice = (a) => a.base * 0.02;
const ceilingPrice = (a) => a.base * 1_000_000; // pengaman agar compounding berita tidak overflow

// ---------- mesin harga ----------
const loadStates = () => new Map(q.states.all().map((r) => [r.asset, { price: r.price, shock: r.shock }]));
const regimeNow = () => Number(kvGet('trade_regime')) || 0;

function touchCandle(candles, code, t, price) {
    const hour = Math.floor(t / HOUR_MS);
    const key = `${code}:${hour}`;
    let c = candles.get(key);
    if (!c) { const row = q.candle.get(code, hour); c = row ? { ...row } : { o: price, h: price, l: price, c: price }; candles.set(key, c); }
    c.h = Math.max(c.h, price); c.l = Math.min(c.l, price); c.c = price;
}
function flushCandles(candles, now) {
    for (const [key, c] of candles) { const [code, hour] = key.split(':'); q.setCandle.run(code, Number(hour), c.o, c.h, c.l, c.c); }
    q.pruneCandle.run(Math.floor(now / HOUR_MS) - 14 * 24);
}

function maybeTriggerCryptoCrash(t, idx, states, candles) {
    // Crash pertama dijadwalkan acak pada menit 1-60 sejak pasar mulai; berikutnya minimal 24 jam.
    for (const code of ['MEM']) {
        const a = BY_CODE.get(code);
        const state = states.get(code);
        if (!a || !state) continue;
        const lastCrash = Number(kvGet(`trade_crash_last_${code}`)) || 0;
        let due;
        if (!lastCrash) {
            let firstDue = Number(kvGet(`trade_crash_first_due_${code}`)) || 0;
            if (!firstDue) {
                const marketStart = Number(kvGet('trade_crash_market_start')) || t;
                if (!kvGet('trade_crash_market_start')) kvSet('trade_crash_market_start', marketStart);
                firstDue = marketStart + (1 + Math.floor(unit(`crypto-first-crash-minute:${code}`) * 60)) * TICK_MS;
                kvSet(`trade_crash_first_due_${code}`, firstDue);
            }
            due = firstDue;
        } else {
            due = Number(kvGet(`trade_crash_next_due_${code}`)) || (lastCrash + DAY_MS);
        }
        if (t < due) continue;
        const drop = 0.20 + unit(`crypto-crash-size:${code}:${idx}`) * 0.20;
        state.price = Math.max(floorPrice(a), state.price * (1 - drop));
        state.shock = Math.max(0.1, state.shock * (1 - drop * 0.8));
        touchCandle(candles, code, t, state.price);
        const stories = code === 'KRP' ? [
            'BREAKING: Otoritas keuangan membuka penyelidikan besar terhadap cadangan dan transparansi BitKoin; kepanikan memicu aksi jual tajam.',
            'BREAKING: Bursa kripto utama menghentikan sementara penarikan setelah gangguan likuiditas besar; BitKoin terseret aksi jual global.',
            'BREAKING: Kebocoran data dan dugaan manipulasi pasar pada platform perdagangan besar mengguncang kepercayaan investor BitKoin.'
        ] : [
            'BREAKING: Dugaan manipulasi pasokan token dan transaksi orang dalam terungkap; MemeKoin mengalami aksi jual besar-besaran.',
            'BREAKING: Bursa utama mengumumkan peninjauan serius atas listing MemeKoin setelah aktivitas perdagangan mencurigakan.',
            'BREAKING: Dompet besar memindahkan token ke bursa secara serentak; kepanikan komunitas memicu kejatuhan MemeKoin.'
        ];
        const story = stories[Math.floor(unit(`crypto-crash-story:${code}:${idx}`) * stories.length)];
        q.addNews.run(t, code, -drop, story);
        kvSet(`trade_crash_last_${code}`, t);
        kvSet(`trade_crash_next_due_${code}`, t + DAY_MS);
        if (code === 'KRP') {
            const gold = BY_CODE.get('EMS');
            const goldState = states.get('EMS');
            if (gold && goldState) {
                const rise = 0.15 + unit(`gold-safe-haven-rally:${idx}`) * 0.25;
                goldState.price = Math.min(ceilingPrice(gold), goldState.price * (1 + rise));
                goldState.shock = Math.max(0.1, goldState.shock * (1 + rise * 0.6));
                touchCandle(candles, 'EMS', t, goldState.price);
                q.addNews.run(t, 'EMS', rise, 'BREAKING: Investor beralih ke emas sebagai aset lindung nilai setelah kejatuhan BitKoin; permintaan emas melonjak tajam.');
            }
        }
    }
}
function pushMinuteHeadline(t, idx, states, candles) {
    // Tepat satu peristiwa pasar dipilih tiap menit. Berita dan dampak harga
    // berasal dari peristiwa yang sama, seperti reaksi pasar terhadap katalis.
    const headlineAssets = ASSETS.filter((a) => !COMPOSITE_ASSETS.has(a.code));
    const totalWeight = headlineAssets.reduce((sum, a) => sum + Math.max(0.01, a.evt), 0);
    let pick = unit(`headline-asset:${idx}`) * totalWeight;
    let a = headlineAssets[headlineAssets.length - 1];
    for (const candidate of headlineAssets) {
        pick -= Math.max(0.01, candidate.evt);
        if (pick <= 0) { a = candidate; break; }
    }
    const pool = NEWS[a.code] || NEWS[a.type] || NEWS.saham;
    if (['KRP', 'MEM'].includes(a.code) && Number(kvGet(`trade_${a.code}_recovery_until`)) > t) {
        q.addNews.run(t, a.code, 0, a.code === 'KRP' ? 'BitKoin masih dalam fase pemulihan bertahap; pergerakan dibatasi sekitar 0,1%-1% per menit.' : 'MemeKoin masih dalam fase pemulihan bertahap; pergerakan dibatasi sekitar 0,1%-1% per menit.');
        return;
    }
    const hotPool = HOT_NEWS[a.code];
    const hotChance = ['KRP', 'MEM'].includes(a.code) ? 0.00002 : 0.0001; // berita ekstrem sangat langka agar pasar tidak runaway
    const hot = Boolean(hotPool) && unit(`headline-hot:${idx}`) < hotChance;
    const canFall = Array.isArray(pool.neg) && (!RARE_DROP_ASSETS.has(a.code) || unit(`rare-news-drop:${a.code}:${idx}`) < 0.03);
    const positive = !canFall || unit(`headline-tone:${idx}`) >= 0.5;
    const hotStories = hotPool?.[positive ? 'pos' : 'neg'];
    const mag = RARE_DROP_ASSETS.has(a.code) && !positive
        ? 0.0001 + unit(`rare-news-magnitude:${a.code}:${idx}`) * 0.0099 // penurunan langka dibatasi maksimal 1%
        : hot
            ? (['KRP', 'MEM'].includes(a.code) ? 0.05 + unit(`headline-hot-magnitude:${idx}`) * 0.45 : 0.01 + unit(`headline-hot-magnitude:${idx}`) * 0.04) // kripto 5%-50%; saham/komoditas 1%-5%
            : a.mag[0] + unit(`headline-magnitude:${idx}`) * (a.mag[1] - a.mag[0]);
    const pct = positive ? mag : -mag;
    const state = states.get(a.code);
    state.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), state.price * (1 + pct)));
    state.shock = Math.max(0.1, state.shock * (1 + 0.6 * pct));
    touchCandle(candles, a.code, t, state.price);
    const storyPool = hot && hotStories?.length ? hotStories : null;
    const story = storyPool
        ? storyPool[Math.floor(unit(`headline-hot-story:${idx}`) * storyPool.length)]
        : newsText(a, pct, t);
    q.addNews.run(t, a.code, pct, story);
}

function maybeTriggerTradingCrash(t, idx, states, candles) {
    // Krisis likuiditas/likuidasi leverage terjadi acak; dampaknya khusus aset trading.
    if (unit(`trading-margin-event:${idx}`) >= 0.0007) return;
    const candidates = ['BTC', 'FRX', 'ETH', 'MC'];
    const code = candidates[Math.floor(unit(`trading-margin-asset:${idx}`) * candidates.length)];
    const a = BY_CODE.get(code), st = states.get(code);
    if (!a || !st) return;
    const drop = 0.20 + unit(`trading-margin-drop:${idx}`) * 0.30;
    st.price = Math.max(floorPrice(a), st.price * (1 - drop));
    st.shock = Math.max(0.1, st.shock * (1 - drop * 0.7));
    touchCandle(candles, code, t, st.price);
    const stories = [
        `BREAKING: Data inflasi dan kebijakan suku bunga memicu volatilitas tajam; posisi leverage ${a.name} terkena margin call dan likuidasi berantai.`,
        `BREAKING: Gangguan likuiditas memicu forced selling pada ${a.name}; sejumlah posisi trader terkena margin call dan harga terkoreksi tajam.`,
        `BREAKING: Arus keluar dana besar dan lonjakan volume jual menekan ${a.name}; bursa mencatat likuidasi posisi leverage secara beruntun.`
    ];
    q.addNews.run(t, code, -drop, stories[Math.floor(unit(`trading-margin-story:${idx}`) * stories.length)]);
}
function newsText(a, pct, t) {
    const pool = NEWS[a.code] || NEWS[a.type] || NEWS.saham;
    const set = pool[pct > 0 ? 'pos' : 'neg'] || pool.pos;
    return set[Math.floor(unit(`nt:${a.code}:${t / TICK_MS}`) * set.length)].replace('{n}', a.name);
}

let lastAdvanceTarget = 0;
let restartCrashPending = Boolean(Number(kvGet('trade_ts')));
function applyRestartCryptoCrashes(t, states, candles) {
    for (const code of ['KRP', 'MEM']) {
        const a = BY_CODE.get(code);
        const state = states.get(code);
        if (!a || !state) continue;
        const drop = 0.40 + unit(`crypto-restart-crash:${code}:${t}`) * 0.10;
        state.price = Math.max(floorPrice(a), state.price * (1 - drop));
        state.shock = Math.max(0.1, state.shock * 0.55);
        touchCandle(candles, code, t, state.price);
        const stories = code === 'KRP' ? [
            'BREAKING: BitKoin terkoreksi tajam setelah arus keluar dana institusi dan likuidasi posisi leverage memicu gelombang jual.',
            'BREAKING: Kekhawatiran atas likuiditas bursa dan aksi ambil untung besar memicu koreksi tajam BitKoin.',
            'BREAKING: Sentimen pasar kripto memburuk setelah regulator mengumumkan pemeriksaan ketat terhadap platform perdagangan besar.'
        ] : [
            'BREAKING: MemeKoin anjlok setelah investor besar melepas token dalam jumlah masif dan memicu kepanikan komunitas.',
            'BREAKING: Bursa kripto meninjau aktivitas perdagangan MemeKoin setelah terdeteksi transaksi mencurigakan dan likuiditas menipis.',
            'BREAKING: Gelombang aksi ambil untung dan keluarnya dompet besar menekan harga MemeKoin secara tajam.'
        ];
        q.addNews.run(t, code, -drop, stories[Math.floor(unit(`crypto-restart-story:${code}:${t}`) * stories.length)]);
        kvSet(`trade_${code}_recovery_until`, t + DAY_MS);
        kvSet(`trade_${code}_restart_last`, t);
    }
}
function advance(now = Date.now()) {
    const target = Math.floor(now / TICK_MS) * TICK_MS;
    if (target === lastAdvanceTarget && q.states.get()) return;
    const states = loadStates();
    let ts = Number(kvGet('trade_ts')) || 0;
    if (ts && target <= ts && states.size >= ASSETS.length) { lastAdvanceTarget = target; return; } // belum ada tick baru
    const ctx = marketContext(now);
    const candles = new Map();

    db.transaction(() => {
        // aset baru / pertama kali dipakai: mulai dari harga wajar
        for (const a of ASSETS) if (!states.has(a.code)) { const p = fundamental(a, ctx); states.set(a.code, { price: p, shock: 1 }); touchCandle(candles, a.code, target, p); q.setState.run(a.code, p, 1); }
        if (!ts) ts = target;
        let n = Math.floor((target - ts) / TICK_MS);
        if (n > MAX_STEPS) {
            // bot lama mati: periode yang dilompati cukup dihitung "tertarik ke harga wajar" + berita memudar, sisanya (7 hari terakhir) disimulasikan
            const skipped = n - MAX_STEPS, pull = 1 - Math.pow(1 - K_REV, skipped), fade = Math.pow(SHOCK_DECAY, skipped);
            for (const a of ASSETS) { const s = states.get(a.code); s.shock = 1 + (s.shock - 1) * fade; s.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), RARE_DROP_ASSETS.has(a.code) ? Math.max(s.price * 0.99, s.price * Math.exp(Math.log(fundamental(a, ctx, s.shock) / s.price) * pull)) : s.price * Math.exp(Math.log(fundamental(a, ctx, s.shock) / s.price) * pull))); }
            ts = target - MAX_STEPS * TICK_MS; n = MAX_STEPS;
        }
        const volMult = clamp(1 + 0.8 * Math.abs(ctx.P - 1), 1, 1.6); // inflasi/deflasi besar → pasar lebih bergejolak
        let regime = regimeNow();
        for (let k = 1; k <= n; k++) {
            const t = ts + k * TICK_MS, idx = t / TICK_MS;
            if (idx % 12 === 0) regime = clamp(regime * 0.97 + 0.25 * gauss(`reg:${idx}`), -1, 1); // tren bull/bear berganti pelan
            const Z = gauss(`mkt:${idx}`);
            const previousPrices = new Map([...states].map(([code, st]) => [code, st.price]));
            for (const a of ASSETS) {
                const s = states.get(a.code);
                if (COMPOSITE_ASSETS.has(a.code)) continue;
                if (['KRP', 'MEM'].includes(a.code) && Number(kvGet(`trade_${a.code}_recovery_until`)) > t) {
                    const recovery = 0.001 + unit(`krp-recovery:${idx}`) * 0.009;
                    s.price = Math.min(ceilingPrice(a), s.price * (1 + recovery));
                    s.shock = 1 + (s.shock - 1) * SHOCK_DECAY;
                    touchCandle(candles, a.code, t, s.price);
                    continue;
                }
                const F = fundamental(a, ctx, s.shock);
                const sigma = (a.vol / Math.sqrt(TICKS_PER_DAY)) * volMult;
                const rho = clamp(a.rho, -0.9, 0.9);
                const e = gauss(`${a.code}:${idx}`);
                let ret = K_REV * Math.log(F / s.price) + (a.drift || 0) / TICKS_PER_DAY + (regime * 0.004 * Math.sign(a.rho || 1)) / TICKS_PER_DAY
                    + sigma * (rho * Z + Math.sqrt(1 - rho * rho) * e);
                const rareDrop = RARE_DROP_ASSETS.has(a.code) && unit(`rare-drop:${a.code}:${idx}`) < 0.02;
                ret = clamp(ret, RARE_DROP_ASSETS.has(a.code) ? (rareDrop ? -0.01 : 0) : -MAX_TICK_MOVE, MAX_TICK_MOVE);
                s.price *= Math.exp(ret);
                s.shock = 1 + (s.shock - 1) * SHOCK_DECAY;
                s.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), s.price));
                touchCandle(candles, a.code, t, s.price);
            }
            maybeTriggerTradingCrash(t, idx, states, candles);
            updateCompositeIndexes(states, previousPrices, t, candles);
            // Feed berita selalu mendapat minimal satu kabar baru pada setiap tick 1 menit.
            if (restartCrashPending) {
                applyRestartCryptoCrashes(t, states, candles);
                restartCrashPending = false;
            }
            pushMinuteHeadline(t, idx, states, candles);
        }
        kvSet('trade_regime', regime);
        for (const a of ASSETS) { const s = states.get(a.code); q.setState.run(a.code, s.price, s.shock); }
        flushCandles(candles, now);
        q.pruneNews.run();
        kvSet('trade_ts', target);
        payDividends(now);
    })();
    lastAdvanceTarget = target;
}

function payDividends(now) {
    const day = Math.floor((now + WITA) / DAY_MS);
    const last = Number(kvGet('trade_div_day')) || day;
    kvSet('trade_div_day', Math.max(day, last));
    if (day <= last) return;
    const days = Math.min(7, day - last);
    const states = loadStates();
    for (const a of ASSETS) {
        if (!a.div) continue;
        const price = states.get(a.code)?.price || 0;
        for (const h of q.holders.all(a.code)) {
            const amt = Math.floor(h.qty * price * a.div * days);
            if (amt <= 0) continue;
            economy.ensureUser(h.user_jid);
            stmts.addBalance.run(amt, amt, h.user_jid);
            q.addStats.run(h.user_jid, 0, 0, amt, 0);
        }
    }
}

// ---------- baca harga ----------
function priceOf(code, now = Date.now()) { advance(now); return loadStates().get(code)?.price; }
function allPrices(now = Date.now()) { advance(now); const s = loadStates(); return ASSETS.map((a) => ({ ...a, price: s.get(a.code).price, shock: s.get(a.code).shock })); }
function closeAt(code, ms) {
    const hour = Math.floor(ms / HOUR_MS);
    const c = q.candle.get(code, hour) || q.candles.all(code, hour)[0];
    if (c) return c.c ?? c.o;
    const first = q.firstCandle.get(code);
    return first ? first.o : null;
}
function changeOver(code, price, ms, now) { const old = closeAt(code, now - ms); return old ? price / old - 1 : null; }
function sparkline(code, hours, now) {
    const rows = q.candles.all(code, Math.floor(now / HOUR_MS) - hours + 1);
    if (rows.length < 2) return '';
    const v = rows.map((r) => r.c), lo = Math.min(...v), hi = Math.max(...v), bars = '▁▂▃▄▅▆▇█';
    return v.map((x) => bars[hi === lo ? 3 : Math.round(((x - lo) / (hi - lo)) * 7)]).join('');
}
const valuation = (code, now) => {
    const a = BY_CODE.get(code), s = loadStates().get(code);
    const ratio = s.price / fundamental(a, marketContext(now), s.shock) * (1 + (unit(`an:${code}:${Math.floor(now / DAY_MS)}`) - 0.5) * 0.1); // pendapat analis sedikit meleset
    return ratio < 0.93 ? '🟢 Analis: murah (layak beli)' : ratio > 1.07 ? '🔴 Analis: mahal (waspada)' : '🟡 Analis: wajar (tahan)';
};

// ---------- order pemain ----------
const round4 = (x) => Math.round(x * 10000) / 10000;
const holdings = (jid) => { const e = stmts.getEconomy.get(jid); return (e?.balance || 0) + (e?.bank || 0); };
const portfolioValue = (jid, prices) => q.holds.all(jid).reduce((s, h) => s + h.qty * prices.get(h.asset).price, 0);
const priceMap = (now) => { advance(now); return new Map([...loadStates()].map(([k, v]) => [k, v])); };

function setPriceAfterTrade(a, newPrice, now) {
    const s = loadStates().get(a.code);
    const p = Math.min(ceilingPrice(a), Math.max(floorPrice(a), newPrice));
    q.setState.run(a.code, p, s.shock);
    const candles = new Map(); touchCandle(candles, a.code, now, p); flushCandles(candles, now);
}

// Kedalaman pasar dalam unit: makin dalam, makin kecil dampak order
const depthOf = (a) => a.liq / a.base;
const lambdaOf = (a, qty) => qty / depthOf(a);
const execBuy = (lam) => (lam < 1e-9 ? 1 : (Math.exp(lam) - 1) / lam);      // rata-rata harga saat harga naik e^lam
const execSell = (lam) => (lam < 1e-9 ? 1 : (1 - Math.exp(-lam)) / lam);   // rata-rata harga saat harga turun e^-lam

const buyTx = db.transaction((jid, a, want, now) => {
    advance(now);
    const prices = priceMap(now), p = prices.get(a.code).price;
    const pv = portfolioValue(jid, prices);
    const room = MAX_PORTFOLIO - pv;
    if (room < MIN_ORDER) return { err: 'cap', max: MAX_PORTFOLIO };
    const balance = stmts.getEconomy.get(jid)?.balance || 0;
    const step = a.frac ? 0.0001 : 1;
    const qtyCap = MAX_LAMBDA * depthOf(a);
    const totalFor = (qty) => { const lam = lambdaOf(a, qty), cost = Math.ceil(qty * p * execBuy(lam)), fee = Math.ceil(Math.max(MIN_FEE, cost * FEE_RATE)); return { lam, cost, fee }; };
    const fits = (qty) => { const t = totalFor(qty); return t.cost + t.fee <= balance && qty * p <= room && qty <= qtyCap; };
    let qty = want;
    if (want === 'all') {
        // jumlah terbesar yang muat di saldo (termasuk dampak & biaya), batas portofolio, dan kedalaman pasar
        let lo = 0, hi = Math.min(room / p, balance / p, qtyCap);
        for (let i = 0; i < 50; i++) { const mid = (lo + hi) / 2; if (fits(mid)) lo = mid; else hi = mid; }
        qty = Math.floor(lo / step) * step;
        for (let i = 0; i < 5 && qty > 0 && !fits(qty); i++) qty -= step;
        qty = Math.max(0, qty);
    }
    qty = a.frac ? round4(qty) : Math.floor(qty);
    if (!(qty > 0) || qty * p < MIN_ORDER) return { err: 'kecil' };
    if (qty > qtyCap + 1e-9) return { err: 'besar', max: a.frac ? round4(qtyCap) : Math.floor(qtyCap) };
    if (qty * p > room) return { err: 'cap', max: MAX_PORTFOLIO, room };
    const t = totalFor(qty), total = t.cost + t.fee;
    if (balance < total) return { err: 'saldo', need: total, balance };
    stmts.subBalance.run(total, total, jid);
    const cur = q.hold.get(jid, a.code);
    q.setHold.run(jid, a.code, round4((cur?.qty || 0) + qty), (cur?.cost || 0) + total);
    q.addStats.run(jid, 0, t.fee, 0, 1);
    const newPrice = p * Math.exp(t.lam);
    setPriceAfterTrade(a, newPrice, now);
    return { ok: true, qty, price: p, exec: t.cost / qty, cost: t.cost, fee: t.fee, total, impact: Math.exp(t.lam) - 1, newPrice };
});

const sellTx = db.transaction((jid, a, want, now) => {
    advance(now);
    const p = loadStates().get(a.code).price;
    const cur = q.hold.get(jid, a.code);
    if (!cur || cur.qty <= 0) return { err: 'kosong' };
    const qtyCap = MAX_LAMBDA * depthOf(a);
    let qty = want === 'all' ? Math.min(cur.qty, a.frac ? round4(qtyCap) : Math.floor(qtyCap)) : a.frac ? round4(want) : Math.floor(want);
    if (!(qty > 0)) return { err: 'kecil' };
    if (qty > cur.qty + 1e-9) return { err: 'kurang', have: cur.qty };
    if (qty > qtyCap + 1e-9) return { err: 'besar', max: a.frac ? round4(qtyCap) : Math.floor(qtyCap) };
    const lam = lambdaOf(a, qty);
    const gross = Math.floor(qty * p * execSell(lam)), fee = Math.min(gross, Math.max(MIN_FEE, Math.ceil(gross * FEE_RATE))), net = gross - fee;
    if (holdings(jid) + net > MAX_BALANCE) return { err: 'penuh', net };
    const all = qty >= cur.qty - 1e-9, costPart = all ? cur.cost : cur.cost * (qty / cur.qty);
    if (all) q.delHold.run(jid, a.code); else q.setHold.run(jid, a.code, round4(cur.qty - qty), cur.cost - costPart);
    if (net > 0) stmts.addBalance.run(net, net, jid);
    const profit = net - costPart;
    q.addStats.run(jid, profit, fee, 0, 1);
    const newPrice = p * Math.exp(-lam);
    setPriceAfterTrade(a, newPrice, now);
    return { ok: true, qty, price: p, gross, fee, net, profit, pct: costPart ? profit / costPart : 0, impact: 1 - Math.exp(-lam), newPrice, partial: want === 'all' && !all };
});

// ---------- tampilan ----------
const dec = (s) => String(s).replace('.', ','); // desimal pakai koma, ribuan pakai titik
const fmtPrice = (p) => (p >= 1000 ? formatNumber(Math.round(p)) : dec(p >= 100 ? p.toFixed(1) : p.toFixed(2)));
const fmtQty = (a, x) => (a.frac ? dec(round4(x)) : formatNumber(Math.round(x)));
const sign = (v) => (v >= 0 ? '+' : '−');
const pct1 = (v) => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(1)}%`);
const arrow = (v) => (v == null ? '▬' : v > 0.0005 ? `▲ ${(v * 100).toFixed(1)}%` : v < -0.0005 ? `▼ ${(Math.abs(v) * 100).toFixed(1)}%` : '▬ 0%');
const ago = (ms) => (ms < 90_000 ? 'baru saja' : ms < HOUR_MS ? `${Math.round(ms / 60_000)} menit lalu` : ms < DAY_MS ? `${Math.floor(ms / HOUR_MS)} jam lalu` : `${Math.floor(ms / DAY_MS)} hari lalu`);
const who = (msg) => normalizeJid(msg.key.participant || msg.key.remoteJid);
const reply = (sock, msg, text, mentions) => sock.sendMessage(msg.key.remoteJid, { text, mentions: mentions || [msg.key.participant || msg.key.remoteJid] });
const findAsset = (t) => BY_CODE.get(String(t || '').toUpperCase());
const HELP = '📈 *TRADING*\n\n*.trade* — papan harga\n*.trade info KODE* — detail, grafik, berita\n*.trade beli KODE JUMLAH* (atau *all*)\n*.trade jual KODE JUMLAH* (atau *all*)\n*.trade berita* — berita semua aset naik/turun + alasannya\n*.trade berita KODE* — berita satu aset\n*.trade top* — trader terbaik\n*.portofolio* — aset & untung-rugimu';

function parseQty(text, a) {
    const t = String(text || '').toLowerCase();
    if (['all', 'semua', 'max'].includes(t)) return 'all';
    if (!/^\d+([.,]\d{1,4})?$/.test(t)) return NaN;
    const n = Number(t.replace(',', '.'));
    if (!(n > 0)) return NaN;
    if (!a.frac && !Number.isInteger(n)) return NaN;
    return n;
}

// ---------- berita pasar: ringkasan SEMUA aset yang naik/turun + alasan ----------
const NEWS_WINDOW = DAY_MS;
const FLAT = 0.003; // di bawah ±0,3% dianggap stabil
function reasonsFor(a, change, ctx, regime, now) {
    const up = change > 0, out = [];
    const ev = q.newsOf.all(a.code, 20).filter((n) => now - n.ts <= NEWS_WINDOW && (n.pct > 0) === up);
    if (ev.length) out.push(ev[0].text.replace(/\.$/, ''));
    if (a.sector && ctx.sector[a.sector]) {
        const f = ctx.sector[a.sector];
        if (up && f >= 1.02) out.push(`harga item ${a.sector} sedang tinggi (${f.toFixed(2)}×)`);
        if (!up && f <= 0.98) out.push(`harga item ${a.sector} sedang rendah (${f.toFixed(2)}×)`);
    }
    if (a.beta > 0 && ctx.P) {
        if (up && ctx.P >= 1.02) out.push(`inflasi tinggi (${ctx.P.toFixed(2)}×) dorong harga`);
        if (!up && ctx.P <= 0.98) out.push(`deflasi (${ctx.P.toFixed(2)}×) menekan harga`);
    }
    if (a.money && ctx.money) {
        if (up && ctx.money >= 1.05) out.push('uang beredar banyak, dana mengalir ke kripto');
        if (!up && ctx.money <= 0.95) out.push('uang beredar menyusut, dana keluar dari kripto');
    }
    if (regime > 0.25 && up) out.push('pasar sedang bull');
    if (regime < -0.25 && !up) out.push('pasar sedang bear');
    if (a.drift && a.drift < 0 && !up) out.push('hype mereda, tren jangka panjang turun');
    if (!out.length) out.push(Math.abs(change) >= 0.03 ? 'aksi beli-jual ramai (spekulasi pasar)' : up ? 'permintaan beli sedikit lebih kuat' : 'tekanan jual ringan');
    return out.slice(0, 3);
}

function buildNews(now, target = null) {
    const ctx = marketContext(now), regime = regimeNow(), list = allPrices(now);
    const mood = regime > 0.25 ? '🐂 Bull' : regime < -0.25 ? '🐻 Bear' : '⚖️ Sideways';
    const rows = list.map((a) => ({ a, ch: changeOver(a.code, a.price, NEWS_WINDOW, now) })).filter((r) => r.ch != null);
    if (target) {
        const a = list.find((x) => x.code === target.code), ch = changeOver(a.code, a.price, NEWS_WINDOW, now), ch7 = changeOver(a.code, a.price, 7 * DAY_MS, now);
        let t = `📰 *BERITA ${a.emoji} ${a.code}* — ${a.name}\n💵 ${fmtPrice(a.price)} • 24 jam ${pct1(ch)} • 7 hari ${pct1(ch7)}\n`;
        if (ch != null && Math.abs(ch) >= FLAT) t += `\n${ch > 0 ? '📈' : '📉'} *Penyebab ${ch > 0 ? 'kenaikan' : 'penurunan'}:*\n${reasonsFor(a, ch, ctx, regime, now).map((r) => `• ${r}`).join('\n')}\n`;
        else t += '\n▬ Harga relatif stabil dalam 24 jam terakhir.\n';
        const ev = q.newsOf.all(a.code, 8);
        t += ev.length ? `\n🗞️ *Kabar terbaru*\n${ev.map((n) => `${n.pct > 0 ? '📈' : '📉'} ${pct1(n.pct)} — ${n.text} (${ago(now - n.ts)})`).join('\n')}` : '\n🗞️ Belum ada kabar khusus untuk aset ini.';
        return t;
    }
    const ups = rows.filter((r) => r.ch >= FLAT).sort((x, y) => y.ch - x.ch), downs = rows.filter((r) => r.ch <= -FLAT).sort((x, y) => x.ch - y.ch), flat = rows.filter((r) => Math.abs(r.ch) < FLAT);
    const line = (r) => `• ${r.a.emoji} *${r.a.code}* ${r.a.name} ${arrow(r.ch)}\n   ↳ ${reasonsFor(r.a, r.ch, ctx, regime, now).join('; ')}`;
    let t = `📰 *BERITA PASAR* (24 jam terakhir)\n${mood} • Inflasi ${ctx.P.toFixed(2)}× • ${ups.length} naik, ${downs.length} turun\n`;
    if (ups.length) t += `\n📈 *NAIK*\n${ups.map(line).join('\n')}\n`;
    if (downs.length) t += `\n📉 *TURUN*\n${downs.map(line).join('\n')}\n`;
    if (flat.length) t += `\n▬ *Stabil:* ${flat.map((r) => `${r.a.emoji} ${r.a.code}`).join(', ')}\n`;
    const ev = q.news.all(40).filter((n) => now - n.ts <= NEWS_WINDOW).slice(0, 6);
    if (ev.length) t += `\n🗞️ *Kabar terbaru*\n${ev.map((n) => `${n.pct > 0 ? '📈' : '📉'} *${n.asset}* ${pct1(n.pct)} — ${n.text} (${ago(now - n.ts)})`).join('\n')}\n`;
    return t + '\n_Detail aset: *.trade berita KODE* (contoh .trade berita BNK)_';
}

async function showMarket(sock, msg, now) {
    const list = allPrices(now), P = inflasi.level(now), regime = regimeNow();
    const mood = regime > 0.25 ? '🐂 Bull (cenderung naik)' : regime < -0.25 ? '🐻 Bear (cenderung turun)' : '⚖️ Sideways';
    let txt = `📈 *PASAR TRADING*\n${mood} • Inflasi ${P.toFixed(2)}x (${inflasi.label(P)})\n`;
    const sections = [
        ['🏦 SAHAM BANK', (x) => x.group === 'bank' || ['BNK', 'BBCA', 'BBRI', 'BMRI', 'BBNI'].includes(x.code)],
        ['🎰 SAHAM JUDI', (x) => x.code === 'CSN'],
        ['⚒️ SAHAM GUILD', (x) => x.group === 'guild' || ['TNI', 'IKN', 'TMB', 'ADRO', 'DGN'].includes(x.code)],
        ['📈 TRADING (TIMOTHY RONALD)', (x) => x.group === 'trading' || ['KRP', 'MEM'].includes(x.code)],
        ['📊 INDEX SAHAM GABUNGAN', (x) => x.group === 'index'],
        ['🧩 ASET LAIN', (x) => ['CBP', 'ASII', 'EMS'].includes(x.code)]
    ];
    for (const [label, test] of sections) {
        const rows = list.filter(test);
        if (!rows.length) continue;
        txt += `\n*${label}*\n`;
        for (const a of rows) txt += `${a.emoji} *${a.code}* ${a.name} — *${fmtPrice(a.price)}* ${arrow(changeOver(a.code, a.price, DAY_MS, now))}\n`;
    }
    txt += `\n💡 Harga normal bergerak maksimal sekitar 1% per menit. Peristiwa margin call/likuidasi dapat memicu koreksi ekstrem hingga 50%. NVDA mengikuti aset trading; IHSG mengikuti bank, ekonomi guild, dan casino.\n*.trade info KODE* • *.trade beli/jual KODE JUMLAH* • *.trade berita* • *.portofolio*\n_Biaya broker 0,25% • batas portofolio ${formatNumber(MAX_PORTFOLIO)} koin_`;
    await reply(sock, msg, txt);
}

async function showInfo(sock, msg, a, now) {
    const price = priceOf(a.code, now);
    const hi = q.candles.all(a.code, Math.floor(now / HOUR_MS) - 23), hi24 = Math.max(price, ...hi.map((r) => r.h)), lo24 = Math.min(price, ...hi.map((r) => r.l));
    const spark = sparkline(a.code, 24, now);
    let txt = `${a.emoji} *${a.name}* (${a.code}) — ${a.type}\n\n💵 Harga: *${fmtPrice(price)}* koin\n`
        + `🕒 1 jam: ${pct1(changeOver(a.code, price, HOUR_MS, now))} • 24 jam: ${pct1(changeOver(a.code, price, DAY_MS, now))} • 7 hari: ${pct1(changeOver(a.code, price, 7 * DAY_MS, now))}\n`
        + `⬆️ Tertinggi 24j: ${fmtPrice(hi24)} • ⬇️ Terendah: ${fmtPrice(lo24)}\n${spark ? `📉 24 jam: ${spark}\n` : ''}`
        + `${valuation(a.code, now)}\n`;
    if (a.div) txt += `💸 Dividen: ${(a.div * 100).toFixed(2)}% per hari\n`;
    txt += `\n_Faktor harga:_ ${a.beta ? `inflasi (peka ${a.beta}×)` : ''}${a.sector ? `${a.beta ? ', ' : ''}harga item ${a.sector}` : ''}${a.money ? 'uang beredar' : ''}${!a.beta && !a.sector && !a.money ? 'spekulasi murni' : ''}`;
    const news = q.newsOf.all(a.code, 3);
    if (news.length) txt += `\n\n📰 *Berita*\n${news.map((n) => `• ${n.pct > 0 ? '📈' : '📉'} ${n.text} (${ago(now - n.ts)})`).join('\n')}`;
    const mine = q.hold.get(who(msg), a.code);
    if (mine) txt += `\n\n👛 Kamu pegang ${fmtQty(a, mine.qty)} (nilai ${formatNumber(Math.round(mine.qty * price))} koin)`;
    await reply(sock, msg, txt);
}

async function cmdTrade(sock, msg, args = [], ctx, botConfig, now = Date.now()) {
    const jid = who(msg);
    const sub = String(args[0] || '').toLowerCase();
    if (!sub) return showMarket(sock, msg, now);
    if (['help', 'bantuan'].includes(sub)) return reply(sock, msg, HELP);
    if (['berita', 'news'].includes(sub)) {
        advance(now);
        const target = args[1] ? findAsset(args[1]) : null;
        if (args[1] && !target) return reply(sock, msg, `❌ Kode aset "${args[1]}" tidak ditemukan. Lihat kode di *.trade*`);
        return reply(sock, msg, buildNews(now, target));
    }
    if (sub === 'top') {
        const rows = q.top.all(10);
        if (!rows.length) return reply(sock, msg, '🏆 Belum ada trader. Jadilah yang pertama!');
        return sock.sendMessage(msg.key.remoteJid, { text: `🏆 *TRADER TERBAIK* (untung terealisasi)\n\n${rows.map((r, i) => `${i + 1}. @${jidToNumber(r.user_jid)} — ${sign(r.realized)}${formatNumber(Math.abs(Math.round(r.realized)))} koin (${r.trades}x)`).join('\n')}`, mentions: rows.map((r) => r.user_jid) });
    }
    if (['info', 'detail', 'chart', 'grafik'].includes(sub)) {
        const a = findAsset(args[1]);
        if (!a) return reply(sock, msg, `❌ Kode tidak dikenal. Pilih: ${ASSETS.map((x) => x.code).join(', ')}`);
        return showInfo(sock, msg, a, now);
    }
    if (['beli', 'buy', 'jual', 'sell'].includes(sub)) {
        const buying = ['beli', 'buy'].includes(sub);
        const a = findAsset(args[1]);
        if (!a) return reply(sock, msg, `❌ Format: *.trade ${sub} KODE JUMLAH*\nKode: ${ASSETS.map((x) => x.code).join(', ')}`);
        const qty = parseQty(args[2], a);
        if (Number.isNaN(qty)) return reply(sock, msg, `❌ Jumlah tidak valid. ${a.frac ? 'Boleh desimal (mis. 0.5)' : 'Harus bilangan bulat'} atau *all*.`);
        economy.ensureUser(jid);
        if (buying) {
            const r = buyTx(jid, a, qty, now);
            if (r.err === 'cap') return reply(sock, msg, `❌ Batas total aset trading ${formatNumber(MAX_PORTFOLIO)} koin tercapai. Jual sebagian dulu.`);
            if (r.err === 'kecil') return reply(sock, msg, `❌ Order terlalu kecil (minimal nilai ${formatNumber(MIN_ORDER)} koin) atau saldo tidak cukup.`);
            if (r.err === 'besar') return reply(sock, msg, `❌ Order terlalu besar untuk pasar ${a.code} (maksimal ${fmtQty(a, r.max)} unit sekali order, kalau tidak harga loncat ±30%). Pecah jadi beberapa order.`);
            if (r.err === 'saldo') return reply(sock, msg, `❌ Saldo tidak cukup. Butuh ${formatNumber(r.need)} koin (termasuk biaya broker), saldo ${formatNumber(r.balance)}.`);
            return reply(sock, msg, `✅ *BELI ${a.code}*\n${a.emoji} ${fmtQty(a, r.qty)} × ${fmtPrice(r.exec)} = ${formatNumber(r.cost)} koin\n🧾 Biaya broker: ${formatNumber(r.fee)} • Total: *${formatNumber(r.total)}*\n📊 Harga pasar ${fmtPrice(r.price)} → ${fmtPrice(r.newPrice)} (dampak order ${(r.impact * 100).toFixed(2)}%)\n💳 Saldo: ${formatNumber(economy.getBalance(jid))}`);
        }
        const r = sellTx(jid, a, qty, now);
        if (r.err === 'kosong') return reply(sock, msg, `❌ Kamu tidak punya ${a.code}.`);
        if (r.err === 'kurang') return reply(sock, msg, `❌ Kamu hanya punya ${fmtQty(a, r.have)} ${a.code}.`);
        if (r.err === 'kecil') return reply(sock, msg, '❌ Jumlah tidak valid.');
        if (r.err === 'besar') return reply(sock, msg, `❌ Order terlalu besar untuk pasar ${a.code} (maksimal ${fmtQty(a, r.max)} unit sekali order). Pecah jadi beberapa order.`);
        if (r.err === 'penuh') return reply(sock, msg, `❌ Hasil penjualan (${formatNumber(r.net)}) membuat saldo (dompet + bank) melebihi batas ${formatNumber(MAX_BALANCE)}. Tarik/pakai uangmu dulu atau jual sebagian.`);
        return reply(sock, msg, `✅ *JUAL ${a.code}*\n${a.emoji} ${fmtQty(a, r.qty)} × ${fmtPrice(r.gross / r.qty)} = ${formatNumber(r.gross)} koin\n🧾 Biaya broker: ${formatNumber(r.fee)} • Diterima: *${formatNumber(r.net)}*\n${r.profit >= 0 ? '🟢 Untung' : '🔴 Rugi'}: *${sign(r.profit)}${formatNumber(Math.abs(Math.round(r.profit)))}* koin (${pct1(r.pct)})\n📊 Harga pasar ${fmtPrice(r.price)} → ${fmtPrice(r.newPrice)} (dampak order ${(r.impact * 100).toFixed(2)}%)${r.partial ? '\n⚠️ Dijual sebagian karena terlalu besar untuk sekali order. Ulangi untuk sisanya.' : ''}\n💳 Saldo: ${formatNumber(economy.getBalance(jid))}`);
    }
    return reply(sock, msg, HELP);
}

async function cmdPortfolio(sock, msg, args, ctx, botConfig, now = Date.now()) {
    const jid = who(msg);
    advance(now);
    const rows = q.holds.all(jid);
    const prices = new Map([...loadStates()]);
    const st = q.stats.get(jid) || { realized: 0, fees: 0, divs: 0, trades: 0 };
    if (!rows.length) return reply(sock, msg, `👛 Portofolio kosong.\nMulai dengan *.trade* untuk melihat harga, lalu *.trade beli KODE JUMLAH*.${st.trades ? `\n📜 Untung terealisasi: ${sign(st.realized)}${formatNumber(Math.abs(Math.round(st.realized)))} koin` : ''}`);
    let total = 0, cost = 0, txt = `👛 *PORTOFOLIO @${jidToNumber(jid)}*\n`;
    for (const h of rows) {
        const a = BY_CODE.get(h.asset); if (!a) continue;
        const price = prices.get(h.asset).price, value = h.qty * price, pl = value - h.cost;
        total += value; cost += h.cost;
        txt += `\n${a.emoji} *${a.code}* × ${fmtQty(a, h.qty)}\n   Rata-rata beli ${fmtPrice(h.cost / h.qty)} • Sekarang ${fmtPrice(price)}\n   Nilai ${formatNumber(Math.round(value))} • ${pl >= 0 ? '🟢' : '🔴'} ${sign(pl)}${formatNumber(Math.abs(Math.round(pl)))} (${pct1(h.cost ? pl / h.cost : 0)})\n`;
    }
    const e = stmts.getEconomy.get(jid) || {};
    txt += `\n━━━━━━━━━━━━━━\n💼 Nilai aset: *${formatNumber(Math.round(total))}* koin\n${total >= cost ? '🟢' : '🔴'} Untung/rugi belum terealisasi: ${sign(total - cost)}${formatNumber(Math.abs(Math.round(total - cost)))}\n📜 Terealisasi: ${sign(st.realized)}${formatNumber(Math.abs(Math.round(st.realized)))} • 💸 Dividen: ${formatNumber(Math.round(st.divs))} • 🧾 Biaya: ${formatNumber(Math.round(st.fees))}\n🏦 Kekayaan total: ${formatNumber(Math.round(total + (e.balance || 0) + (e.bank || 0)))} koin`;
    await reply(sock, msg, txt, [msg.key.participant || msg.key.remoteJid]);
}

// Dipakai .resetuang: hapus aset & statistik trading anggota yang direset
const clearUser = (jid) => { q.delUserHold.run(jid); q.delUserStats.run(jid); };
const _setSeed = (s) => { seed = s; kvSet('trade_seed', s); lastAdvanceTarget = 0; };
const _reset = () => { for (const t of ['trade_state', 'trade_candle', 'trade_news', 'trade_hold', 'trade_stats']) db.exec(`DELETE FROM ${t}`); for (const k of ['trade_ts', 'trade_regime', 'trade_div_day', 'trade_crash_market_start', 'trade_crash_first_due_KRP', 'trade_crash_first_due_MEM', 'trade_crash_last_KRP', 'trade_crash_last_MEM', 'trade_crash_next_due_KRP', 'trade_crash_next_due_MEM', 'trade_KRP_recovery_until', 'trade_MEM_recovery_until', 'trade_KRP_restart_last', 'trade_MEM_restart_last']) stmts.delKv.run(k); lastAdvanceTarget = 0; restartCrashPending = false; };

module.exports = {
    ASSETS, cmdTrade, cmdPortfolio, advance, priceOf, allPrices, buyTx, sellTx, clearUser, fundamental, marketContext, changeOver,
    FEE_RATE, MAX_PORTFOLIO, MIN_ORDER, MAX_LAMBDA, TICK_MS, K_REV, depthOf, _setSeed, _reset,
    _simulateRestart: () => { restartCrashPending = Boolean(Number(kvGet('trade_ts'))); lastAdvanceTarget = 0; },
};
