// Katalog perintah untuk halaman "Menu Perintah" di dashboard.
// Dashboard berjalan di proses terpisah dari bot, jadi daftar ini disimpan sebagai data statis.
// `npm run check:commands` memastikan daftar ini selalu sinkron dengan register(...) di index.js.
//
// Hak akses (public / coowner / owner) TIDAK ditulis di sini — dihitung otomatis dari
// lib/roles.js agar selalu cocok dengan aturan yang benar-benar dipakai bot.

const CATEGORIES = [
    { id: 'umum', label: 'Umum', icon: 'fa-compass' },
    { id: 'ai', label: 'AI & Media', icon: 'fa-wand-magic-sparkles' },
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
    { name: 'umum', category: 'umum', opens: 'umum', desc: 'Daftar perintah Umum.', usage: 'umum' },
    { name: 'media', category: 'umum', opens: 'ai', desc: 'Daftar perintah AI & Media.', usage: 'media' },
    { name: 'statistik', category: 'umum', opens: 'statistik', desc: 'Daftar perintah Profil & Statistik.', usage: 'statistik' },
    { name: 'grup', category: 'umum', opens: 'grup', desc: 'Daftar perintah Manajemen Grup.', usage: 'grup' },
    { name: 'downloader', category: 'umum', opens: 'downloader', desc: 'Daftar perintah Downloader.', usage: 'downloader' },
    { name: 'utilitas', category: 'umum', opens: 'utilitas', desc: 'Daftar perintah Utilitas.', usage: 'utilitas' },
    { name: 'moderasi', category: 'umum', opens: 'moderasi', desc: 'Daftar perintah Moderasi.', usage: 'moderasi' },
    { name: 'pengaturan', category: 'umum', opens: 'pengaturan', desc: 'Daftar perintah Pengaturan Bot.', usage: 'pengaturan' },
    { name: 'owner', category: 'umum', opens: 'owner', desc: 'Daftar perintah Owner & Akses.', usage: 'owner' },
    { name: 'afk', category: 'umum', desc: 'Tandai dirimu AFK; bot memberi tahu yang men-tag kamu.', usage: 'afk [alasan]' },
    { name: 'back', category: 'umum', desc: 'Keluar dari status AFK.', usage: 'back' },
    { name: 'afklist', category: 'umum', desc: 'Lihat semua pengguna yang sedang AFK.', usage: 'afklist' },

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
    { name: 'rangkum', category: 'ai', desc: 'AI merangkum pesan grup terakhir (sejak bot menyala). Jeda 2 menit per grup.', usage: 'rangkum [10-200]', groupOnly: true },

    // --- Ekonomi & Game ---
    { name: 'ban', category: 'owner', desc: 'Bot mengabaikan pengguna tertentu.', usage: 'ban @user' },
    { name: 'unban', category: 'owner', desc: 'Cabut ban pengguna.', usage: 'unban @user' },
    { name: 'banlist', category: 'owner', desc: 'Daftar pengguna yang di-ban.', usage: 'banlist' },
    { name: 'maintenance', category: 'owner', desc: 'Mode maintenance: bot hanya melayani owner & co-owner.', usage: 'maintenance on|off' },
    { name: 'logpelanggaran', category: 'moderasi', desc: 'Log pelanggaran grup (filter, anti-virtex, anti-link, dll).', usage: 'logpelanggaran', groupOnly: true, needsGroupAdmin: true },
    { name: 'antipromo', category: 'moderasi', desc: 'Hapus pesan jualan/promosi dan link grup lain.', usage: 'antipromo on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'ytmp3', category: 'downloader', desc: 'Unduh audio YouTube (maks 15 menit).', usage: 'ytmp3 [link]' },
    { name: 'tts', category: 'utilitas', desc: 'Ubah teks jadi suara.', usage: 'tts [bahasa] [teks]' },
    { name: 'ocr', category: 'utilitas', desc: 'Baca teks dari gambar.', usage: 'ocr (kirim/reply gambar)' },
    { name: 'jadwalsholat', category: 'utilitas', desc: 'Jadwal sholat hari ini untuk sebuah kota.', usage: 'jadwalsholat [kota]' },
    { name: 'quotes', category: 'utilitas', desc: 'Kata mutiara acak.', usage: 'quotes' },

    // --- Profil & Statistik ---
    { name: 'profil', aliases: ['profile', 'stats'], category: 'statistik', desc: 'Kartu profil: role dan aktivitas grup.', usage: 'profil [@user]', groupOnly: true },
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
    { name: 'rules', category: 'grup', desc: 'Tampilkan aturan grup.', usage: 'rules', groupOnly: true },
    { name: 'setrules', category: 'grup', desc: 'Atur aturan grup; otomatis ditampilkan ke member baru.', usage: 'setrules [teks|hapus]', groupOnly: true, needsGroupAdmin: true },
    { name: 'jadwalgrup', category: 'grup', desc: 'Jadwal tutup & buka grup otomatis (WITA).', usage: 'jadwalgrup [jam tutup] [jam buka] | off', groupOnly: true, needsGroupAdmin: true },

    // --- Downloader ---
    { name: 'tiktok', category: 'downloader', desc: 'Unduh video TikTok dari link.', usage: 'tiktok [link]' },
    { name: 'ig', category: 'downloader', desc: 'Unduh video Instagram dari link.', usage: 'ig [link]' },
    { name: 'yt', category: 'downloader', desc: 'Unduh video YouTube (maks 15 menit, 480p).', usage: 'yt [link]' },

    // --- Utilitas ---
    { name: 'translate', aliases: ['terjemah'], category: 'utilitas', desc: 'Terjemahkan teks ke bahasa lain (bawaan Indonesia).', usage: 'translate [kode] [teks]' },
    { name: 'cuaca', category: 'utilitas', desc: 'Cek cuaca sebuah kota.', usage: 'cuaca [kota]' },
    { name: 'kurs', category: 'utilitas', desc: 'Konversi mata uang.', usage: 'kurs [dari] [ke] [jumlah]' },
    { name: 'remind', category: 'utilitas', desc: 'Pengingat: bot menyebutmu saat waktunya tiba.', usage: 'remind [waktu] [pesan]' },
    { name: 'qr', category: 'utilitas', desc: 'Buat QR code dari teks atau link.', usage: 'qr [teks]' },
    { name: 'note', category: 'utilitas', desc: 'Catatan bersama grup: add, list, del.', usage: 'note [add|del] [teks/nomor]', groupOnly: true },
    { name: 'todo', category: 'utilitas', desc: 'Daftar tugas grup: add, done, del, bersih.', usage: 'todo [add|done|del|bersih] [teks/nomor]', groupOnly: true },
    { name: 'polling', category: 'utilitas', desc: 'Polling teks di grup: buat, lihat hasil, tutup.', usage: 'polling buat [pertanyaan] | [opsi] | [opsi]', groupOnly: true },
    { name: 'vote', category: 'utilitas', desc: 'Berikan suara di polling yang sedang berjalan.', usage: 'vote [nomor]', groupOnly: true },
    { name: 'absen', category: 'utilitas', desc: 'Daftar hadir grup (admin memulai dan menyelesaikan).', usage: 'absen [mulai [judul]|selesai]', groupOnly: true },
    { name: 'hadir', category: 'utilitas', desc: 'Catat kehadiranmu di absen yang berjalan.', usage: 'hadir', groupOnly: true },

    // --- Moderasi ---
    { name: 'warn', category: 'moderasi', desc: 'Beri peringatan; otomatis kick saat batas tercapai.', usage: 'warn @user [alasan]', groupOnly: true, needsGroupAdmin: true },
    { name: 'resetwarn', category: 'moderasi', desc: 'Reset peringatan seorang member.', usage: 'resetwarn @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'antitoxic', category: 'moderasi', desc: 'Filter kata kasar otomatis per grup (on/off, tambah kata).', usage: 'antitoxic on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'antisw', category: 'moderasi', desc: 'Hapus status grup dan status yang menandai grup ini, lalu beri peringatan (admin dikecualikan). Aktif otomatis.', usage: 'antisw on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'antivirtex', category: 'moderasi', desc: 'Hapus pesan virtex/bug yang bisa membuat WA crash.', usage: 'antivirtex on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'autoreply', category: 'moderasi', desc: 'Balasan otomatis dengan kata pemicu, diatur admin grup.', usage: 'autoreply add [kata] | [balasan]', groupOnly: true, needsGroupAdmin: true },
    { name: 'warnlist', category: 'moderasi', desc: 'Daftar peringatan di grup.', usage: 'warnlist', groupOnly: true },
    { name: 'verifikasi', category: 'moderasi', desc: 'Member baru wajib kirim kode dalam 3 menit, kalau tidak dikeluarkan.', usage: 'verifikasi on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'antidelete', category: 'moderasi', desc: 'Tampilkan kembali pesan yang dihapus di grup.', usage: 'antidelete on|off', groupOnly: true, needsGroupAdmin: true },
    { name: 'mute', category: 'moderasi', desc: 'Bungkam member: pesannya dihapus otomatis selama N menit.', usage: 'mute @user [menit]', groupOnly: true, needsGroupAdmin: true },
    { name: 'unmute', category: 'moderasi', desc: 'Cabut mute seorang member.', usage: 'unmute @user', groupOnly: true, needsGroupAdmin: true },
    { name: 'kickinactive', category: 'moderasi', desc: 'Keluarkan member yang tidak aktif N hari (dengan konfirmasi).', usage: 'kickinactive [hari]', groupOnly: true, needsGroupAdmin: true },

    // --- Pengaturan Bot ---
    { name: 'config', category: 'pengaturan', desc: 'Ringkasan konfigurasi bot saat ini.', usage: 'config' },
    { name: 'toggle', category: 'pengaturan', desc: 'Nyalakan/matikan sebuah fitur.', usage: 'toggle [fitur]' },
    { name: 'setwelcome', category: 'pengaturan', desc: 'Ubah teks sambutan (@user, @group).', usage: 'setwelcome [teks]' },
    { name: 'setgoodbye', category: 'pengaturan', desc: 'Ubah teks perpisahan.', usage: 'setgoodbye [teks]' },
    { name: 'setbanner', category: 'pengaturan', desc: 'Atur banner welcome/goodbye (reply gambar).', usage: 'setbanner welcome|goodbye' },
    { name: 'setmaxwarn', category: 'pengaturan', desc: 'Atur batas peringatan sebelum kick (1-20).', usage: 'setmaxwarn [angka]' },
    { name: 'setantilink', category: 'pengaturan', desc: 'Aktif/nonaktifkan anti-link.', usage: 'setantilink on|off' },
    { name: 'setantispam', category: 'pengaturan', desc: 'Aktif/nonaktifkan anti-spam.', usage: 'setantispam on|off' },

    { name: 'ultah', category: 'utilitas', desc: 'Daftarkan ulang tahun; bot mengucapkan otomatis jam 07:00 WITA.', usage: 'ultah 17-08 | list | del' },

    { name: 'countdown', category: 'utilitas', desc: 'Hitung mundur acara; diingatkan H-7, H-1, hari H (diatur admin).', usage: 'countdown 01-01-2027 Tahun Baru | list | del' },
    { name: 'simpan', category: 'utilitas', desc: 'Simpan pesan/file penting grup (admin, maks 2 MB).', usage: 'simpan nama (reply pesan)' },
    { name: 'ambil', category: 'utilitas', desc: 'Panggil pesan yang disimpan.', usage: 'ambil [nama]' },
    { name: 'lapor', category: 'moderasi', desc: 'Laporkan pesan bermasalah ke admin grup.', usage: 'lapor [alasan] (reply pesan)' },
    { name: 'gempa', category: 'utilitas', desc: 'Info gempa terkini dari BMKG.', usage: 'gempa' },
    { name: 'libur', category: 'utilitas', desc: 'Hari libur nasional dan cuti bersama terdekat.', usage: 'libur' },

    // --- Owner & Akses ---
    { name: 'addcoowner', category: 'owner', desc: 'Jadikan seseorang Co-Owner (khusus Owner).', usage: 'addcoowner @user', ownerOnly: true },
    { name: 'removecoowner', category: 'owner', desc: 'Cabut status Co-Owner (khusus Owner).', usage: 'removecoowner @user', ownerOnly: true },
    { name: 'addsupervisor', category: 'owner', desc: 'Jadikan seseorang Supervisor (moderasi & pengelolaan).', usage: 'addsupervisor @user' },
    { name: 'removesupervisor', category: 'owner', desc: 'Cabut status Supervisor.', usage: 'removesupervisor @user' },
    { name: 'listsupervisor', category: 'owner', desc: 'Daftar semua Supervisor.', usage: 'listsupervisor' },
    { name: 'listcoowner', category: 'owner', desc: 'Daftar semua Co-Owner.', usage: 'listcoowner' },
    { name: 'role', category: 'owner', desc: 'Cek role bot seorang pengguna.', usage: 'role [@user]' },
    { name: 'addgroup', category: 'owner', desc: 'Whitelist grup agar bot boleh bekerja di sana.', usage: 'addgroup [jid]' },
    { name: 'removegroup', category: 'owner', desc: 'Hapus grup dari whitelist.', usage: 'removegroup [jid]' },
    { name: 'listgroups', category: 'owner', desc: 'Daftar grup yang di-whitelist.', usage: 'listgroups' },
    { name: 'lockstatus', category: 'owner', desc: 'Status auto-lock grup.', usage: 'lockstatus' },
    { name: 'setlockaction', category: 'owner', desc: 'Atur aksi untuk grup tak dikenal: leave, ignore, notify.', usage: 'setlockaction [aksi]', ownerOnly: true },
    { name: 'backup', category: 'owner', desc: 'Kirim backup database ke chat owner sekarang (otomatis tiap 24 jam).', usage: 'backup', ownerOnly: true },
    { name: 'restart', category: 'owner', desc: 'Restart bot.', usage: 'restart', ownerOnly: true },
    { name: 'botstats', category: 'owner', desc: 'Statistik uptime dan RAM bot.', usage: 'botstats' },
    { name: 'restore', category: 'owner', desc: 'Pulihkan database dari file backup (validasi, konfirmasi, lalu restart).', usage: 'restore (kirim/reply file backup)', ownerOnly: true },
    { name: 'broadcast', category: 'owner', desc: 'Kirim pengumuman ke semua grup whitelist, langsung atau dijadwalkan (jam WITA).', usage: 'broadcast [tgl | harian | mingguan hari] [jam] pesan', ownerOnly: true },
];

module.exports = { CATEGORIES, COMMANDS };
