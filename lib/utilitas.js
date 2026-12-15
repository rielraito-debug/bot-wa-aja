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

module.exports = { cmdTranslate, cmdCuaca, cmdKurs, LANGS };
