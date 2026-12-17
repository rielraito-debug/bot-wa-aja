// Pajak transaksi ekonomi: seluruh pajak dikonversi menjadi aset kripto virtual treasury.
const { db } = require('./db');

const RATE = 0.06;
const SPLIT = 0.5;
db.exec(`
CREATE TABLE IF NOT EXISTS tax_treasury (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    collected INTEGER NOT NULL DEFAULT 0,
    krp_qty REAL NOT NULL DEFAULT 0,
    mem_qty REAL NOT NULL DEFAULT 0,
    krp_cost INTEGER NOT NULL DEFAULT 0,
    mem_cost INTEGER NOT NULL DEFAULT 0,
    transactions INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO tax_treasury (id) VALUES (1);
`);
const get = db.prepare('SELECT * FROM tax_treasury WHERE id=1');
const add = db.prepare(`UPDATE tax_treasury SET collected=collected+?, krp_qty=krp_qty+?, mem_qty=mem_qty+?, krp_cost=krp_cost+?, mem_cost=mem_cost+?, transactions=transactions+1 WHERE id=1`);
const prices = db.prepare('SELECT asset, price FROM trade_state WHERE asset IN ("KRP","MEM")');

function collect(gross) {
    const tax = Math.max(0, Math.floor(Number(gross) * RATE));
    if (!Number.isSafeInteger(tax) || tax <= 0) return 0;
    const splitKrp = Math.floor(tax * SPLIT);
    const splitMem = tax - splitKrp;
    const p = Object.fromEntries(prices.all().map((r) => [r.asset, r.price]));
    const krpPrice = Math.max(1, Number(p.KRP) || 2500000);
    const memPrice = Math.max(0.01, Number(p.MEM) || 120);
    add.run(tax, splitKrp / krpPrice, splitMem / memPrice, splitKrp, splitMem);
    return tax;
}

function summary() {
    const r = get.get();
    const p = Object.fromEntries(prices.all().map((x) => [x.asset, x.price]));
    const krpPrice = Math.max(1, Number(p.KRP) || 2500000);
    const memPrice = Math.max(0.01, Number(p.MEM) || 120);
    const krpValue = Math.round(r.krp_qty * krpPrice);
    const memValue = Math.round(r.mem_qty * memPrice);
    return { ...r, krpPrice, memPrice, krpValue, memValue, cryptoValue: krpValue + memValue };
}

module.exports = { RATE, collect, summary };
