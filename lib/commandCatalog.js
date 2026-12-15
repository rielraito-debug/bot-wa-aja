// Katalog perintah untuk halaman "Menu Perintah" di dashboard.
// Dashboard berjalan di proses terpisah dari bot, jadi daftar ini disimpan sebagai data statis.
// `npm run check:commands` memastikan daftar ini selalu sinkron dengan register(...) di index.js.
//
// Hak akses (public / coowner / owner) TIDAK ditulis di sini — dihitung otomatis dari
// lib/roles.js agar selalu cocok dengan aturan yang benar-benar dipakai bot.

const CATEGORIES = [
    { id: 'umum', label: 'Umum', icon: 'fa-compass' },
    { id: 'ai', label: 'AI & Media', icon: 'fa-wand-magic-sparkles' },
    { id: 'ekonomi', label: 'Ekonomi & Game', icon: 'fa-gamepad' },
    { id: 'statistik', label: 'Profil & Statistik', icon: 'fa-chart-simple' },
    { id: 'grup', label: 'Manajemen Grup', icon: 'fa-people-group' },
    { id: 'downloader', label: 'Downloader', icon: 'fa-download' },
    { id: 'utilitas', label: 'Utilitas', icon: 'fa-toolbox' },
    { id: 'moderasi', label: 'Moderasi', icon: 'fa-shield-halved' },
    { id: 'pengaturan', label: 'Pengaturan Bot', icon: 'fa-sliders' },
    { id: 'owner', label: 'Owner & Akses', icon: 'fa-crown' },
];

// name = nama utama, aliases = nama lain yang terdaftar di index.js
const COMMANDS = [
    // --- Umum ---
    { name: 'ping', category: 'umum', desc: 'Cek apakah bot hidup dan lihat latensinya.', usage: 'ping' },
    { name: 'help', aliases: ['menu'], category: 'umum', desc: 'Tampilkan daftar perintah yang boleh kamu pakai.', usage: 'help' },
    { name: 'afk', category: 'umum', desc: 'Tandai dirimu AFK; bot memberi tahu yang men-tag kamu.', usage: 'afk [alasan]' },
    { name: 'back', category: 'umum', desc: 'Keluar dari status AFK.', usage: 'back' },
    { name: 'afklist', category: 'umum', desc: 'Lihat semua pengguna yang sedang AFK.', usage: 'afklist', ownerOnly: true },

    // --- AI & Media ---
    { name: 'ai', category: 'ai', desc: 'Tanya AI (Gemini / OpenAI) dengan konteks percakapan.', usage: 'ai [pertanyaan]' },
    { name: 'resetai', category: 'ai', desc: 'Hapus riwayat konteks percakapan AI milikmu.', usage: 'resetai' },
    { name: 'sticker', aliases: ['stiker', 's'], category: 'ai', desc: 'Ubah gambar, video, atau GIF (maks 10 detik) menjadi stiker.', usage: 'sticker (kirim/reply gambar/video)' },
    { name: 'toimg', category: 'ai', desc: 'Ubah stiker menjadi gambar (stiker animasi jadi video).', usage: 'toimg (reply stiker)' },
    { name: 'stext', category: 'ai', desc: 'Ubah teks menjadi stiker berwarna.', usage: 'stext [teks]' },
    { name: 'hd', aliases: ['enhance'], category: 'ai', desc: 'Pertajam dan perjelas kualitas gambar.', usage: 'hd (reply gambar)' },
    { name: 'waifu', category: 'ai', desc: 'Info karakter anime beserta asal animenya.', usage: 'waifu [nama karakter]' },
    { name: 'video', category: 'ai', desc: 'Cari video YouTube (butuh yt-dlp terpasang).', usage: 'video [kata kunci]' },
    { name: 'spotify', category: 'ai', desc: 'Kontrol Spotify: now, play, pause, next, prev, search.', usage: 'spotify [sub-perintah]' },

    // --- Ekonomi & Game ---
    { name: 'tebakanime', category: 'ekonomi', desc: 'Tebak nama karakter anime dari gambar.', usage: 'tebakanime' },
    { name: 'tebakgambar', category: 'ekonomi', desc: 'Tebak gambar, soal dibuat otomatis.', usage: 'tebakgambar' },
    { name: 'hint', category: 'ekonomi', desc: 'Minta petunjuk soal tebak gambar.', usage: 'hint' },
    { name: 'nyerah', category: 'ekonomi', desc: 'Menyerah dan lihat jawaban.', usage: 'nyerah' },
    { name: 'addtebak', category: 'ekonomi', desc: 'Tambah soal tebak gambar dari foto.', usage: 'addtebak [jawaban]' },
    { name: 'listtebak', category: 'ekonomi', desc: 'Daftar soal tebak gambar.', usage: 'listtebak' },
    { name: 'deltebak', category: 'ekonomi', desc: 'Hapus soal tebak gambar.', usage: 'deltebak [nomor]' },
    { name: 'slot', category: 'ekonomi', desc: 'Slot koin virtual, tiga sama dapat 10x. Taruhan tanpa batas, bisa all in, saldo boleh minus.', usage: 'slot [taruhan/all]' },
    { name: 'koin', category: 'ekonomi', desc: 'Tebak lempar koin dengan koin virtual.', usage: 'koin [taruhan/all] angka/gambar' },
    { name: 'dadu', category: 'ekonomi', desc: 'Tebak dadu besar atau kecil.', usage: 'dadu [taruhan/all] besar/kecil' },
    { name: 'suit', category: 'ekonomi', desc: 'Suit lawan bot dengan taruhan koin virtual.', usage: 'suit [taruhan/all] batu/gunting/kertas' },
    { name: 'mines', category: 'ekonomi', desc: 'Buka kotak 5x5 menghindari bom; makin banyak terbuka makin besar hadiahnya.', usage: 'mines [taruhan/all] [bom 1-10]' },
    { name: 'buka', category: 'ekonomi', desc: 'Buka kotak nomor tertentu saat main mines.', usage: 'buka [1-25]' },
    { name: 'cashout', category: 'ekonomi', desc: 'Ambil hadiah mines sebelum kena bom.', usage: 'cashout' },
    { name: 'quest', aliases: ['misi'], category: 'ekonomi', desc: 'Misi harian dengan hadiah koin (otomatis cair saat selesai).', usage: 'quest' },
    { name: 'bank', category: 'ekonomi', desc: 'Lihat tabungan bank (bunga 1% per hari, aman dari rob).', usage: 'bank' },
    { name: 'deposit', category: 'ekonomi', desc: 'Simpan koin ke bank.', usage: 'deposit [jumlah/all]' },
    { name: 'tarik', category: 'ekonomi', desc: 'Tarik koin dari bank ke dompet.', usage: 'tarik [jumlah/all]' },
    { name: 'rob', category: 'ekonomi', desc: 'Rampok dompet orang lain (peluang 45%, gagal kena denda).', usage: 'rob @user', groupOnly: true },
    { name: 'gacha', category: 'ekonomi', desc: 'Buka peti misteri berisi item langka yang bisa dijual/dilelang.', usage: 'gacha [bronze/silver/gold] [jumlah]' },
    { name: 'blackjack', category: 'ekonomi', desc: 'Blackjack lawan bandar dengan koin virtual.', usage: 'blackjack [taruhan/all]' },
    { name: 'hit', category: 'ekonomi', desc: 'Tambah kartu saat main blackjack.', usage: 'hit' },
    { name: 'stand', category: 'ekonomi', desc: 'Berhenti dan buka kartu bandar.', usage: 'stand' },
    { name: 'tebakangka', category: 'ekonomi', desc: 'Tebak angka 1-100 dalam 6 kesempatan, makin cepat makin besar hadiahnya.', usage: 'tebakangka [taruhan/all]' },
    { name: 'angka', category: 'ekonomi', desc: 'Kirim tebakan angka saat main tebakangka.', usage: 'angka [1-100]' },
    { name: 'rugi', category: 'ekonomi', desc: 'Rapor judi: total menang, kalah, rugi, dan hutang. Pakai rugi top untuk yang paling rugi.', usage: 'rugi [top]' },
    { name: 'pet', category: 'ekonomi', desc: 'Lihat hewan peliharaanmu (atau daftar jenis untuk diadopsi).', usage: 'pet' },
    { name: 'adopt', category: 'ekonomi', desc: 'Adopsi hewan peliharaan dengan koin.', usage: 'adopt [jenis] [nama]' },
    { name: 'feed', category: 'ekonomi', desc: 'Beri makan peliharaan (50 koin).', usage: 'feed' },
    { name: 'train', category: 'ekonomi', desc: 'Latih peliharaan untuk naik level (cooldown 30 menit).', usage: 'train' },
    { name: 'petjual', category: 'ekonomi', desc: 'Jual peliharaan; makin tinggi level makin mahal.', usage: 'petjual ya' },
    { name: 'daily', category: 'ekonomi', desc: 'Klaim hadiah harian dengan bonus streak.', usage: 'daily' },
    { name: 'work', category: 'ekonomi', desc: 'Bekerja untuk mendapat koin (cooldown 1 jam).', usage: 'work' },
    { name: 'transfer', category: 'ekonomi', desc: 'Kirim koin ke pengguna lain.', usage: 'transfer @user [jumlah]' },
    { name: 'saldo', aliases: ['balance'], category: 'ekonomi', desc: 'Lihat saldo, streak, dan cooldown daily/work.', usage: 'saldo' },
    { name: 'lb', aliases: ['leaderboard'], category: 'ekonomi', desc: 'Papan peringkat 10 pengguna terkaya.', usage: 'lb' },
    { name: 'mancing', category: 'ekonomi', desc: 'Memancing ikan untuk koin dan item (cooldown 15 menit).', usage: 'mancing' },
    { name: 'nanem', category: 'ekonomi', desc: 'Bercocok tanam untuk koin dan item (cooldown 30 menit).', usage: 'nanem' },
    { name: 'tambang', category: 'ekonomi', desc: 'Menambang mineral untuk koin dan item (cooldown 45 menit).', usage: 'tambang' },
    { name: 'dungeon', aliases: ['berburu'], category: 'ekonomi', desc: 'Berburu monster di dungeon dari Goblin sampai Raja Iblis untuk XP, koin, dan drop item (cooldown 10 menit).', usage: 'dungeon [bos|status|zona [nomor]]' },
    { name: 'inventory', aliases: ['inv'], category: 'ekonomi', desc: 'Lihat isi tas, item termahal & termurah.', usage: 'inventory' },
    { name: 'jual', category: 'ekonomi', desc: 'Jual item dari inventory menjadi koin.', usage: 'jual [item_id] [jumlah]' },
    { name: 'shop', aliases: ['toko'], category: 'ekonomi', desc: 'Lihat katalog item shop dari tier umum sampai mitos.', usage: 'shop [tier]' },
    { name: 'beli', category: 'ekonomi', desc: 'Beli item dari shop pakai koin.', usage: 'beli [item_id] [jumlah]' },
    { name: 'lelang', category: 'ekonomi', desc: 'Buka lelang untuk item di inventorymu.', usage: 'lelang [item_id] [jumlah] [harga_awal] [menit]', groupOnly: true },
    { name: 'bid', category: 'ekonomi', desc: 'Tawar lelang yang sedang berjalan.', usage: 'bid [id_lelang] [jumlah]', groupOnly: true },
    { name: 'lelangaktif', category: 'ekonomi', desc: 'Daftar lelang yang masih aktif di grup.', usage: 'lelangaktif', groupOnly: true },
    { name: 'batallelang', category: 'ekonomi', desc: 'Batalkan lelang milikmu (sebelum ada penawar).', usage: 'batallelang [id_lelang]', groupOnly: true },

    // --- Profil & Statistik ---
    { name: 'profil', aliases: ['profile', 'stats'], category: 'statistik', desc: 'Kartu profil: role, aktivitas grup, dan ekonomi.', usage: 'profil [@user]', groupOnly: true },
    { name: 'rank', aliases: ['level'], category: 'statistik', desc: 'Kartu level & XP dari chat aktifmu.', usage: 'rank [@user]', groupOnly: true },
    { name: 'toplevel', category: 'statistik', desc: 'Top 10 level tertinggi.', usage: 'toplevel', groupOnly: true },
    { name: 'topmember', category: 'statistik', desc: 'Top 10 member paling aktif di grup.', usage: 'topmember', groupOnly: true },
    { name: 'oldmember', category: 'statistik', desc: '10 member terlama di grup.', usage: 'oldmember', groupOnly: true },

    // --- Manajemen Grup ---
    { name: 'infogrup', category: 'grup', desc: 'Informasi lengkap grup.', usage: 'infogrup', groupOnly: true },
    { name: 'member', category: 'grup', desc: 'Daftar member grup.', usage: 'member', groupOnly: true },
    { name: 'tagall', category: 'grup', desc: 'Mention semua member grup.', usage: 'tagall [pesan]', groupOnly: true, needsGroupAdmin: true },
    { name: 'kick', category: 'grup', desc: 'Keluarkan member dari grup.', usage: 'kick @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'promote', category: 'grup', desc: 'Jadikan member sebagai admin grup.', usage: 'promote @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'demote', category: 'grup', desc: 'Cabut status admin grup.', usage: 'demote @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'linkgrup', category: 'grup', desc: 'Ambil link undangan grup.', usage: 'linkgrup', groupOnly: true, needsGroupAdmin: true },
    { name: 'open', category: 'grup', desc: 'Buka grup agar semua member bisa chat.', usage: 'open', groupOnly: true, needsGroupAdmin: true },
    { name: 'close', category: 'grup', desc: 'Tutup grup, hanya admin yang bisa chat.', usage: 'close', groupOnly: true, needsGroupAdmin: true },
    { name: 'addrole', category: 'grup', desc: 'Beri role ala Discord kepada member.', usage: 'addrole @user [nama_role]', groupOnly: true, needsGroupAdmin: true },
    { name: 'delrole', category: 'grup', desc: 'Cabut role dari member.', usage: 'delrole @user [nama_role]', groupOnly: true, needsGroupAdmin: true },
    { name: 'roles', category: 'grup', desc: 'Daftar semua role di grup.', usage: 'roles', groupOnly: true },
    { name: 'myroles', category: 'grup', desc: 'Lihat role milikmu di grup ini.', usage: 'myroles', groupOnly: true },

    // --- Downloader ---
    { name: 'tiktok', category: 'downloader', desc: 'Unduh video TikTok dari link.', usage: 'tiktok [link]' },
    { name: 'ig', category: 'downloader', desc: 'Unduh video Instagram dari link.', usage: 'ig [link]' },
    { name: 'yt', category: 'downloader', desc: 'Unduh video YouTube (maks 15 menit, 480p).', usage: 'yt [link]' },

    // --- Utilitas ---
    { name: 'translate', aliases: ['terjemah'], category: 'utilitas', desc: 'Terjemahkan teks ke bahasa lain (bawaan Indonesia).', usage: 'translate [kode] [teks]' },
    { name: 'cuaca', category: 'utilitas', desc: 'Cek cuaca sebuah kota.', usage: 'cuaca [kota]' },
    { name: 'kurs', category: 'utilitas', desc: 'Konversi mata uang.', usage: 'kurs [dari] [ke] [jumlah]' },
    { name: 'remind', category: 'utilitas', desc: 'Pengingat: bot menyebutmu saat waktunya tiba.', usage: 'remind [waktu] [pesan]' },

    // --- Moderasi ---
    { name: 'warn', category: 'moderasi', desc: 'Beri peringatan; otomatis kick saat batas tercapai.', usage: 'warn @user [alasan]', groupOnly: true, needsGroupAdmin: true },
    { name: 'resetwarn', category: 'moderasi', desc: 'Reset peringatan seorang member.', usage: 'resetwarn @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'antitoxic', category: 'moderasi', desc: 'Filter kata kasar otomatis per grup (on/off, tambah kata).', usage: 'antitoxic on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'antivirtex', category: 'moderasi', desc: 'Hapus pesan virtex/bug yang bisa membuat WA crash.', usage: 'antivirtex on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'autoreply', category: 'moderasi', desc: 'Balasan otomatis dengan kata pemicu, diatur admin grup.', usage: 'autoreply add [kata] | [balasan]', groupOnly: true, needsGroupAdmin: true },
    { name: 'warnlist', category: 'moderasi', desc: 'Daftar peringatan di grup.', usage: 'warnlist', groupOnly: true },

    // --- Pengaturan Bot ---
    { name: 'config', category: 'pengaturan', desc: 'Ringkasan konfigurasi bot saat ini.', usage: 'config' },
    { name: 'toggle', category: 'pengaturan', desc: 'Nyalakan/matikan sebuah fitur.', usage: 'toggle [fitur]' },
    { name: 'setwelcome', category: 'pengaturan', desc: 'Ubah teks sambutan (@user, @group).', usage: 'setwelcome [teks]' },
    { name: 'setgoodbye', category: 'pengaturan', desc: 'Ubah teks perpisahan.', usage: 'setgoodbye [teks]' },
    { name: 'setbanner', category: 'pengaturan', desc: 'Atur banner welcome/goodbye (reply gambar).', usage: 'setbanner welcome|goodbye' },
    { name: 'setmaxwarn', category: 'pengaturan', desc: 'Atur batas peringatan sebelum kick (1-20).', usage: 'setmaxwarn [angka]' },
    { name: 'setantilink', category: 'pengaturan', desc: 'Aktif/nonaktifkan anti-link.', usage: 'setantilink on|off' },
    { name: 'setantispam', category: 'pengaturan', desc: 'Aktif/nonaktifkan anti-spam.', usage: 'setantispam on|off' },

    // --- Owner & Akses ---
    { name: 'resetuang', category: 'owner', desc: 'Reset saldo semua anggota grup ke 0 agar mulai dari awal (butuh konfirmasi, tambahkan "semua" untuk ikut mengosongkan inventory).', usage: 'resetuang [semua]', ownerOnly: true, groupOnly: true },
    { name: 'resetinv', aliases: ['resetinventory'], category: 'owner', desc: 'Kosongkan inventory semua anggota grup atau satu orang (butuh konfirmasi, saldo koin tidak berubah).', usage: 'resetinv [@user]', ownerOnly: true, groupOnly: true },
    { name: 'addcoowner', category: 'owner', desc: 'Jadikan seseorang co-owner.', usage: 'addcoowner @user', ownerOnly: true },
    { name: 'removecoowner', category: 'owner', desc: 'Cabut status co-owner.', usage: 'removecoowner @user', ownerOnly: true },
    { name: 'listcoowner', category: 'owner', desc: 'Daftar semua co-owner.', usage: 'listcoowner', ownerOnly: true },
    { name: 'role', category: 'owner', desc: 'Cek role bot seorang pengguna.', usage: 'role [@user]' },
    { name: 'addgroup', category: 'owner', desc: 'Whitelist grup agar bot boleh bekerja di sana.', usage: 'addgroup [jid]', ownerOnly: true },
    { name: 'removegroup', category: 'owner', desc: 'Hapus grup dari whitelist.', usage: 'removegroup [jid]', ownerOnly: true },
    { name: 'listgroups', category: 'owner', desc: 'Daftar grup yang di-whitelist.', usage: 'listgroups', ownerOnly: true },
    { name: 'lockstatus', category: 'owner', desc: 'Status auto-lock grup.', usage: 'lockstatus' },
    { name: 'setlockaction', category: 'owner', desc: 'Atur aksi untuk grup tak dikenal: leave, ignore, notify.', usage: 'setlockaction [aksi]', ownerOnly: true },
    { name: 'backup', category: 'owner', desc: 'Kirim backup database ke chat owner sekarang (otomatis tiap 24 jam).', usage: 'backup', ownerOnly: true },
    { name: 'restart', category: 'owner', desc: 'Restart bot.', usage: 'restart', ownerOnly: true },
    { name: 'botstats', category: 'owner', desc: 'Statistik uptime dan RAM bot.', usage: 'botstats', ownerOnly: true },
];

module.exports = { CATEGORIES, COMMANDS };
