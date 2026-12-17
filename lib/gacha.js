// Gacha: beli peti dengan koin, isinya item yang bisa dijual (.jual) atau dilelang (.lelang)
const { stmts, db } = require('./db');
const economy = require('./economy');
const items = require('./items');
const inflasi = require('./inflasi');
const { normalizeJid, formatNumber, jidToNumber } = require('./helpers');

const MAX_QTY = 10;

function roll(drops, rng = Math.random) {
    const totalW = drops.reduce((s, d) => s + d.weight, 0);
    let r = rng() * totalW;
    for (const d of drops) { r -= d.weight; if (r <= 0) return d; }
    return drops[drops.length - 1];
}

function menuText() {
    let txt = '🎁 *GACHA — PETI MISTERI*\n\n';
    for (const [key, c] of Object.entries(items.CRATES)) {
        const top = c.drops[c.drops.length - 1];
        txt += `${c.name} — *${formatNumber(inflasi.scale(c.price))}* koin\n   Hadiah terbesar: ${top.name} (${formatNumber(inflasi.scale(top.value))} koin)\n   Buka: *.gacha ${key}*\n`;
    }
    txt += `\nBuka banyak sekaligus: *.gacha [peti] [1-${MAX_QTY}]*\nItem masuk ke *.inventory*; jual dengan *.jual [item_id] [jumlah]* atau lelang lewat *.lelang*.\n_Isi peti acak — bisa untung, bisa buntung._`;
    return txt;
}

const openTx = db.transaction((jid, crate, qty, rng) => {
    const cost = inflasi.scale(crate.price) * qty; // harga peti ikut inflasi (nilai hadiah ikut, jadi RTP tetap)
    if (!economy.subBalance(jid, cost)) return null;
    const got = new Map();
    for (let i = 0; i < qty; i++) {
        const d = roll(crate.drops, rng);
        stmts.addItem.run(jid, d.id, 1);
        got.set(d.id, { drop: d, n: (got.get(d.id)?.n || 0) + 1 });
    }
    return { cost, got };
});

async function cmdGacha(sock, msg, args, ctx, botConfig, rng = Math.random) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const key = (args[0] || '').toLowerCase();
    const crate = items.CRATES[key];
    if (!crate) return sock.sendMessage(from, { text: menuText() });

    const qty = args[1] === undefined ? 1 : Number(args[1]);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY || !/^\d+$/.test(String(args[1] ?? '1'))) {
        return sock.sendMessage(from, { text: `❌ Jumlah buka harus 1–${MAX_QTY}.` });
    }
    const res = openTx(jid, crate, qty, rng);
    if (!res) return sock.sendMessage(from, { text: `❌ Saldo tidak cukup. ${qty}x ${crate.name} = ${formatNumber(inflasi.scale(crate.price) * qty)} koin.` });

    const list = [...res.got.values()].sort((a, b) => b.drop.value - a.drop.value);
    const value = list.reduce((s, x) => s + inflasi.scale(x.drop.value) * x.n, 0);
    const best = list[0].drop;
    const jackpot = best.value >= crate.price * 10; // perbandingan nilai dasar, tidak terpengaruh inflasi
    let txt = `${crate.name} ×${qty} dibuka oleh @${jidToNumber(jid)}\n\n`;
    for (const x of list) txt += `${items.TIERS[items.tierForValue(x.drop.value)].emoji} ${x.drop.name} ×${x.n} (\`${x.drop.id}\`) — ${formatNumber(inflasi.scale(x.drop.value))}\n`;
    txt += `\n💎 Total nilai: *${formatNumber(value)}* koin (modal ${formatNumber(res.cost)})`;
    txt += value >= res.cost ? `\n🟢 Untung ${formatNumber(value - res.cost)} (jika dijual)` : `\n🔴 Rugi ${formatNumber(res.cost - value)} (jika dijual)`;
    if (jackpot) txt = `🎉🎉 *JACKPOT!* 🎉🎉\n${txt}`;
    txt += `\n💳 Saldo: *${formatNumber(economy.getBalance(jid))}* koin`;
    await sock.sendMessage(from, { text: txt, mentions: [sender] });
}

module.exports = { cmdGacha, roll };
