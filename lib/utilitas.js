// Utilitas: terjemahan, cuaca, kurs mata uang (semua memakai API gratis tanpa kunci)
const { formatNumber } = require('./helpers');

async function getJson(url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
}

// ---------- Terjemah ----------
const LANGS = new Set(['id', 'en', 'ja', 'ko', 'zh', 'zh-cn', 'zh-tw', 'ar', 'es', 'fr', 'de', 'ru', 'pt', 'hi', 'th', 'vi', 'ms', 'tr', 'it', 'nl', 'jw', 'su', 'pl', 'sv', 'el', 'he', 'fa', 'tl']);

async function cmdTranslate(sock, msg, args) {
    const from = msg.key.remoteJid;
    let target = 'id';
    const rest = [...args];
    if (rest.length && LANGS.has(rest[0].toLowerCase())) target = rest.shift().toLowerCase();
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || info?.quotedMessage?.imageMessage?.caption || '';
    const text = (rest.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.translate [kode bahasa] [teks]*\nContoh: .translate en selamat pagi\nTanpa kode bahasa, hasilnya Bahasa Indonesia. Bisa juga reply pesan.' });
    if (text.length > 1500) return sock.sendMessage(from, { text: '❌ Teks terlalu panjang (maks 1500 karakter).' });
    try {
        const data = await getJson(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t&q=${encodeURIComponent(text)}`);
        const out = (data[0] || []).map((x) => x[0]).join('');
        if (!out) throw new Error('kosong');
        await sock.sendMessage(from, { text: `🌐 *Terjemahan* (${data[2] || '?'} → ${target})\n\n${out}` }, { quoted: msg });
    } catch {
        await sock.sendMessage(from, { text: '❌ Gagal menerjemahkan. Coba lagi nanti.' });
    }
}

// ---------- Cuaca ----------
const WMO = {
    0: '☀️ Cerah', 1: '🌤️ Cerah berawan', 2: '⛅ Berawan', 3: '☁️ Mendung', 45: '🌫️ Berkabut', 48: '🌫️ Kabut beku',
    51: '🌦️ Gerimis ringan', 53: '🌦️ Gerimis', 55: '🌦️ Gerimis lebat', 61: '🌧️ Hujan ringan', 63: '🌧️ Hujan', 65: '🌧️ Hujan lebat',
    71: '🌨️ Salju ringan', 73: '🌨️ Salju', 75: '❄️ Salju lebat', 80: '🌦️ Hujan lokal', 81: '🌧️ Hujan lokal deras', 82: '⛈️ Hujan sangat deras',
    95: '⛈️ Badai petir', 96: '⛈️ Badai petir + es', 99: '⛈️ Badai petir + es lebat',
};

async function cmdCuaca(sock, msg, args) {
    const from = msg.key.remoteJid;
    const city = args.join(' ').trim();
    if (!city) return sock.sendMessage(from, { text: '❌ Format: *.cuaca [nama kota]*\nContoh: .cuaca Makassar' });
    try {
        const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=id`);
        const place = geo.results?.[0];
        if (!place) return sock.sendMessage(from, { text: `❌ Kota *${city}* tidak ditemukan.` });
        const w = await getJson(`https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto&forecast_days=1`);
        const c = w.current;
        const d = w.daily;
        await sock.sendMessage(from, {
            text: `🌍 *Cuaca ${place.name}*${place.admin1 ? `, ${place.admin1}` : ''}${place.country ? ` (${place.country})` : ''}\n\n`
                + `${WMO[c.weather_code] || '🌡️ -'}\n`
                + `🌡️ Suhu: *${c.temperature_2m}°C* (terasa ${c.apparent_temperature}°C)\n`
                + `💧 Kelembapan: *${c.relative_humidity_2m}%*\n`
                + `💨 Angin: *${c.wind_speed_10m} km/j*\n`
                + `📈 Hari ini: ${d.temperature_2m_min[0]}° – ${d.temperature_2m_max[0]}°C, peluang hujan ${d.precipitation_probability_max[0] ?? '-'}%`,
        }, { quoted: msg });
    } catch {
        await sock.sendMessage(from, { text: '❌ Gagal mengambil data cuaca. Coba lagi nanti.' });
    }
}

// ---------- Kurs ----------
const rateCache = new Map(); // basis -> { at, rates }

async function ratesFor(base) {
    const hit = rateCache.get(base);
    if (hit && Date.now() - hit.at < 3600_000) return hit.rates;
    const data = await getJson(`https://open.er-api.com/v6/latest/${base}`);
    if (data.result !== 'success') throw new Error('kode mata uang tidak dikenal');
    rateCache.set(base, { at: Date.now(), rates: data.rates });
    return data.rates;
}

async function cmdKurs(sock, msg, args) {
    const from = msg.key.remoteJid;
    const code = /^[a-z]{3}$/i;
    const base = (args[0] || '').toUpperCase();
    const to = (args[1] && code.test(args[1]) ? args[1] : 'IDR').toUpperCase();
    const amountArg = args.find((a, i) => i > 0 && /^\d+([.,]\d+)?$/.test(a));
    const amount = amountArg ? Number(amountArg.replace(',', '.')) : 1;
    if (!code.test(base) || !(amount > 0) || amount > 1e12) {
        return sock.sendMessage(from, { text: '❌ Format: *.kurs [dari] [ke] [jumlah]*\nContoh: .kurs usd idr 100\n.kurs usd → otomatis ke IDR.' });
    }
    try {
        const rates = await ratesFor(base);
        if (!rates[to]) return sock.sendMessage(from, { text: `❌ Mata uang *${to}* tidak dikenal.` });
        const result = amount * rates[to];
        const fmt = (n) => n.toLocaleString('id-ID', { maximumFractionDigits: n < 1 ? 6 : 2 });
        await sock.sendMessage(from, { text: `💱 *KURS*\n\n${fmt(amount)} *${base}* = *${fmt(result)} ${to}*\n📊 1 ${base} = ${fmt(rates[to])} ${to}\n_Data: open.er-api.com, diperbarui tiap jam._` });
    } catch {
        await sock.sendMessage(from, { text: '❌ Gagal mengambil kurs. Pastikan kode mata uang benar (contoh: USD, EUR, JPY).' });
    }
}

// ---------- Teks → suara ----------
async function cmdTts(sock, msg, args) {
    const from = msg.key.remoteJid;
    const rest = [...args];
    let lang = 'id';
    if (rest.length && LANGS.has(rest[0].toLowerCase())) lang = rest.shift().toLowerCase();
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const text = (rest.join(' ') || quoted).trim();
    if (!text) return sock.sendMessage(from, { text: '❌ Format: *.tts [kode bahasa] [teks]*\nContoh: .tts halo semuanya\n.tts en good morning\nBisa juga reply pesan teks.' });
    if (text.length > 200) return sock.sendMessage(from, { text: '❌ Teks maksimal 200 karakter.' });
    try {
        const res = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${encodeURIComponent(text)}`, {
            signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0' },
        });
        const buf = Buffer.from(await res.arrayBuffer());
        if (!res.ok || buf.length < 500) throw new Error(`HTTP ${res.status}`);
        await sock.sendMessage(from, { audio: buf, mimetype: 'audio/mpeg' }, { quoted: msg });
    } catch {
        await sock.sendMessage(from, { text: '❌ Gagal membuat suara. Coba lagi nanti.' });
    }
}

// ---------- Jadwal sholat ----------
async function cmdJadwalSholat(sock, msg, args) {
    const from = msg.key.remoteJid;
    const raw = args.join(' ').trim();
    if (!raw) return sock.sendMessage(from, { text: '❌ Format: *.jadwalsholat [kota]*\nContoh: .jadwalsholat Makassar\nKota di luar Indonesia: .jadwalsholat Kuala Lumpur, Malaysia' });
    const [cityPart, countryPart] = raw.split(',').map((x) => x.trim());
    try {
        const data = await getJson(`https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(cityPart)}&country=${encodeURIComponent(countryPart || 'Indonesia')}&method=20`);
        const t = data?.data?.timings;
        if (data.code !== 200 || !t) throw new Error('kota tidak ditemukan');
        const hm = (v) => String(v).slice(0, 5);
        await sock.sendMessage(from, {
            text: `🕌 *JADWAL SHOLAT ${cityPart.toUpperCase()}*\n📅 ${data.data.date?.readable || ''}\n\n`
                + `🌙 Subuh   : *${hm(t.Fajr)}*\n🌅 Terbit  : ${hm(t.Sunrise)}\n☀️ Dzuhur  : *${hm(t.Dhuhr)}*\n🌤️ Ashar   : *${hm(t.Asr)}*\n🌇 Maghrib : *${hm(t.Maghrib)}*\n🌃 Isya    : *${hm(t.Isha)}*\n\n`
                + `_Zona waktu ${data.data.meta?.timezone || 'setempat'} • metode Kemenag RI_`,
        }, { quoted: msg });
    } catch {
        await sock.sendMessage(from, { text: `❌ Jadwal untuk *${cityPart}* tidak ditemukan. Cek ejaan kota atau coba lagi nanti.` });
    }
}

// ---------- Kata mutiara ----------
const QUOTES = [
    ['Hidup itu seperti sepeda. Agar tetap seimbang, kamu harus terus bergerak.', 'Albert Einstein'],
    ['Satu-satunya cara untuk melakukan pekerjaan hebat adalah mencintai apa yang kamu kerjakan.', 'Steve Jobs'],
    ['Jangan menunggu. Waktu tidak akan pernah tepat.', 'Napoleon Hill'],
    ['Kegagalan adalah kesempatan untuk memulai lagi dengan lebih cerdas.', 'Henry Ford'],
    ['Pendidikan adalah senjata paling ampuh yang bisa kamu gunakan untuk mengubah dunia.', 'Nelson Mandela'],
    ['Bermimpilah seakan kamu akan hidup selamanya. Hiduplah seakan kamu akan mati hari ini.', 'James Dean'],
    ['Orang yang berhenti belajar adalah orang yang sudah tua, entah usianya dua puluh atau delapan puluh.', 'Henry Ford'],
    ['Jika kamu tidak bisa terbang, maka berlarilah. Jika tidak bisa berlari, berjalanlah. Jika tidak bisa berjalan, merangkaklah.', 'Martin Luther King Jr.'],
    ['Keberanian bukan berarti tidak takut, tetapi bertindak walau sedang takut.', 'Nelson Mandela'],
    ['Kesuksesan adalah jumlah dari usaha-usaha kecil yang diulang hari demi hari.', 'Robert Collier'],
    ['Bukan gunung yang kita taklukkan, melainkan diri kita sendiri.', 'Edmund Hillary'],
    ['Masa depan milik mereka yang percaya pada keindahan mimpi mereka.', 'Eleanor Roosevelt'],
    ['Perjalanan seribu mil dimulai dengan satu langkah.', 'Lao Tzu'],
    ['Kita adalah apa yang kita kerjakan berulang kali. Keunggulan bukan tindakan, melainkan kebiasaan.', 'Will Durant'],
    ['Lebih baik menyalakan lilin daripada mengutuk kegelapan.', 'Pepatah Tiongkok'],
    ['Jangan takut melangkah pelan, takutlah kalau kamu hanya diam di tempat.', 'Pepatah Tiongkok'],
    ['Berakit-rakit ke hulu, berenang-renang ke tepian. Bersakit-sakit dahulu, bersenang-senang kemudian.', 'Pantun Melayu'],
    ['Sedikit demi sedikit, lama-lama menjadi bukit.', 'Peribahasa Indonesia'],
    ['Di mana ada kemauan, di situ ada jalan.', 'Peribahasa Indonesia'],
    ['Air beriak tanda tak dalam.', 'Peribahasa Indonesia'],
    ['Berikan aku sepuluh pemuda, niscaya akan kuguncangkan dunia.', 'Soekarno'],
    ['Perjuanganku lebih mudah karena mengusir penjajah, perjuanganmu akan lebih sulit karena melawan bangsamu sendiri.', 'Soekarno'],
    ['Habis gelap terbitlah terang.', 'R.A. Kartini'],
    ['Kita tidak boleh menyerah pada keadaan, karena keadaan bisa kita ubah.', 'Pepatah modern'],
    ['Disiplin adalah jembatan antara tujuan dan pencapaian.', 'Jim Rohn'],
    ['Hari ini adalah hari pertama dari sisa hidupmu.', 'Abbie Hoffman'],
    ['Percayalah pada dirimu sendiri, maka separuh perjalananmu sudah selesai.', 'Theodore Roosevelt'],
    ['Kesabaran itu pahit, tetapi buahnya manis.', 'Jean-Jacques Rousseau'],
    ['Waktu adalah hal yang paling berharga yang bisa dihabiskan seseorang.', 'Theophrastus'],
    ['Tersenyumlah, karena senyum adalah sedekah paling murah.', 'Pepatah'],
];
async function cmdQuotes(sock, msg) {
    const [text, by] = QUOTES[Math.floor(Math.random() * QUOTES.length)];
    await sock.sendMessage(msg.key.remoteJid, { text: `💬 _"${text}"_\n\n— *${by}*` }, { quoted: msg });
}

module.exports = { cmdTranslate, cmdCuaca, cmdKurs, cmdTts, cmdJadwalSholat, cmdQuotes, LANGS, QUOTES };
