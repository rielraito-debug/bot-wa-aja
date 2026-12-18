// Inflasi: harga naik kalau uang yang beredar per pemain bertambah, turun kalau uang tersedot (mirip teori kuantitas uang).
// - Indeks harga (P) = (uang beredar per pemain sekarang / acuan)^ELASTISITAS, dibatasi MIN..MAX_LEVEL.
// - Harga "lengket": P bergerak pelan menuju target (waktu paruh 12 jam), jadi tidak lonjak mendadak.
// - Acuan diambil otomatis saat pertama dipakai, jadi saat fitur ini aktif harga mulai dari normal (indeks 1,00).
// - Aset langka (item dengan batas kepemilikan kecil) naik lebih tajam saat inflasi dan turun lebih landai saat deflasi.
const { db, stmts } = require('./db');

db.exec('CREATE TABLE IF NOT EXISTS inflasi_log (ts INTEGER PRIMARY KEY, idx REAL NOT NULL, supply INTEGER NOT NULL, pop INTEGER NOT NULL)');
const q = {
    wealth: db.prepare('SELECT balance + bank AS w FROM economy WHERE balance + bank >= ? ORDER BY w'),
    lastLog: db.prepare('SELECT ts FROM inflasi_log ORDER BY ts DESC LIMIT 1'),
    addLog: db.prepare('INSERT OR REPLACE INTO inflasi_log (ts, idx, supply, pop) VALUES (?,?,?,?)'),
    logAt: db.prepare('SELECT ts, idx FROM inflasi_log WHERE ts <= ? ORDER BY ts DESC LIMIT 1'),
    firstLog: db.prepare('SELECT ts, idx FROM inflasi_log ORDER BY ts ASC LIMIT 1'),
    prune: db.prepare('DELETE FROM inflasi_log WHERE ts < ?'),
    clearLog: db.prepare('DELETE FROM inflasi_log'),
};

const ELASTISITAS = 0.6;           // 100% uang per pemain naik → harga +52%
const MIN_LEVEL = 0.7, MAX_LEVEL = 3.0;
const HALF_LIFE_MS = 12 * 3600_000;
const CACHE_MS = 5 * 60_000;
const LOG_EVERY_MS = 3600_000;
const WHALE_MULT = 5;              // kekayaan satu akun dihitung maksimal 5× median supaya satu orang sangat kaya tidak menggeser harga
const MIN_ACCOUNT = 1000;          // hanya akun dengan harta ≥ ini yang dihitung sebagai pemain
const MIN_POP = 3;                 // butuh minimal 3 pemain supaya indeks bergerak
const REF_FLOOR = 10_000;

// Eksponen per tier: aset langka lebih sensitif terhadap inflasi
const EXPOSURE = Object.freeze({ mythic: 1.5, legendary: 1.25, epic: 1.1, rare: 1, uncommon: 1, common: 1 });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const getKv = (k) => stmts.getKv.get(k)?.value;
const num = (k, d) => { const v = Number(getKv(k)); return Number.isFinite(v) && v > 0 ? v : d; };

let cache = null;
let forced = null; // dipakai tes

function snapshot(now = Date.now()) {
    const ws = q.wealth.all(MIN_ACCOUNT).map((r) => r.w), n = ws.length;
    const cap = n ? Math.max(MIN_ACCOUNT, WHALE_MULT * ws[Math.floor(n / 2)]) : 0;
    const m = ws.reduce((s, w) => s + Math.min(w, cap), 0);
    const pc = n >= MIN_POP ? m / n : null;
    let idx = num('inflasi_idx', 1), ts = num('inflasi_ts', now), ref = num('inflasi_ref', 0), target = idx;
    if (pc != null) {
        if (!ref) { ref = Math.max(REF_FLOOR, pc); stmts.setKv.run('inflasi_ref', String(ref)); }
        target = clamp(Math.pow(pc / ref, ELASTISITAS), MIN_LEVEL, MAX_LEVEL);
        const alpha = 1 - Math.pow(0.5, Math.max(0, now - ts) / HALF_LIFE_MS);
        idx += (target - idx) * alpha;
    }
    stmts.setKv.run('inflasi_idx', String(idx));
    stmts.setKv.run('inflasi_ts', String(Math.max(now, ts)));
    const last = q.lastLog.get();
    if (!last || now - last.ts >= LOG_EVERY_MS) { q.addLog.run(now, idx, Math.round(m), n); q.prune.run(now - 40 * 86400_000); }
    cache = { t: now, idx, pc, supply: m, pop: n, ref: ref || null, target };
    return cache;
}

function state(now = Date.now()) {
    if (cache && Math.abs(now - cache.t) < CACHE_MS) return cache;
    return snapshot(now);
}

// Indeks harga umum (1,00 = normal)
function level(now = Date.now()) { return forced != null ? forced : state(now).idx; }

// Indeks untuk satu tier item: naik lebih tajam saat inflasi, turun lebih landai saat deflasi
function itemLevel(tier, now = Date.now(), p = level(now)) {
    const e = EXPOSURE[tier] || 1;
    return Math.pow(p, p >= 1 ? e : 1 / e);
}

// Perubahan indeks dalam `ms` terakhir (mis. 0,034 = +3,4%); null kalau belum ada data pembanding
function changeOver(ms, now = Date.now()) {
    const cur = level(now);
    const past = q.logAt.get(now - ms) || q.firstLog.get();
    if (!past || now - past.ts < ms * 0.5) return null;
    return cur / past.idx - 1;
}

function label(p) {
    if (p >= 2) return '🔥 Hiperinflasi';
    if (p >= 1.3) return '📈 Inflasi tinggi';
    if (p >= 1.05) return '↗️ Inflasi ringan';
    if (p > 0.95) return '⚖️ Stabil';
    if (p > 0.8) return '↘️ Deflasi ringan';
    return '🧊 Deflasi';
}

// Skala nilai nominal (harga peti gacha, nilai item hasil game) mengikuti indeks umum
const scale = (value, now) => Math.max(1, Math.round(value * level(now)));

// Setelah ekonomi direset, acuan diambil ulang supaya harga kembali normal
function reset() {
    stmts.delKv.run('inflasi_ref'); stmts.delKv.run('inflasi_idx'); stmts.delKv.run('inflasi_ts');
    q.clearLog.run(); cache = null;
}

function _force(v) { forced = v; cache = null; }

// Kunci ulang acuan ke kondisi uang beredar SEKARANG: indeks langsung 1,00 (stabil) dan harga shop kembali ke harga dasar.
// Setelah itu indeks bergerak lagi mengikuti perubahan uang beredar per pemain dari titik ini.
function stabilize(now = Date.now()) {
    const before = level(now);
    stmts.delKv.run('inflasi_ref'); stmts.setKv.run('inflasi_idx', '1'); stmts.setKv.run('inflasi_ts', String(now)); cache = null;
    const st = snapshot(now);
    q.addLog.run(now, 1, Math.round(st.supply), st.pop);
    return { before, after: st.idx, ref: st.ref, pop: st.pop };
}

module.exports = { level, itemLevel, changeOver, state, label, scale, reset, stabilize, _force, EXPOSURE, MIN_LEVEL, MAX_LEVEL, ELASTISITAS, HALF_LIFE_MS, WHALE_MULT };

// ---- .inflasi: lihat kondisi ekonomi ----
const { formatNumber } = require('./helpers');
const tax = require('./tax');
const pct = (v) => (v == null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);

async function cmdInflasi(sock, msg) {
    const st = state(Date.now());
    const p = level();
    const exp = (tier) => `${((itemLevel(tier, Date.now(), p) - 1) * 100 >= 0 ? '+' : '')}${((itemLevel(tier, Date.now(), p) - 1) * 100).toFixed(1)}%`;
    let txt = `🏦 *KONDISI EKONOMI*\n\n`
        + `📊 Indeks harga: *${p.toFixed(3)}* (${label(p)})\n`
        + `🕒 24 jam: ${pct(changeOver(86400_000))} • 7 hari: ${pct(changeOver(7 * 86400_000))}\n`
        + `💰 Uang beredar: ${formatNumber(Math.round(st.supply))} koin (${st.pop} pemain)\n`
        + `👤 Rata-rata per pemain: ${st.pc == null ? '— (butuh minimal 3 pemain)' : formatNumber(Math.round(st.pc))} koin\n\n`
        + `🛒 *Dampak ke harga dasar*\n`
        + `• Item umum–langka & hasil game: ${exp('common')}\n`
        + `• Epik (maks 3): ${exp('epic')}\n`
        + `• Legendaris (maks 2): ${exp('legendary')}\n`
        + `• Mitos (maks 1): ${exp('mythic')}\n\n`
        + `🧾 *PAJAK TRANSAKSI (6%)*\\n`
        + `• Total pajak terkumpul: ${formatNumber(tax.summary().collected)} koin\\n`
        + `• Bitcoin treasury: ${tax.summary().krp_qty.toFixed(8)} BTC (${formatNumber(tax.summary().krpValue)} koin)\\n`
        + `• Meme Coin treasury: ${tax.summary().mem_qty.toFixed(4)} MC (${formatNumber(tax.summary().memValue)} koin)\\n`
        + `• Pembagian: 50% BTC / 50% MC\\n\\n`
        + `_Pajak pembelian dan penjualan masing-masing 6%. Konversi menggunakan harga acuan internal._\\n`
        + `_Makin banyak uang beredar per pemain, makin mahal harga. Aset langka naik lebih tajam saat inflasi dan turun lebih landai saat deflasi. Harga shop juga bergerak halus tiap menit._`;
    await sock.sendMessage(msg.key.remoteJid, { text: txt });
}
module.exports.cmdInflasi = cmdInflasi;

async function cmdStabilkan(sock, msg) {
    const r = stabilize(Date.now());
    await sock.sendMessage(msg.key.remoteJid, { text: `🧯 *INFLASI DISTABILKAN*\n📊 Indeks harga: ${r.before.toFixed(3)} → *${r.after.toFixed(3)}* (${label(r.after)})\n🛒 Harga shop kembali ke harga dasar (maks 100 juta per item).\n\n_Acuan dikunci ke uang beredar sekarang${r.pop < MIN_POP ? ' (butuh minimal 3 pemain supaya indeks bergerak)' : ''}. Indeks akan naik lagi kalau uang beredar per pemain bertambah._` });
}
module.exports.cmdStabilkan = cmdStabilkan;
