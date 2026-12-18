// Trading: pasar saham, trading, dan indeks gabungan fiktif yang terhubung dengan inflasi (lib/inflasi.js) dan pasar item (lib/pasar.js).
//
// Kelompok aset:
//  - SAHAM BANK  : BRI, JPM (JPMorgan Chase, bank dunia)        - SAHAM JUDI : CSN
//  - SAHAM GUILD : MNC (mancing), PTN (petani), DGN (dungeon), ADRO (tambang) — ikut harga item sejenis di pasar
//  - TRADING (Timothy Ronald) : BTC, FRX, ETH, MC — naik/turun normal maksimal 1% per menit, tapi bisa kena MARGIN CALL / down acak hingga 50%
//  - INDEKS : NVDA = gabungan semua trading, IHSG = gabungan semua bank + guild + judi. Harganya dihitung dari komponen, jadi trading jatuh → NVDA ikut jatuh.
//
// Cara kerja harga (disimulasikan tiap menit, dihitung "menyusul" saat ada yang membuka pasar, jadi tidak butuh timer):
//  - Tiap aset punya HARGA WAJAR (fundamental) = harga dasar × inflasi^β × indeks sektor^γ × faktor uang beredar × efek berita.
//  - Harga asli bergerak acak (volatilitas per aset + faktor pasar bersama + tren bull/bear) dan pelan-pelan tertarik ke harga wajar.
//  - Berita acak menggeser harga (langsung) dan harga wajar (sebagian, memudar dalam beberapa hari). Margin call grup trading punya berita sendiri.
//  - Order pemain menggeser harga: harga = harga awal × e^(±jumlah unit / kedalaman pasar). Dampaknya bergantung pada jumlah unit saja
//    (tidak bisa dicurangi dengan jual-lalu-beli-lagi), dan aset ilikuid seperti Meme Coin gampang dipompa.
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
const MAX_TICK_MOVE = 0.03;           // pembatas gerak (circuit breaker) per menit, di luar berita
const FEE_RATE = 0.0025;
const MIN_FEE = 10;
const MIN_ORDER = 1000;               // nilai order minimal
const MAX_PORTFOLIO = 1_000_000_000_000; // nilai maksimal seluruh aset trading satu pemain (saat membeli): 1 triliun
const MAX_LAMBDA = 0.3;               // satu order maksimal menggeser harga ±30% (lebih besar dari itu: pecah jadi beberapa order)
const TRADING_TICK_MOVE = 0.0049;    // grup trading: gerak normal maksimal 0,49% per menit + dampak berita maksimal 0,5% = di bawah 1% per menit

// group: bank | judi | guild | trading | index.
// type: saham | trading | indeks. beta = kepekaan ke inflasi, sector/gamma = ikut harga item sektor, money = ikut uang beredar,
// vol = volatilitas harian, rho = korelasi ke pasar, evt = rata-rata berita per hari, mag = rentang besar berita, liq = likuiditas (koin),
// div = dividen harian (rasio harga), drift = tren harian bawaan, frac = boleh pecahan.
// trading:true → grup TRADING (Timothy Ronald): naik/turun normal maksimal 1% per menit, tapi bisa kena MARGIN CALL / down acak hingga 50%.
//   crashScale = seberapa dalam jatuhnya (dikali ukuran margin call), crashWeight = seberapa sering jadi korban.
// index:[...] → indeks gabungan: harga = harga dasar indeks × rata-rata (harga komponen ÷ harga dasar komponen). Tidak punya dinamika sendiri.
const NVDA_BASE = 15_000;
const IHSG_BASE = NVDA_BASE - 5_000; // IHSG dibuat 5 ribu lebih murah dari NVDA
const BANK_CODES = ['BRI', 'JPM'], GUILD_CODES = ['MNC', 'PTN', 'DGN', 'ADRO'], TRADING_CODES = ['BTC', 'FRX', 'ETH', 'MC'];
const ASSETS = Object.freeze([
    // ===== SAHAM BANK =====
    { code: 'BRI', name: 'Bank Rakyat Indonesia', emoji: '🏦', group: 'bank', type: 'saham', base: 4300, beta: 0.9, vol: 0.018, rho: 0.6, evt: 0.3, mag: [0.001, 0.004], liq: 90_000_000, div: 0.0009 },
    { code: 'JPM', name: 'JPMorgan Chase (Bank World)', emoji: '🌐', group: 'bank', type: 'saham', base: 12_000, beta: 0.8, vol: 0.016, rho: 0.6, evt: 0.3, mag: [0.001, 0.004], liq: 120_000_000, div: 0.0008 },
    // ===== SAHAM JUDI =====
    { code: 'CSN', name: 'Casino CSN', emoji: '🎰', group: 'judi', type: 'saham', base: 1400, beta: 0.85, vol: 0.025, rho: 0.5, evt: 0.3, mag: [0.001, 0.005], liq: 45_000_000, div: 0.0006 },
    // ===== SAHAM GUILD (ikut harga item sejenis di pasar) =====
    { code: 'MNC', name: 'Mancing Guild', emoji: '🎣', group: 'guild', type: 'saham', base: 1500, beta: 0.8, sector: 'mancing', gamma: 0.8, vol: 0.02, rho: 0.5, evt: 0.35, mag: [0.001, 0.006], liq: 30_000_000, div: 0.0008 },
    { code: 'PTN', name: 'Petani Guild', emoji: '🌾', group: 'guild', type: 'saham', base: 850, beta: 0.8, sector: 'nanem', gamma: 0.8, vol: 0.02, rho: 0.5, evt: 0.35, mag: [0.001, 0.003], liq: 30_000_000, div: 0.0008 },
    { code: 'DGN', name: 'Dungeon Guild', emoji: '🗡️', group: 'guild', type: 'saham', base: 5500, beta: 0.7, sector: 'dungeon', gamma: 0.8, vol: 0.035, rho: 0.6, evt: 0.45, mag: [0.001, 0.008], liq: 20_000_000, div: 0 },
    { code: 'ADRO', name: 'Tambang Guild (ADRO)', emoji: '⛏️', group: 'guild', type: 'saham', base: 2600, beta: 0.85, sector: 'tambang', gamma: 0.8, vol: 0.028, rho: 0.58, evt: 0.4, mag: [0.001, 0.006], liq: 65_000_000, div: 0.001 },
    // ===== TRADING (Timothy Ronald) =====
    { code: 'BTC', name: 'Bitcoin', emoji: '₿', group: 'trading', type: 'trading', trading: true, base: 2_500_000, beta: 0, money: 1.5, vol: 0.05, rho: 0.7, evt: 0.8, mag: [0.001, 0.005], liq: 100_000_000, div: 0, frac: true, crashScale: 1, crashWeight: 2 },
    { code: 'FRX', name: 'Forex', emoji: '💱', group: 'trading', type: 'trading', trading: true, base: 16_500, beta: 0.5, vol: 0.015, rho: 0.3, evt: 0.5, mag: [0.001, 0.003], liq: 100_000_000, div: 0, frac: true, crashScale: 0.6, crashWeight: 1 },
    { code: 'ETH', name: 'Ethereum', emoji: '◆', group: 'trading', type: 'trading', trading: true, base: 180_000, beta: 0, money: 1.3, vol: 0.06, rho: 0.7, evt: 0.8, mag: [0.001, 0.005], liq: 80_000_000, div: 0, frac: true, crashScale: 1.1, crashWeight: 2 },
    { code: 'MC', name: 'Meme Coin', emoji: '🐸', group: 'trading', type: 'trading', trading: true, base: 120, beta: 0, vol: 0.15, rho: 0.5, evt: 1.2, mag: [0.001, 0.005], liq: 5_000_000, div: 0, drift: -0.02, frac: true, crashScale: 1.2, crashWeight: 3 },
    // ===== INDEKS GABUNGAN (dihitung dari komponen) =====
    { code: 'NVDA', name: 'NVIDIA (Indeks Gabungan Trading)', emoji: '🟩', group: 'index', type: 'indeks', base: NVDA_BASE, index: TRADING_CODES, liq: 20_000_000_000 },
    { code: 'IHSG', name: 'IHSG (Indeks Gabungan Bank + Guild + Judi)', emoji: '📊', group: 'index', type: 'indeks', base: IHSG_BASE, index: [...BANK_CODES, 'CSN', ...GUILD_CODES], liq: 20_000_000_000 },
]);
const BY_CODE = new Map(ASSETS.map((a) => [a.code, a]));
const TRADING = ASSETS.filter((a) => a.trading);
const INDEXES = ASSETS.filter((a) => a.index);
const STEPPED = ASSETS.filter((a) => !a.index); // aset yang bergerak sendiri (indeks mengikuti komponennya)
const GROUPS = [['bank', '🏦 Saham Bank'], ['judi', '🎰 Saham Judi'], ['guild', '🏰 Saham Guild'], ['trading', '📈 Trading (Timothy Ronald)'], ['index', '🧮 Indeks Gabungan']];
const GROUP_LABEL = Object.fromEntries(GROUPS);

const NEWS = {
    BRI: {
        pos: ['BRI mencatat pertumbuhan kredit UMKM di atas target dan laba kuartalan naik.', 'Bank sentral memangkas suku bunga acuan, prospek penyaluran kredit perbankan membaik.', 'Layanan keuangan digital BRI menarik nasabah baru melebihi proyeksi.', 'Rasio kredit bermasalah BRI turun ke level terendah dalam beberapa kuartal.'],
        neg: ['Rasio kredit bermasalah BRI naik setelah sejumlah debitur UMKM terlambat membayar cicilan.', 'Otoritas memeriksa dugaan kebocoran data nasabah pada layanan digital BRI.', 'Margin bunga bersih BRI tertekan akibat kenaikan biaya dana.', 'Sejumlah analis memangkas target harga BRI di tengah perlambatan penyaluran kredit.'],
    },
    JPM: {
        pos: ['JPMorgan Chase melaporkan laba di atas ekspektasi analis berkat pendapatan perdagangan dan perbankan investasi.', 'The Fed memberi sinyal suku bunga bertahan tinggi lebih lama, margin bunga bank besar AS terjaga.', 'JPMorgan menaikkan dividen dan mengumumkan program pembelian kembali saham.', 'Pendapatan manajemen kekayaan JPMorgan mencetak rekor kuartalan.'],
        neg: ['JPMorgan menambah pencadangan kredit karena risiko gagal bayar properti komersial meningkat.', 'Regulator AS mengusulkan aturan modal lebih ketat bagi bank global besar.', 'JPMorgan dikenai denda atas pelanggaran kepatuhan anti pencucian uang.', 'Pendapatan perbankan investasi JPMorgan melemah di tengah sepinya transaksi merger.'],
    },
    CSN: {
        pos: ['Casino CSN mencatat lonjakan pemain aktif setelah turnamen poker akhir pekan.', 'Pendapatan meja permainan CSN naik berkat musim liburan.', 'Program loyalitas VIP CSN menarik pemain bernilai tinggi.', 'Peluncuran mesin slot edisi baru mendongkrak perputaran uang di CSN.'],
        neg: ['Pemain besar memenangkan jackpot beruntun, margin kemenangan rumah CSN menipis.', 'Regulator mengumumkan inspeksi mendadak atas izin operasional CSN.', 'Pembatasan jam operasional meja permainan menekan pendapatan CSN.', 'Jumlah pemain aktif CSN turun setelah kampanye perjudian bertanggung jawab diperluas.'],
    },
    MNC: {
        pos: ['Hasil tangkapan anggota Mancing Guild melonjak setelah musim ikan besar dimulai.', 'Permintaan ikan segar di pasar meningkat, harga jual rata-rata ikut naik.', 'Armada baru dan alat tangkap efisien meningkatkan produktivitas Mancing Guild.', 'Sertifikasi mutu membuka akses hasil tangkapan ke pasar premium.'],
        neg: ['Cuaca buruk menghambat pelayaran, hasil tangkapan Mancing Guild turun.', 'Pasokan ikan membanjir dari para anggota sehingga harga jual melemah.', 'Biaya umpan dan bahan bakar kapal naik, margin Mancing Guild tertekan.', 'Aturan tangkap diperketat setelah laporan penangkapan berlebih di perairan guild.'],
    },
    PTN: {
        pos: ['Panen raya Petani Guild mencatat hasil di atas perkiraan, pasokan pangan diproyeksi melimpah.', 'Kontrak pengadaan pupuk dan benih baru mendorong prospek pendapatan Petani Guild.', 'Teknologi irigasi baru meningkatkan produktivitas lahan anggota guild.', 'Ekspor hasil tani mendapat akses pasar baru.'],
        neg: ['Gagal panen di sebagian lahan anggota guild menekan pasokan dan pendapatan Petani Guild.', 'Harga pupuk dan benih naik, margin Petani Guild tertekan.', 'Serangan hama di lahan anggota guild menurunkan hasil panen.', 'Panen melimpah membuat harga jual hasil tani turun.'],
    },
    DGN: {
        pos: ['Penemuan area eksplorasi baru meningkatkan pasokan artefak langka bagi Dungeon Guild.', 'Tim ekspedisi berhasil membuka jalur dungeon yang sebelumnya tertutup.', 'Permintaan perlengkapan langka melonjak setelah turnamen besar diumumkan.'],
        neg: ['Insiden ekspedisi membuat akses dungeon utama ditutup untuk evaluasi.', 'Dugaan manipulasi hasil ekspedisi memicu investigasi pengelola dungeon.', 'Pasokan artefak membanjir setelah eksplorasi besar-besaran, harga pasar melemah.'],
    },
    ADRO: {
        pos: ['Harga batu bara dunia menguat, margin penjualan ADRO ikut naik.', 'ADRO mendapat kontrak pasokan jangka panjang dari pembeli industri.', 'Produksi tambang ADRO melampaui target kuartal ini.', 'Survei menemukan cadangan mineral baru di area konsesi ADRO.'],
        neg: ['Harga batu bara melemah karena permintaan industri turun, saham ADRO tertekan.', 'Operasional salah satu area tambang ADRO terhenti akibat banjir.', 'Pemerintah mengumumkan kenaikan royalti sektor pertambangan.', 'Aksi mogok pekerja menghambat pengiriman hasil tambang ADRO.'],
    },
    BTC: {
        pos: ['Arus dana masuk ETF Bitcoin tercatat positif selama beberapa sesi berturut-turut.', 'Perusahaan pembayaran besar mengumumkan dukungan transaksi Bitcoin.', 'Jumlah dompet aktif Bitcoin mencetak level tertinggi bulan ini.', 'Ekspektasi pelonggaran suku bunga menguat, aset berisiko termasuk Bitcoin ikut naik.'],
        neg: ['Aksi ambil untung jangka pendek menekan harga Bitcoin.', 'Arus keluar dana ETF Bitcoin tercatat dalam dua sesi terakhir.', 'Penguatan dolar AS membuat aset kripto tertahan.', 'Volume perdagangan Bitcoin menyusut, pelaku pasar menunggu kepastian kebijakan.'],
    },
    ETH: {
        pos: ['Aktivitas jaringan Ethereum meningkat, biaya transaksi dan jumlah pengguna naik.', 'Dana staking Ethereum bertambah, pasokan beredar di bursa menyusut.', 'Pembaruan jaringan Ethereum berjalan mulus dan menarik pengembang baru.', 'Arus masuk ke produk investasi Ethereum meningkat tipis.'],
        neg: ['Pengguna menarik dana dari sejumlah aplikasi keuangan terdesentralisasi, harga Ethereum tertekan.', 'Aksi jual oleh dompet besar menekan harga Ethereum.', 'Biaya jaringan melonjak sesaat dan memicu keluhan pengguna.', 'Rasio ETH terhadap Bitcoin melemah karena pelaku pasar berpindah aset.'],
    },
    FRX: {
        pos: ['Rupiah menguat setelah data neraca perdagangan melampaui perkiraan.', 'Bank sentral mempertahankan suku bunga tinggi, selisih imbal hasil menarik arus modal masuk.', 'Cadangan devisa naik dan menenangkan pasar valuta asing.', 'Dolar AS melemah terhadap sejumlah mata uang utama setelah data inflasi AS lebih rendah.'],
        neg: ['Dolar AS menguat setelah data tenaga kerja AS lebih kuat dari perkiraan.', 'Ketegangan geopolitik mendorong investor memburu mata uang aman.', 'Arus modal asing keluar dari pasar negara berkembang menekan nilai tukar.', 'Defisit transaksi berjalan melebar dan menekan prospek mata uang.'],
    },
    MC: {
        pos: ['Meme Coin viral di media sosial setelah komunitas gencar berkampanye.', 'Tokoh publik menyinggung Meme Coin, volume perdagangan melonjak.', 'Bursa kripto mengumumkan pencatatan pasangan perdagangan Meme Coin.', 'Komunitas Meme Coin mengumumkan program bakar token untuk mengurangi pasokan.'],
        neg: ['Hype Meme Coin mereda dan volume perdagangan turun.', 'Dompet besar memindahkan Meme Coin ke bursa, memicu kekhawatiran aksi jual.', 'Komunitas Meme Coin terpecah soal arah proyek, harga tertahan.', 'Pelaku ritel mengambil untung setelah kenaikan beberapa hari terakhir.'],
    },
};
NEWS.saham = {
    pos: ['{n} membukukan pertumbuhan laba dan prospek usaha menguat.', 'Permintaan produk {n} meningkat setelah kontrak bisnis baru diumumkan.', 'Investor institusi menambah kepemilikan {n} karena prospek jangka panjang membaik.'],
    neg: ['{n} menghadapi tekanan biaya operasional dan proyeksi laba diturunkan.', 'Persaingan usaha meningkat, investor menilai ulang prospek {n}.', 'Laporan keuangan {n} memicu kekhawatiran pasar setelah target kinerja tidak tercapai.'],
};
NEWS.trading = NEWS.saham;
// Berita ekstrem untuk saham (sangat langka). Aset TRADING tidak punya berita ekstrem biasa: kejatuhan besarnya datang dari margin call (lihat MARGIN_STORIES).
const HOT_NEWS = {
    BRI: {
        pos: ['BRI mengumumkan laba tahunan berlipat dan investor institusi masuk besar-besaran.', 'Akuisisi strategis bernilai jumbo disetujui; saham BRI menjadi sorotan pasar.'],
        neg: ['Skandal kredit fiktif besar terungkap; sejumlah petinggi bank ditetapkan sebagai tersangka.', 'Nasabah korporasi menarik dana besar-besaran dan memicu krisis likuiditas.'],
    },
    JPM: {
        pos: ['JPMorgan Chase mengumumkan laba rekor dan pembelian kembali saham bernilai jumbo.'],
        neg: ['Regulator AS menjatuhkan denda raksasa kepada JPMorgan Chase atas pelanggaran kepatuhan.', 'Gejolak pasar kredit global memaksa JPMorgan mencatat kerugian besar.'],
    },
    CSN: {
        pos: ['Casino CSN meraih izin ekspansi ke pasar baru dan pendapatan diproyeksi melonjak.'],
        neg: ['Penggerebekan dan pencabutan izin sementara memukul operasional Casino CSN.'],
    },
    PTN: {
        pos: ['Petani Guild mendapat kontrak pangan nasional bernilai fantastis dan menjadi sorotan publik.', 'Teknologi pertanian baru meningkatkan hasil panen secara drastis; investor berebut masuk.'],
        neg: ['Wabah hama besar menyerang lahan anggota guild dan memaksa panen dini dengan hasil jauh di bawah target.'],
    },
    MNC: {
        pos: ['Kontrak ekspor ikan bernilai jumbo diumumkan; saham Mancing Guild ramai diburu.'],
        neg: ['Wabah penyakit ikan meluas dan memaksa penutupan fasilitas produksi utama.', 'Pencemaran besar di area tangkap memicu pencabutan izin dan gugatan bernilai besar.'],
    },
    DGN: {
        pos: ['Ekspedisi menemukan dungeon kelas mitos dengan artefak bernilai luar biasa; saham Dungeon Guild diburu.'],
        neg: ['Bencana ekspedisi menghancurkan fasilitas dungeon utama dan menghentikan operasi.', 'Korupsi besar dalam pengelolaan dungeon terungkap; izin eksplorasi dibekukan.'],
    },
    ADRO: {
        pos: ['Penemuan deposit mineral raksasa diumumkan; ADRO menjadi incaran investor global.', 'Kontrak ekspor mineral bernilai fantastis mengangkat prospek ADRO.'],
        neg: ['Skandal izin tambang berskala besar terbongkar; konsesi utama dibekukan.', 'Temuan kerusakan lingkungan masif memicu penghentian operasi dan ancaman denda besar.'],
    },
};

// ----- Margin call / down mendadak untuk aset TRADING. {p} = persentase turun, {a} = nama aset -----
const MARGIN_STORIES = {
    BTC: [
        'MARGIN CALL: Likuidasi posisi leverage di bursa utama memicu rantai jual paksa; Bitcoin anjlok {p}% hanya dalam hitungan menit.',
        'BREAKING: Dompet besar (whale) memindahkan ribuan BTC ke bursa lalu menjual serentak; stop-loss berjatuhan dan Bitcoin turun {p}%.',
        'Kepanikan pasar kripto: data likuidasi mencatat posisi long bernilai besar terhapus, Bitcoin merosot {p}%.',
    ],
    ETH: [
        'MARGIN CALL: Posisi leverage Ethereum dilikuidasi paksa setelah harga menembus level support; ETH jatuh {p}%.',
        'BREAKING: Protokol pinjaman memicu likuidasi berantai karena jaminan ETH turun nilainya; harga ETH merosot {p}%.',
        'Gelombang jual dari dompet besar dan likuidasi leverage menyeret Ethereum turun {p}% dalam sekejap.',
    ],
    FRX: [
        'MARGIN CALL: Bank sentral mengejutkan pasar dengan kebijakan tak terduga; broker memicu penutupan posisi leverage dan Forex jatuh {p}%.',
        'BREAKING: Penutupan massal posisi carry trade membuat Forex merosot {p}% dan likuiditas pasar valas menipis.',
        'Lonjakan volatilitas valas memicu margin call massal pada trader forex; indeks Forex terjun {p}%.',
    ],
    MC: [
        'MARGIN CALL: Trader leverage di Meme Coin dilikuidasi beruntun; harga MC terjun {p}% dalam hitungan menit.',
        'BREAKING: Pengembang utama diduga menjual simpanan token (rug pull); Meme Coin anjlok {p}% dan komunitas panik.',
        'Pompa harga Meme Coin berbalik arah: dompet besar melepas token secara masif dan MC ambles {p}%.',
    ],
};
const REBOUND_STORIES = [
    'Rebound: {a} memantul {p}% dari titik terendah setelah pemburu harga murah masuk dan tekanan jual mereda.',
    'Pasar kembali tenang, {a} pulih {p}% dari dasar setelah gelombang margin call berlalu.',
    'Aksi beli di harga rendah menahan penurunan; {a} naik {p}% dari level terendah.',
];
// Dulu ada aturan "saham tertentu hampir tidak pernah turun" (KRP, MEM, TNI). Aturan itu memotong semua gerak turun jadi nol sehingga harga hanya bisa naik
// dan menggelembung berlipat-lipat (PTN 850 → 238 juta dalam 20 hari di simulasi), lalu menyeret harga shop. Sekarang dikosongkan: semua saham bisa naik dan turun.
const RARE_DROP_ASSETS = new Set();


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
    pruneNews: db.prepare("DELETE FROM trade_news WHERE id <= (SELECT MAX(id) FROM trade_news) - 300 AND ABS(pct) < 0.03 AND text NOT LIKE '%margin call%'"), // berita besar & margin call (termasuk dampaknya ke indeks) disimpan 7 hari
    pruneOldNews: db.prepare('DELETE FROM trade_news WHERE ts < ?'),
    bigNews: db.prepare("SELECT ts, asset, pct, text FROM trade_news WHERE ts >= ? AND (pct <= -0.03 OR text LIKE '%margin call%') ORDER BY id DESC LIMIT ?"),
    bigNewsOf: db.prepare("SELECT ts, pct, text FROM trade_news WHERE asset=? AND ts >= ? AND (pct <= -0.03 OR text LIKE '%margin call%') ORDER BY id DESC LIMIT ?"),
    clearProtectedBadNews: db.prepare("DELETE FROM trade_news WHERE asset='PTN' AND pct < 0"),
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

// ---------- indeks gabungan ----------
// Harga indeks = harga dasar indeks × rata-rata (harga komponen ÷ harga dasar komponen). Komponen jatuh → indeks ikut jatuh.
function indexValue(ia, states) {
    let sum = 0;
    for (const c of ia.index) sum += states.get(c).price / BY_CODE.get(c).base;
    return ia.base * (sum / ia.index.length);
}
function updateIndexes(t, states, candles) {
    for (const ia of INDEXES) {
        const s = states.get(ia.code);
        s.price = Math.min(ceilingPrice(ia), Math.max(floorPrice(ia), indexValue(ia, states)));
        s.shock = 1;
        touchCandle(candles, ia.code, t, s.price);
    }
}
const pctText = (v) => (Math.abs(v) * 100).toFixed(1).replace('.', ',');
const pickFrom = (list, key) => list[Math.floor(unit(key) * list.length)];

// Berita ringkasan indeks tiap jam: seberapa gerak dan komponen mana yang memimpin
function indexHeadlines(t, states, ref) {
    for (const ia of INDEXES) {
        const price = states.get(ia.code).price;
        const comps = Object.fromEntries(ia.index.map((c) => [c, states.get(c).price]));
        const old = ref.get(ia.code);
        ref.set(ia.code, { price, comps });
        if (!old || !(old.price > 0)) continue;
        const pct = price / old.price - 1;
        if (Math.abs(pct) < 0.003) continue;
        let lead = null, best = 0;
        for (const c of ia.index) {
            if (!(old.comps?.[c] > 0)) continue;
            const ch = comps[c] / old.comps[c] - 1, signed = pct > 0 ? ch : -ch;
            if (signed > best) { best = signed; lead = c; }
        }
        const who = lead ? ` ${pct > 0 ? 'ditopang kenaikan' : 'terbebani penurunan'} ${lead} (${BY_CODE.get(lead).name})` : '';
        q.addNews.run(t, ia.code, pct, `Indeks ${ia.code} ${pct > 0 ? 'menguat' : 'melemah'} ${pctText(pct)}% dalam sejam terakhir,${who || (pct > 0 ? ' didorong penguatan merata di komponennya' : ' tertekan pelemahan merata di komponennya')}.`);
    }
}
const loadIdxRef = () => {
    const m = new Map();
    for (const ia of INDEXES) { try { const v = JSON.parse(kvGet(`trade_idxref_${ia.code}`)); if (v?.price > 0) m.set(ia.code, v); } catch {} }
    return m;
};
const saveIdxRef = (m) => { for (const [code, v] of m) kvSet(`trade_idxref_${code}`, JSON.stringify(v)); };

// ---------- margin call / down acak untuk grup TRADING ----------
// Tiap menit ada peluang kecil (waktunya acak dari kunci rahasia server, tidak bisa ditebak) terjadi margin call:
//  - 55% satu aset jadi korban, 35% efek domino 2-3 aset, 10% semua aset trading jatuh bersamaan.
//  - Jatuh 10%-50% (dikali crashScale tiap aset, maksimal 50%). Indeks NVDA (gabungan trading) otomatis ikut turun.
//  - Sesudahnya harga pulih bertahap (maksimal 1% per menit) sebagian atau seluruhnya ke harga sebelum jatuh.
const MARGIN_CHANCE = 1 / 600;              // rata-rata satu kejadian per ±10 jam
const MARGIN_COOLDOWN_MS = 6 * HOUR_MS;     // satu aset tidak kena margin call lagi dalam 6 jam
const MARGIN_MIN = 0.10, MARGIN_MAX = 0.50;
const RECOVERY_MS = 12 * HOUR_MS;           // lama jendela pemulihan
const RECOVERY_RATE = 0.01;                 // tiap menit menutup ±1% dari selisih log ke target
const RECOVERY_MIN_MOVE = 0.0002;

function loadRecovery() {
    const m = new Map();
    for (const a of TRADING) m.set(a.code, {
        to: Number(kvGet(`trade_rec_to_${a.code}`)) || 0,
        from: Number(kvGet(`trade_rec_from_${a.code}`)) || 0,
        until: Number(kvGet(`trade_rec_until_${a.code}`)) || 0,
        last: Number(kvGet(`trade_crash_last_${a.code}`)) || 0,
        active: kvGet(`trade_rec_active_${a.code}`) === '1',
    });
    return m;
}
function saveRecovery(m) {
    for (const [code, r] of m) {
        kvSet(`trade_rec_to_${code}`, r.to); kvSet(`trade_rec_from_${code}`, r.from); kvSet(`trade_rec_until_${code}`, r.until);
        kvSet(`trade_crash_last_${code}`, r.last); kvSet(`trade_rec_active_${code}`, r.active ? 1 : 0);
    }
}
function pickWeighted(list, key) {
    const total = list.reduce((s, a) => s + (a.crashWeight || 1), 0);
    let r = unit(key) * total;
    for (const a of list) { r -= a.crashWeight || 1; if (r <= 0) return a; }
    return list[list.length - 1];
}
function marginCall(t, idx, states, candles, rec) {
    if (unit(`margin:when:${idx}`) >= MARGIN_CHANCE) return;
    const ready = TRADING.filter((a) => t - (rec.get(a.code)?.last || 0) >= MARGIN_COOLDOWN_MS);
    if (!ready.length) return;
    const kind = unit(`margin:kind:${idx}`);
    let victims;
    if (kind < 0.55 || ready.length === 1) victims = [pickWeighted(ready, `margin:pick:${idx}`)];
    else if (kind < 0.9) {
        const pool = ready.slice(), want = Math.min(pool.length, unit(`margin:count:${idx}`) < 0.5 ? 2 : 3);
        victims = [];
        for (let i = 0; i < want; i++) { const v = pickWeighted(pool, `margin:pick:${idx}:${i}`); victims.push(v); pool.splice(pool.indexOf(v), 1); }
    } else victims = ready;
    const sev = MARGIN_MIN + (MARGIN_MAX - MARGIN_MIN) * Math.pow(unit(`margin:sev:${idx}`), 1.4);
    const before = new Map(INDEXES.map((ia) => [ia.code, indexValue(ia, states)]));
    const hit = [];
    for (const a of victims) {
        const s = states.get(a.code), from = s.price;
        const drop = clamp(sev * (a.crashScale || 1) * (0.8 + 0.4 * unit(`margin:jit:${a.code}:${idx}`)), 0.03, MARGIN_MAX);
        s.price = Math.max(floorPrice(a), from * (1 - drop));
        const lost = from - s.price, back = 0.5 + 0.5 * unit(`margin:back:${a.code}:${idx}`); // pulih 50%-100% dari yang hilang
        Object.assign(rec.get(a.code), { to: s.price + lost * back, from: s.price, until: t + RECOVERY_MS, last: t, active: true });
        touchCandle(candles, a.code, t, s.price);
        hit.push({ a, drop });
        const story = pickFrom(MARGIN_STORIES[a.code], `margin:story:${a.code}:${idx}`).replace('{p}', pctText(drop)).replace('{a}', a.name);
        q.addNews.run(t, a.code, -drop, victims.length > 1 ? `EFEK DOMINO — ${story}` : story);
    }
    for (const ia of INDEXES) {
        const mine = hit.filter((h) => ia.index.includes(h.a.code));
        if (!mine.length) continue;
        const pct = indexValue(ia, states) / before.get(ia.code) - 1;
        const names = mine.map((h) => `${h.a.code} (−${pctText(h.drop)}%)`).join(', ');
        q.addNews.run(t, ia.code, pct, `Indeks ${ia.code} terseret turun ${pctText(pct)}% setelah ${names} jatuh akibat margin call; pelaku pasar menunggu tanda stabilisasi.`);
    }
}

// ---------- berita acak tiap menit ----------
const HEADLINE_ASSETS = STEPPED;
function pushMinuteHeadline(t, idx, states, candles) {
    // Tepat satu peristiwa pasar dipilih tiap menit. Berita dan dampak harga berasal dari peristiwa yang sama, seperti reaksi pasar terhadap katalis.
    const totalWeight = HEADLINE_ASSETS.reduce((sum, a) => sum + Math.max(0.01, a.evt), 0);
    let pick = unit(`headline-asset:${idx}`) * totalWeight;
    let a = HEADLINE_ASSETS[HEADLINE_ASSETS.length - 1];
    for (const candidate of HEADLINE_ASSETS) {
        pick -= Math.max(0.01, candidate.evt);
        if (pick <= 0) { a = candidate; break; }
    }
    const pool = NEWS[a.code] || NEWS[a.type] || NEWS.saham;
    const hotPool = HOT_NEWS[a.code];
    const hot = Boolean(hotPool) && !a.trading && unit(`headline-hot:${idx}`) < 0.0001; // berita ekstrem sangat langka agar pasar tidak runaway
    const canFall = Array.isArray(pool.neg) && (!RARE_DROP_ASSETS.has(a.code) || unit(`rare-news-drop:${a.code}:${idx}`) < 0.03);
    const positive = !canFall || unit(`headline-tone:${idx}`) >= 0.5;
    const hotStories = hotPool?.[positive ? 'pos' : 'neg'];
    const mag = RARE_DROP_ASSETS.has(a.code) && !positive
        ? 0.0001 + unit(`rare-news-magnitude:${a.code}:${idx}`) * 0.0099 // penurunan langka dibatasi maksimal 1%
        : hot && hotStories?.length
            ? 0.01 + unit(`headline-hot-magnitude:${idx}`) * 0.04 // saham 1%-5%
            : a.mag[0] + unit(`headline-magnitude:${idx}`) * (a.mag[1] - a.mag[0]);
    const pct = positive ? mag : -mag;
    const state = states.get(a.code);
    state.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), state.price * (1 + pct)));
    state.shock = Math.max(0.1, state.shock * (1 + 0.6 * pct));
    touchCandle(candles, a.code, t, state.price);
    const story = hot && hotStories?.length
        ? hotStories[Math.floor(unit(`headline-hot-story:${idx}`) * hotStories.length)]
        : newsText(a, pct, t);
    q.addNews.run(t, a.code, pct, story);
}

function newsText(a, pct, t) {
    const pool = NEWS[a.code] || NEWS[a.type] || NEWS.saham;
    const set = pool[pct > 0 ? 'pos' : 'neg'] || pool.pos;
    return set[Math.floor(unit(`nt:${a.code}:${t / TICK_MS}`) * set.length)].replace('{n}', a.name);
}

let lastAdvanceTarget = 0;
function advance(now = Date.now()) {
    const target = Math.floor(now / TICK_MS) * TICK_MS;
    if (target === lastAdvanceTarget && q.states.get()) return;
    const states = loadStates();
    let ts = Number(kvGet('trade_ts')) || 0;
    if (ts && target <= ts && ASSETS.every((a) => states.has(a.code))) { lastAdvanceTarget = target; return; } // belum ada tick baru
    const ctx = marketContext(now);
    const candles = new Map();

    db.transaction(() => {
        // aset baru / pertama kali dipakai: mulai dari harga wajar (indeks dari komponennya)
        for (const a of STEPPED) if (!states.has(a.code)) { const p = fundamental(a, ctx); states.set(a.code, { price: p, shock: 1 }); touchCandle(candles, a.code, target, p); q.setState.run(a.code, p, 1); }
        for (const ia of INDEXES) if (!states.has(ia.code)) { const p = indexValue(ia, states); states.set(ia.code, { price: p, shock: 1 }); touchCandle(candles, ia.code, target, p); q.setState.run(ia.code, p, 1); }
        if (!ts) ts = target;
        let n = Math.floor((target - ts) / TICK_MS);
        const rec = loadRecovery(), idxRef = loadIdxRef();
        if (n > MAX_STEPS) {
            // bot lama mati: periode yang dilompati cukup dihitung "tertarik ke harga wajar" + berita memudar, sisanya (7 hari terakhir) disimulasikan
            const skipped = n - MAX_STEPS, pull = 1 - Math.pow(1 - K_REV, skipped), fade = Math.pow(SHOCK_DECAY, skipped);
            for (const a of STEPPED) { const s = states.get(a.code); s.shock = 1 + (s.shock - 1) * fade; s.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), RARE_DROP_ASSETS.has(a.code) ? Math.max(s.price * 0.99, s.price * Math.exp(Math.log(fundamental(a, ctx, s.shock) / s.price) * pull)) : s.price * Math.exp(Math.log(fundamental(a, ctx, s.shock) / s.price) * pull))); }
            for (const r of rec.values()) r.active = false; // pemulihan margin call lama dianggap sudah selesai
            ts = target - MAX_STEPS * TICK_MS; n = MAX_STEPS;
        }
        const volMult = clamp(1 + 0.8 * Math.abs(ctx.P - 1), 1, 1.6); // inflasi/deflasi besar → pasar lebih bergejolak
        let regime = regimeNow();
        for (let k = 1; k <= n; k++) {
            const t = ts + k * TICK_MS, idx = t / TICK_MS;
            if (idx % 12 === 0) regime = clamp(regime * 0.97 + 0.25 * gauss(`reg:${idx}`), -1, 1); // tren bull/bear berganti pelan
            const Z = gauss(`mkt:${idx}`);
            for (const a of STEPPED) {
                const s = states.get(a.code);
                const sigma = (a.vol / Math.sqrt(TICKS_PER_DAY)) * volMult;
                const rho = clamp(a.rho, -0.9, 0.9);
                const e = gauss(`${a.code}:${idx}`);
                let ret = null;
                const r = a.trading ? rec.get(a.code) : null;
                if (r?.active) {
                    if (t < r.until && s.price < r.to) {
                        // pemulihan setelah margin call: selalu naik pelan menuju target, maksimal 1% per menit (bersama berita)
                        ret = clamp(Math.log(r.to / s.price) * RECOVERY_RATE + sigma * 0.3 * Math.abs(e), RECOVERY_MIN_MOVE, TRADING_TICK_MOVE);
                    } else {
                        r.active = false;
                        const rebound = s.price / r.from - 1;
                        if (rebound >= 0.01) q.addNews.run(t, a.code, rebound, pickFrom(REBOUND_STORIES, `rebound:${a.code}:${idx}`).replace('{a}', a.name).replace('{p}', pctText(rebound)));
                    }
                }
                if (ret === null) {
                    const F = fundamental(a, ctx, s.shock);
                    ret = K_REV * Math.log(F / s.price) + (a.drift || 0) / TICKS_PER_DAY + (regime * 0.004 * Math.sign(a.rho || 1)) / TICKS_PER_DAY
                        + sigma * (rho * Z + Math.sqrt(1 - rho * rho) * e);
                    const hi = a.trading ? TRADING_TICK_MOVE : MAX_TICK_MOVE; // grup trading: gerak normal maksimal 0,5% + berita 0,5% = 1% per menit
                    const rareDrop = RARE_DROP_ASSETS.has(a.code) && unit(`rare-drop:${a.code}:${idx}`) < 0.02;
                    ret = clamp(ret, RARE_DROP_ASSETS.has(a.code) ? (rareDrop ? -0.01 : 0) : -hi, hi);
                }
                s.price *= Math.exp(ret);
                s.shock = 1 + (s.shock - 1) * SHOCK_DECAY;
                s.price = Math.min(ceilingPrice(a), Math.max(floorPrice(a), s.price));
                touchCandle(candles, a.code, t, s.price);
            }
            marginCall(t, idx, states, candles, rec);
            // Feed berita selalu mendapat minimal satu kabar baru pada setiap tick 1 menit.
            pushMinuteHeadline(t, idx, states, candles);
            updateIndexes(t, states, candles);
            if (idx % 60 === 0) indexHeadlines(t, states, idxRef);
        }
        kvSet('trade_regime', regime);
        for (const a of ASSETS) { const s = states.get(a.code); q.setState.run(a.code, s.price, s.shock); }
        saveRecovery(rec); saveIdxRef(idxRef);
        flushCandles(candles, now);
        q.pruneNews.run(); q.pruneOldNews.run(now - 7 * DAY_MS);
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
    if (a.index) return '🧮 Indeks gabungan: nilainya ikut komponen';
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
const HELP = '📈 *TRADING*\n\n*.trade* — papan harga\n*.trade info KODE* — detail, grafik, berita\n*.trade beli KODE JUMLAH* (atau *all*)\n*.trade jual KODE JUMLAH* (atau *all*)\n*.trade berita* — berita semua aset naik/turun + alasannya\n*.trade berita KODE* — berita satu aset\n*.trade top* — trader terbaik\n*.portofolio* — aset & untung-rugimu\n\n⚠️ Trading (BTC, FRX, ETH, MC) bisa kena margin call acak hingga −50%; NVDA (gabungan trading) ikut turun. IHSG = gabungan bank + guild + judi.';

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
        const bigOf = q.bigNewsOf.all(a.code, now - NEWS_WINDOW, 3);
        if (bigOf.length) t += `\n🚨 *Jatuh besar 24 jam*\n${bigOf.map((n) => `📉 ${pct1(n.pct)} — ${n.text} (${ago(now - n.ts)})`).join('\n')}\n`;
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
    const big = q.bigNews.all(now - NEWS_WINDOW, 5);
    if (big.length) t += `\n🚨 *Margin call / jatuh besar (24 jam)*\n${big.map((n) => `📉 *${n.asset}* ${pct1(n.pct)} — ${n.text} (${ago(now - n.ts)})`).join('\n')}\n`;
    const ev = q.news.all(40).filter((n) => now - n.ts <= NEWS_WINDOW).slice(0, 6);
    if (ev.length) t += `\n🗞️ *Kabar terbaru*\n${ev.map((n) => `${n.pct > 0 ? '📈' : '📉'} *${n.asset}* ${pct1(n.pct)} — ${n.text} (${ago(now - n.ts)})`).join('\n')}\n`;
    return t + '\n_Detail aset: *.trade berita KODE* (contoh .trade berita BNK)_';
}

async function showMarket(sock, msg, now) {
    const list = allPrices(now), P = inflasi.level(now), regime = regimeNow();
    const mood = regime > 0.25 ? '🐂 Bull (cenderung naik)' : regime < -0.25 ? '🐻 Bear (cenderung turun)' : '⚖️ Sideways';
    let txt = `📈 *PASAR TRADING*\n${mood} • Inflasi ${P.toFixed(2)}x (${inflasi.label(P)})\n`;
    for (const [group, label] of GROUPS) {
        txt += `\n${label}\n`;
        for (const a of list.filter((x) => x.group === group)) txt += `${a.emoji} *${a.code}* ${a.name} — *${fmtPrice(a.price)}* ${arrow(changeOver(a.code, a.price, DAY_MS, now))}\n`;
    }
    txt += `\n💡 Saham guild ikut harga item sejenis (mancing, tani, tambang, dungeon). Trading (BTC/FRX/ETH/MC) naik-turun maks 1% per menit, tapi bisa kena *margin call* acak sampai −50% dan menyeret *NVDA*. IHSG = gabungan bank + guild + judi.\n*.trade info KODE* • *.trade beli/jual KODE JUMLAH* • *.trade berita* • *.portofolio*\n_Biaya broker 0,25% • batas portofolio ${formatNumber(MAX_PORTFOLIO)} koin_`;
    await reply(sock, msg, txt);
}

async function showInfo(sock, msg, a, now) {
    const price = priceOf(a.code, now);
    const hi = q.candles.all(a.code, Math.floor(now / HOUR_MS) - 23), hi24 = Math.max(price, ...hi.map((r) => r.h)), lo24 = Math.min(price, ...hi.map((r) => r.l));
    const spark = sparkline(a.code, 24, now);
    let txt = `${a.emoji} *${a.name}* (${a.code}) — ${GROUP_LABEL[a.group]}\n\n💵 Harga: *${fmtPrice(price)}* koin\n`
        + `🕒 1 jam: ${pct1(changeOver(a.code, price, HOUR_MS, now))} • 24 jam: ${pct1(changeOver(a.code, price, DAY_MS, now))} • 7 hari: ${pct1(changeOver(a.code, price, 7 * DAY_MS, now))}\n`
        + `⬆️ Tertinggi 24j: ${fmtPrice(hi24)} • ⬇️ Terendah: ${fmtPrice(lo24)}\n${spark ? `📉 24 jam: ${spark}\n` : ''}`
        + `${valuation(a.code, now)}\n`;
    if (a.div) txt += `💸 Dividen: ${(a.div * 100).toFixed(2)}% per hari\n`;
    if (a.index) txt += `\n🧮 Komponen (bobot sama): ${a.index.map((c) => `${BY_CODE.get(c).emoji} ${c}`).join(', ')}\n_Harga indeks ikut gerak komponennya; jatuhnya satu komponen menyeret indeks._`;
    else {
        txt += `\n_Faktor harga:_ ${a.beta ? `inflasi (peka ${a.beta}×)` : ''}${a.sector ? `${a.beta ? ', ' : ''}harga item ${a.sector}` : ''}${a.money ? `${a.beta ? ', ' : ''}uang beredar` : ''}${!a.beta && !a.sector && !a.money ? 'spekulasi murni' : ''}`;
        if (a.trading) {
            const lastCrash = Number(kvGet(`trade_crash_last_${a.code}`)) || 0;
            txt += `\n⚠️ _Gerak normal maks 1% per menit, tapi bisa kena margin call acak hingga −${Math.round(MARGIN_MAX * 100)}% (NVDA ikut turun)._${lastCrash ? `\n🚨 Margin call terakhir: ${ago(now - lastCrash)}` : ''}`;
        }
    }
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
// Margin call MASSAL (perintah owner): semua saham & trading jatuh `drop` sekaligus. NVDA & IHSG ikut jatuh karena dihitung dari komponen.
// Aset trading lalu pulih bertahap (maks 1%/menit) ke 75% dari yang hilang; saham lain pelan-pelan tertarik kembali ke harga wajarnya.
function forceMarginCallAll(drop = 0.4, now = Date.now()) {
    drop = clamp(drop, 0.01, MARGIN_MAX);
    advance(now);
    const t = Math.floor(now / TICK_MS) * TICK_MS, rows = [];
    db.transaction(() => {
        const states = loadStates(), rec = loadRecovery(), candles = new Map();
        const before = new Map(INDEXES.map((ia) => [ia.code, indexValue(ia, states)]));
        for (const a of STEPPED) {
            const st = states.get(a.code), from = st.price;
            st.price = Math.max(floorPrice(a), from * (1 - drop));
            if (a.trading) Object.assign(rec.get(a.code), { to: st.price + (from - st.price) * 0.75, from: st.price, until: t + RECOVERY_MS, last: t, active: true });
            touchCandle(candles, a.code, t, st.price);
            q.addNews.run(t, a.code, -drop, `MARGIN CALL MASSAL: Likuidasi paksa serentak menekan seluruh pasar; ${a.name} anjlok ${pctText(drop)}% dalam hitungan menit.`);
            rows.push({ a, from, to: st.price });
        }
        updateIndexes(t, states, candles);
        for (const ia of INDEXES) {
            const st = states.get(ia.code), pct = st.price / before.get(ia.code) - 1;
            q.addNews.run(t, ia.code, pct, `Indeks ${ia.code} ambruk ${pctText(pct)}% setelah seluruh komponennya terseret margin call massal.`);
            rows.push({ a: ia, from: before.get(ia.code), to: st.price });
        }
        for (const a of ASSETS) { const st = states.get(a.code); q.setState.run(a.code, st.price, st.shock); }
        saveRecovery(rec); flushCandles(candles, now);
    })();
    return rows;
}
async function cmdMarginCallAll(sock, msg, args) {
    const raw = Number(String(args[0] ?? '40').replace('%', '').replace(',', '.'));
    if (!Number.isFinite(raw) || raw < 1 || raw > MARGIN_MAX * 100) return reply(sock, msg, `❌ Format: *.margincall [persen]* (1–${MARGIN_MAX * 100}, default 40). Contoh: .margincall 40`);
    const rows = forceMarginCallAll(raw / 100, Date.now());
    let txt = `🚨 *MARGIN CALL MASSAL −${raw}%*\nSemua saham, trading, dan indeks dijatuhkan.\n`;
    for (const [group, label] of GROUPS) {
        txt += `\n${label}\n`;
        for (const r of rows.filter((x) => x.a.group === group)) txt += `${r.a.emoji} *${r.a.code}* ${fmtPrice(r.from)} → *${fmtPrice(r.to)}*\n`;
    }
    txt += '\n_Aset trading pulih bertahap; saham lain pelan-pelan kembali ke harga wajar._';
    await reply(sock, msg, txt);
}

const _reset = () => {
    for (const t of ['trade_state', 'trade_candle', 'trade_news', 'trade_hold', 'trade_stats']) db.exec(`DELETE FROM ${t}`);
    const keys = ['trade_ts', 'trade_regime', 'trade_div_day'];
    for (const a of TRADING) keys.push(`trade_rec_to_${a.code}`, `trade_rec_from_${a.code}`, `trade_rec_until_${a.code}`, `trade_crash_last_${a.code}`, `trade_rec_active_${a.code}`);
    for (const ia of INDEXES) keys.push(`trade_idxref_${ia.code}`);
    for (const k of keys) stmts.delKv.run(k);
    lastAdvanceTarget = 0;
};

// Migrasi sekali jalan dari daftar aset lama (BNK, TNI, IKN, TMB, CBP, ASII, BBCA, BBRI, BMRI, BBNI, EMS, KRP, MEM):
// holding lama dicairkan ke saldo pada harga terakhir (tanpa biaya broker) lalu datanya dibersihkan.
// Pencairan dibatasi maksimal 3× modal karena harga lama sempat meledak akibat pemulihan kripto yang terus menumpuk, dan tidak melewati batas saldo.
const LEGACY_REFUND_MAX_MULT = 3;
function migrateLegacy() {
    if (kvGet('trade_v2_migrated')) return { refunded: 0, users: 0 };
    let refunded = 0; const users = new Set();
    db.transaction(() => {
        const last = new Map(q.states.all().map((r) => [r.asset, r.price]));
        for (const h of db.prepare('SELECT user_jid, asset, qty, cost FROM trade_hold').all()) {
            if (BY_CODE.has(h.asset)) continue;
            const market = Math.floor(h.qty * (last.get(h.asset) ?? (h.qty ? h.cost / h.qty : 0)));
            const amt = Math.min(market, Math.floor(h.cost * LEGACY_REFUND_MAX_MULT), Math.max(0, MAX_BALANCE - holdings(h.user_jid)));
            if (amt > 0) { economy.addBalance(h.user_jid, amt); refunded += amt; users.add(h.user_jid); }
            q.delHold.run(h.user_jid, h.asset);
        }
        const codes = ASSETS.map((a) => a.code), ph = codes.map(() => '?').join(',');
        for (const t of [['trade_state', 'asset'], ['trade_candle', 'asset'], ['trade_news', 'asset']]) db.prepare(`DELETE FROM ${t[0]} WHERE ${t[1]} NOT IN (${ph})`).run(...codes);
        for (const k of ['trade_crash_market_start', 'shop_crypto_peak', 'shop_crypto_peak_ts']) stmts.delKv.run(k);
        for (const k of ['trade_crash_first_due_KRP', 'trade_crash_first_due_MEM', 'trade_crash_last_KRP', 'trade_crash_last_MEM', 'trade_crash_next_due_KRP', 'trade_crash_next_due_MEM', 'trade_KRP_recovery_until', 'trade_MEM_recovery_until', 'trade_KRP_restart_last', 'trade_MEM_restart_last']) stmts.delKv.run(k);
        kvSet('trade_v2_migrated', 1);
    })();
    return { refunded, users: users.size };
}
migrateLegacy();

module.exports = {
    ASSETS, GROUPS, cmdTrade, cmdPortfolio, cmdMarginCallAll, forceMarginCallAll, advance, priceOf, allPrices, buyTx, sellTx, clearUser, fundamental, marketContext, changeOver, indexValue,
    FEE_RATE, MAX_PORTFOLIO, MIN_ORDER, MAX_LAMBDA, TICK_MS, K_REV, depthOf, _setSeed, _reset, migrateLegacy,
    TRADING_TICK_MOVE, MARGIN_CHANCE, MARGIN_COOLDOWN_MS, MARGIN_MIN, MARGIN_MAX, RECOVERY_MS,
};
