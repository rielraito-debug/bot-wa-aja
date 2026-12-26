// Informasi: azan otomatis, KBBI, Wikipedia, berita, harga emas, cek resi
const guard = require('./guard');
const logger = require('./logger');
const { get } = require('./net');
const { reply } = require('./pesan');

// ---------- Pengingat azan ----------
const PRAYERS = { Fajr: 'Subuh', Dhuhr: 'Dzuhur', Asr: 'Ashar', Maghrib: 'Maghrib', Isha: 'Isya' };
const cache = new Map(); // kota|tanggal -> data

async function timings(city, now) {
    const date = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const key = `${city}|${date}`;
    if (cache.has(key)) return cache.get(key);
    const data = await get(`https://api.aladhan.com/v1/timingsByCity?city=${encodeURIComponent(city)}&country=Indonesia&method=20`);
    if (data.code !== 200 || !data.data?.timings) throw new Error('kota tidak ditemukan');
    if (cache.size > 100) cache.clear();
    cache.set(key, data.data);
    return data.data;
}

async function cmdAzan(sock, msg, args, ctx, botConfig) {
    if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
    const from = msg.key.remoteJid;
    const sub = (args[0] || '').toLowerCase();
    const city = args.slice(1).join(' ').trim();
    if (sub === 'off') { guard.delFlag(from, 'azan'); return reply(sock, msg, '🔕 Pengingat azan dimatikan.'); }
    if (sub !== 'on' || !city || city.length > 50) return reply(sock, msg, `🕌 Status: ${guard.getFlag(from, 'azan') || 'mati'}\n*.azan on Samarinda* / *.azan off*`);
    try { await timings(city, Date.now()); } catch { return reply(sock, msg, '❌ Kota tidak ditemukan atau layanan jadwal sedang bermasalah.'); }
    guard.setFlag(from, 'azan', city);
    await reply(sock, msg, `🕌 Pengingat azan untuk *${city}* aktif.`);
}

async function azanTick(sock, now = Date.now(), fetcher = timings) {
    const groupLock = require('./groupLock');
    const rows = require('./db').db.prepare("SELECT group_jid, value FROM group_flags WHERE key='azan'").all();
    for (const { group_jid: group, value: city } of rows) {
        if (!groupLock.isWhitelisted(group)) continue;
        try {
            const data = await fetcher(city, now);
            // Jam setempat kota tersebut (WIB/WITA/WIT)
            const local = new Intl.DateTimeFormat('en-GB', { timeZone: data.meta.timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
            const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
            for (const [key, name] of Object.entries(PRAYERS)) {
                const late = toMin(local) - toMin(data.timings[key]);
                const mark = `${new Date(now + 8 * 3600_000).toISOString().slice(0, 10)}:${key}`;
                if (late < 0 || late > 4 || guard.getFlag(group, 'azan_last') === mark) continue;
                guard.setFlag(group, 'azan_last', mark);
                await sock.sendMessage(group, { text: `🕌 Sudah masuk waktu *${name}* untuk ${city} dan sekitarnya (${data.timings[key].slice(0, 5)}).` });
            }
        } catch (e) { logger.warn({ err: e.message, group }, 'azan'); }
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => {
        const sock = getSock();
        if (sock) azanTick(sock).catch((e) => logger.warn({ err: e.message }, 'azan tick'));
    }, 30_000);
    timer.unref();
}

// ---------- Pencarian ----------
const safe = (label, fn) => async (sock, msg, args) => {
    try { await fn(sock, msg, args); } catch (e) {
        logger.warn({ err: e.message }, label);
        await reply(sock, msg, e.status === 404 ? `❌ Tidak ditemukan.` : `❌ Layanan ${label} sedang tidak bisa diakses.`);
    }
};

const kbbi = safe('KBBI', async (sock, msg, args) => {
    const word = args.join(' ').trim().toLowerCase();
    if (!word) return reply(sock, msg, '❌ Format: *.kbbi rumah*');
    const data = await get(`https://kbbi.raf555.dev/api/v1/entry/${encodeURIComponent(word)}`);
    const text = (data.entries || []).map((e) => `*${e.entry}*\n${(e.definitions || []).map((d, i) => `${i + 1}. ${d.definition}`).join('\n')}`).join('\n\n');
    await reply(sock, msg, text ? `📖 *KBBI*\n\n${text.slice(0, 3000)}` : '❌ Tidak ditemukan.');
});

const wiki = safe('Wikipedia', async (sock, msg, args) => {
    const query = args.join(' ').trim();
    if (!query) return reply(sock, msg, '❌ Format: *.wiki Borneo*');
    const found = await get(`https://id.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=1&srsearch=${encodeURIComponent(query)}`);
    const title = found.query?.search?.[0]?.title;
    if (!title) return reply(sock, msg, '❌ Tidak ditemukan.');
    const page = await get(`https://id.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`);
    await reply(sock, msg, `📚 *${page.title}*\n\n${String(page.extract || '').slice(0, 1500)}\n\n${page.content_urls?.desktop?.page || ''}`);
});

function parseRss(xml, max = 7) {
    const clean = (s) => String(s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, max).map(([, item]) => ({
        title: clean(item.match(/<title>([\s\S]*?)<\/title>/)?.[1]), link: clean(item.match(/<link>([\s\S]*?)<\/link>/)?.[1]),
    }));
}

const berita = safe('berita', async (sock, msg) => {
    const items = parseRss(await get('https://www.antaranews.com/rss/terkini.xml', 'text'));
    if (!items.length) throw new Error('RSS kosong');
    await reply(sock, msg, `📰 *BERITA TERKINI*\n\n${items.map((x, i) => `${i + 1}. ${x.title}\n${x.link}`).join('\n\n')}\n\n_Sumber: ANTARA News_`);
});

const emas = safe('harga emas', async (sock, msg) => {
    const [gold, fx] = await Promise.all([get('https://api.gold-api.com/price/XAU'), get('https://open.er-api.com/v6/latest/USD')]);
    const perGram = (gold.price / 31.1034768) * fx.rates.IDR;
    if (!Number.isFinite(perGram)) throw new Error('data emas tidak dikenal');
    await reply(sock, msg, `🥇 *HARGA EMAS DUNIA*\nUSD ${gold.price.toLocaleString('id-ID')} per troy ounce\n≈ Rp${Math.round(perGram).toLocaleString('id-ID')} per gram\n\n_Harga pasar dunia, bukan harga jual Antam/toko._`);
});

const resi = safe('cek resi', async (sock, msg, args) => {
    const key = process.env.BINDERBYTE_API_KEY;
    if (!key) return reply(sock, msg, '❌ Cek resi butuh API key. Daftar di binderbyte.com, lalu isi BINDERBYTE_API_KEY di .env');
    const [courier, awb] = args;
    if (!courier || !awb) return reply(sock, msg, '❌ Format: *.resi jne 1234567890*');
    const json = await get(`https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(key)}&courier=${encodeURIComponent(courier.toLowerCase())}&awb=${encodeURIComponent(awb)}`);
    const data = json.data;
    if (!data?.summary) return reply(sock, msg, `❌ ${json.message || 'Resi tidak ditemukan.'}`);
    const history = (data.history || []).slice(0, 5).map((h) => `• ${h.date} — ${h.desc}`).join('\n');
    await reply(sock, msg, `📦 *${data.summary.courier || courier}* ${awb}\nStatus: *${data.summary.status}*\n\n${history}`);
});

module.exports = { cmdAzan, azanTick, start, cmdKbbi: kbbi, cmdWiki: wiki, cmdBerita: berita, cmdEmas: emas, cmdResi: resi, parseRss };
