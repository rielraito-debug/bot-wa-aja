// Info gempa BMKG: .gempa menampilkan gempa terbaru, .gempa on/off mengatur notifikasi per grup.
// Sumber data wajib dicantumkan: BMKG (Badan Meteorologi, Klimatologi, dan Geofisika).
const { db } = require('./db');
const guard = require('./guard');
const logger = require('./logger');

const URL_GEMPA = 'https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json';
const URL_SHAKEMAP = 'https://static.bmkg.go.id/';
const MIN_MAGNITUDE = 5; // notifikasi otomatis hanya untuk gempa M5 ke atas
const MAX_AGE_MS = 3600_000; // gempa lebih lama dari 1 jam tidak dinotifikasi

const getLast = () => db.prepare("SELECT value FROM kv WHERE key='gempa_last'").get()?.value;
const setLast = (v) => db.prepare("INSERT INTO kv (key, value) VALUES ('gempa_last', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(v);

async function fetchGempa() {
    const res = await fetch(URL_GEMPA, { signal: AbortSignal.timeout(15_000), headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const g = (await res.json())?.Infogempa?.gempa;
    if (!g?.DateTime || !g?.Magnitude) throw new Error('format data BMKG tidak dikenal');
    return g;
}

const format = (g) => `🌍 *INFO GEMPA*\n\n📅 ${g.Tanggal}, ${g.Jam}\n📏 Magnitudo: *${g.Magnitude}*\n⬇️ Kedalaman: ${g.Kedalaman}\n📍 ${g.Wilayah}\n🧭 ${g.Lintang}, ${g.Bujur}`
    + `${g.Potensi ? `\n🌊 ${g.Potensi}` : ''}${g.Dirasakan ? `\n👥 Dirasakan: ${g.Dirasakan}` : ''}\n\n_Sumber: BMKG_`;

async function send(sock, to, g, opts) {
    const text = format(g);
    if (g.Shakemap) {
        try { return await sock.sendMessage(to, { image: { url: URL_SHAKEMAP + encodeURIComponent(g.Shakemap) }, caption: text }, opts); } catch {}
    }
    await sock.sendMessage(to, { text }, opts);
}

async function cmdGempa(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'on' || sub === 'off') {
        if (!(await guard.requireAdmin(sock, msg, botConfig))) return;
        if (sub === 'off') {
            guard.delFlag(from, 'gempa');
            return sock.sendMessage(from, { text: '🔕 Notifikasi gempa dimatikan.' });
        }
        guard.setFlag(from, 'gempa', 'on');
        return sock.sendMessage(from, { text: `🔔 Notifikasi gempa M${MIN_MAGNITUDE}+ dari BMKG *aktif* di grup ini (dicek tiap 2 menit).` });
    }
    try {
        await send(sock, from, await fetchGempa(), { quoted: msg });
    } catch (e) {
        logger.warn({ err: e.message }, 'gempa');
        await sock.sendMessage(from, { text: '❌ Data BMKG sedang tidak bisa diambil. Coba lagi nanti.' });
    }
}

async function tick(sock, now = Date.now(), ambil = fetchGempa) {
    const rows = db.prepare("SELECT group_jid FROM group_flags WHERE key='gempa'").all();
    if (!rows.length) return;
    const g = await ambil();
    if (getLast() === g.DateTime) return;
    setLast(g.DateTime);
    if (!(Number(g.Magnitude) >= MIN_MAGNITUDE) || !(now - Date.parse(g.DateTime) <= MAX_AGE_MS)) return;
    const groupLock = require('./groupLock');
    for (const { group_jid: jid } of rows) {
        if (!groupLock.isWhitelisted(jid)) continue;
        await send(sock, jid, g).catch((e) => logger.warn({ err: e.message, group: jid }, 'notifikasi gempa gagal'));
    }
}

let timer = null;
function start(getSock) {
    if (timer) return;
    timer = setInterval(() => {
        const sock = getSock();
        if (sock) tick(sock).catch((e) => logger.warn({ err: e.message }, 'gempa tick'));
    }, 120_000);
    timer.unref();
}

module.exports = { cmdGempa, start, tick, format };
