// Jual-beli & tukar item antar pemain: .jualke (item → koin), .tukar (item ↔ item), .terima / .tolak / .batal / .tawaran
// Item penawar ditahan (escrow) sampai tawaran diterima, ditolak, dibatalkan, atau kedaluwarsa.
const { db, stmts, MAX_BALANCE } = require('./db');
const economy = require('./economy');
const items = require('./items');
const pasar = require('./pasar');
const { normalizeJid, jidToNumber, formatNumber, formatDuration } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_jid TEXT NOT NULL,
    from_jid TEXT NOT NULL,
    to_jid TEXT NOT NULL,
    give_item TEXT NOT NULL,
    give_qty INTEGER NOT NULL,
    want_item TEXT,
    want_qty INTEGER,
    price INTEGER,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS idx_trades_open ON trades(status, to_jid);`);

const q = {
    insert: db.prepare('INSERT INTO trades (group_jid, from_jid, to_jid, give_item, give_qty, want_item, want_qty, price, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?)'),
    get: db.prepare('SELECT * FROM trades WHERE id=?'),
    setStatus: db.prepare("UPDATE trades SET status=? WHERE id=? AND status='open'"),
    openFor: db.prepare("SELECT * FROM trades WHERE status='open' AND to_jid=? ORDER BY id DESC"),
    openFrom: db.prepare("SELECT * FROM trades WHERE status='open' AND from_jid=? ORDER BY id DESC"),
    countFrom: db.prepare("SELECT COUNT(*) AS n FROM trades WHERE status='open' AND from_jid=?"),
    expired: db.prepare("SELECT * FROM trades WHERE status='open' AND expires_at <= ?"),
    prune: db.prepare("DELETE FROM trades WHERE status != 'open' AND created_at < ?"),
};

const EXPIRE_MS = 10 * 60_000;
const MAX_OPEN = 3;
const FEE = 0.03; // pajak 3% untuk penjualan item dengan koin (dibayar dari hasil penjual)

const who = (msg) => msg.key.participant || msg.key.remoteJid;
const name = (id) => items.getItemMeta(id)?.name || id;
const say = (sock, msg, text, mentions) => sock.sendMessage(msg.key.remoteJid, { text, mentions: mentions || [who(msg)] });
const owned = (jid, id) => stmts.getItem.get(jid, id)?.quantity || 0;
const mention = (a) => `@${jidToNumber(a)}`;

// Kembalikan item yang ditahan untuk tawaran yang batal/kedaluwarsa
function release(t, status) {
    return db.transaction(() => {
        if (q.setStatus.run(status, t.id).changes !== 1) return false;
        stmts.addItem.run(t.from_jid, t.give_item, t.give_qty);
        return true;
    })();
}

function sweep(now = Date.now()) {
    const out = [];
    for (const t of q.expired.all(now)) if (release(t, 'expired')) out.push(t);
    q.prune.run(now - 7 * 86400_000);
    return out;
}
const timer = setInterval(() => { try { sweep(); } catch {} }, 60_000);
timer.unref();

function targetOf(msg, args) {
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const raw = info?.mentionedJid?.[0] || info?.participant;
    return { raw, rest: args.filter((a) => !a.startsWith('@')) };
}

function validateParty(sock, msg, me, raw) {
    if (!raw) return '❌ Sebutkan pemainnya: mention (@user) atau reply pesannya.';
    const to = normalizeJid(raw);
    if (!to) return '❌ Pemain tidak valid.';
    if (to === me) return '❌ Tidak bisa berdagang dengan diri sendiri.';
    if (to === normalizeJid(sock.user?.id)) return '🤖 Bot tidak ikut berdagang.';
    return null;
}

function parseItem(id, qtyRaw) {
    const meta = items.getItemMeta(String(id || '').toLowerCase());
    const qty = qtyRaw === undefined ? 1 : economy.parseAmount(qtyRaw);
    return { meta, qty };
}

function describe(t) {
    const give = `${name(t.give_item)} × ${t.give_qty}`;
    return t.price != null ? `${give} → *${formatNumber(t.price)}* koin` : `${give} ↔ ${name(t.want_item)} × ${t.want_qty}`;
}

function create(sock, msg, to, data) {
    const me = normalizeJid(who(msg));
    if (q.countFrom.get(me).n >= MAX_OPEN) return { error: `❌ Kamu sudah punya ${MAX_OPEN} tawaran aktif. Batalkan dulu dengan *.batal [id]*.` };
    if (owned(me, data.give_item) < data.give_qty) return { error: `❌ Kamu tidak punya *${data.give_item}* sebanyak ${data.give_qty}. Cek *.inventory*.` };
    const now = Date.now();
    const id = db.transaction(() => {
        stmts.removeItem.run(data.give_qty, me, data.give_item); // escrow
        return q.insert.run(msg.key.remoteJid, me, to, data.give_item, data.give_qty, data.want_item ?? null, data.want_qty ?? null, data.price ?? null, now, now + EXPIRE_MS).lastInsertRowid;
    })();
    return { id, me, now };
}

// .jualke @user [item_id] [jumlah] [harga_total]
async function cmdJualKe(sock, msg, args) {
    const me = normalizeJid(who(msg));
    economy.ensureUser(me);
    const { raw, rest } = targetOf(msg, args);
    const usage = '❌ Format: *.jualke @user [item_id] [jumlah] [harga_total]*\nContoh: *.jualke @budi jam_tangan 1 3000*';
    if (rest.length < 3) return say(sock, msg, raw ? usage : `${usage}\n(mention atau reply pemainnya)`);
    const bad = validateParty(sock, msg, me, raw);
    if (bad) return say(sock, msg, bad);
    const to = normalizeJid(raw);
    const { meta, qty } = parseItem(rest[0], rest[1]);
    const price = economy.parseAmount(rest[2]);
    if (!meta) return say(sock, msg, `❌ Item *${rest[0]}* tidak dikenal.`);
    if (!Number.isSafeInteger(qty) || qty <= 0) return say(sock, msg, '❌ Jumlah tidak valid.');
    if (!Number.isSafeInteger(price) || price <= 0 || price > MAX_BALANCE) return say(sock, msg, `❌ Harga harus 1 - ${formatNumber(MAX_BALANCE)} koin.`);
    const r = create(sock, msg, to, { give_item: meta.id, give_qty: qty, price });
    if (r.error) return say(sock, msg, r.error);
    await say(sock, msg,
        `🤝 *TAWARAN JUAL* #${r.id}\n\n${mention(me)} menawarkan ${meta.name} × ${qty}\nke ${mention(to)} seharga *${formatNumber(price)}* koin.\n\n${mention(to)}: *.terima ${r.id}* atau *.tolak ${r.id}*\n⏳ Berlaku ${formatDuration(EXPIRE_MS)}`,
        [me, to]);
}

// .tukar @user [item_saya] [jumlah] [item_dia] [jumlah]
async function cmdTukar(sock, msg, args) {
    const me = normalizeJid(who(msg));
    economy.ensureUser(me);
    const { raw, rest } = targetOf(msg, args);
    const usage = '❌ Format: *.tukar @user [item_saya] [jumlah] [item_dia] [jumlah]*\nContoh: *.tukar @budi ikan_koi 2 batu_akik 1*';
    if (rest.length < 4) return say(sock, msg, usage);
    const bad = validateParty(sock, msg, me, raw);
    if (bad) return say(sock, msg, bad);
    const to = normalizeJid(raw);
    const a = parseItem(rest[0], rest[1]); const b = parseItem(rest[2], rest[3]);
    if (!a.meta) return say(sock, msg, `❌ Item *${rest[0]}* tidak dikenal.`);
    if (!b.meta) return say(sock, msg, `❌ Item *${rest[2]}* tidak dikenal.`);
    if (![a.qty, b.qty].every((n) => Number.isSafeInteger(n) && n > 0)) return say(sock, msg, '❌ Jumlah tidak valid.');
    if (a.meta.id === b.meta.id) return say(sock, msg, '❌ Tukar dengan item yang sama tidak ada gunanya.');
    const r = create(sock, msg, to, { give_item: a.meta.id, give_qty: a.qty, want_item: b.meta.id, want_qty: b.qty });
    if (r.error) return say(sock, msg, r.error);
    await say(sock, msg,
        `🔄 *TAWARAN TUKAR* #${r.id}\n\n${mention(me)} menukar ${a.meta.name} × ${a.qty}\ndengan ${b.meta.name} × ${b.qty} milik ${mention(to)}.\n\n${mention(to)}: *.terima ${r.id}* atau *.tolak ${r.id}*\n⏳ Berlaku ${formatDuration(EXPIRE_MS)}`,
        [me, to]);
}

function pick(me, idRaw, mine) {
    sweep();
    if (idRaw !== undefined) {
        const t = q.get.get(Number(idRaw));
        if (!t || t.status !== 'open') return { error: '❌ Tawaran tidak ditemukan atau sudah selesai.' };
        if ((mine ? t.from_jid : t.to_jid) !== me) return { error: mine ? '❌ Itu bukan tawaranmu.' : '❌ Tawaran itu bukan untukmu.' };
        return { t };
    }
    const list = mine ? q.openFrom.all(me) : q.openFor.all(me);
    if (!list.length) return { error: mine ? 'ℹ️ Kamu tidak punya tawaran aktif.' : 'ℹ️ Tidak ada tawaran untukmu.' };
    return { t: list[0] };
}

async function cmdTerima(sock, msg, args) {
    const me = normalizeJid(who(msg));
    economy.ensureUser(me);
    const p = pick(me, args[0], false);
    if (p.error) return say(sock, msg, p.error);
    const t = p.t;
    const seller = t.from_jid;
    const giveShop = items.getShopItem(t.give_item);
    const fail = (text) => say(sock, msg, text);

    // validasi dulu, ubah data sesudahnya (semua dalam satu transaksi)
    if (giveShop) { const e = pasar.limitError(giveShop, owned(me, t.give_item), t.give_qty); if (e) return fail(e); }
    let net = 0;
    if (t.price != null) {
        net = t.price - Math.floor(t.price * FEE);
        if (economy.getBalance(me) < t.price) return fail(`❌ Saldo tidak cukup. Butuh *${formatNumber(t.price)}* koin (kamu punya ${formatNumber(economy.getBalance(me))}).`);
        if (economy.getBalance(seller) + net > MAX_BALANCE) return fail('❌ Saldo penjual sudah terlalu penuh untuk menerima pembayaran ini. Tawaran tidak bisa diproses sekarang.');
    } else {
        if (owned(me, t.want_item) < t.want_qty) return fail(`❌ Kamu tidak punya *${t.want_item}* sebanyak ${t.want_qty}.`);
        const wantShop = items.getShopItem(t.want_item);
        if (wantShop) { const e = pasar.limitError(wantShop, owned(seller, t.want_item), t.want_qty); if (e) return fail(`❌ Penawar sudah mencapai batas kepemilikan item itu, tukar tidak bisa dilakukan.`); }
    }
    const ok = db.transaction(() => {
        if (q.setStatus.run('done', t.id).changes !== 1) return false;
        if (t.price != null) {
            if (!economy.subBalance(me, t.price)) throw new Error('saldo');
            economy.addBalance(seller, net);
        } else {
            stmts.removeItem.run(t.want_qty, me, t.want_item);
            stmts.addItem.run(seller, t.want_item, t.want_qty);
        }
        stmts.addItem.run(me, t.give_item, t.give_qty);
        return true;
    })();
    if (!ok) return fail('❌ Tawaran sudah tidak berlaku.');
    const tail = t.price != null ? `💸 ${mention(me)} membayar ${formatNumber(t.price)} koin\n💰 ${mention(seller)} menerima ${formatNumber(net)} koin (pajak ${FEE * 100}%)` : `🔄 ${mention(seller)} ⇄ ${mention(me)}`;
    await say(sock, msg, `✅ *TRANSAKSI BERHASIL* #${t.id}\n\n${describe(t)}\n${tail}`, [me, seller]);
}

async function cmdTolak(sock, msg, args) {
    const me = normalizeJid(who(msg));
    const p = pick(me, args[0], false);
    if (p.error) return say(sock, msg, p.error);
    if (!release(p.t, 'rejected')) return say(sock, msg, '❌ Tawaran sudah tidak berlaku.');
    await say(sock, msg, `🚫 ${mention(me)} menolak tawaran #${p.t.id}. Item dikembalikan ke ${mention(p.t.from_jid)}.`, [me, p.t.from_jid]);
}

async function cmdBatal(sock, msg, args) {
    const me = normalizeJid(who(msg));
    const p = pick(me, args[0], true);
    if (p.error) return say(sock, msg, p.error);
    if (!release(p.t, 'cancelled')) return say(sock, msg, '❌ Tawaran sudah tidak berlaku.');
    await say(sock, msg, `↩️ Tawaran #${p.t.id} dibatalkan. Item dikembalikan ke inventory-mu.`);
}

async function cmdTawaran(sock, msg) {
    const me = normalizeJid(who(msg));
    sweep();
    const now = Date.now();
    const inc = q.openFor.all(me), out = q.openFrom.all(me);
    if (!inc.length && !out.length) return say(sock, msg, '📭 Tidak ada tawaran aktif.\nMulai dengan *.jualke @user item jumlah harga* atau *.tukar @user item jml item jml*.');
    let txt = '🤝 *TAWARAN AKTIF*\n';
    if (inc.length) txt += `\n📥 *Untukmu*\n${inc.map((t) => `#${t.id} dari ${mention(t.from_jid)}: ${describe(t)} (${formatDuration(t.expires_at - now)})`).join('\n')}\n_Terima: .terima [id] • Tolak: .tolak [id]_\n`;
    if (out.length) txt += `\n📤 *Dari kamu*\n${out.map((t) => `#${t.id} ke ${mention(t.to_jid)}: ${describe(t)} (${formatDuration(t.expires_at - now)})`).join('\n')}\n_Batalkan: .batal [id]_`;
    await say(sock, msg, txt.trim(), [me, ...inc.map((t) => t.from_jid), ...out.map((t) => t.to_jid)]);
}

module.exports = { cmdJualKe, cmdTukar, cmdTerima, cmdTolak, cmdBatal, cmdTawaran, sweep, FEE, EXPIRE_MS, MAX_OPEN };
