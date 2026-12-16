// Tes jual-beli & tukar antar pemain. Jalankan: npm run test:trade
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'trade-test-'));
const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const items = require('../lib/items');
const trade = require('../lib/trade');

const out = []; const sock = { user: { id: '9@s.whatsapp.net' }, sendMessage: async (to, c) => { out.push(c.text); } };
const last = () => out[out.length - 1];
const G = '1@g.us'; const jid = (n) => `${n}@s.whatsapp.net`;
const m = (n, target) => ({ key: { remoteJid: G, participant: jid(n) }, message: { extendedTextMessage: { text: '', contextInfo: { mentionedJid: target ? [jid(target)] : [] } } } });
const give = (n, v) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jid(n)); };
const owned = (n, id) => stmts.getItem.get(jid(n), id)?.quantity || 0;
const bal = (n) => stmts.getEconomy.get(jid(n)).balance;
const common = items.SHOP_ITEMS.filter((i) => i.tier === 'common');
const mythic = items.SHOP_ITEMS.filter((i) => i.tier === 'mythic');
const A = common[0].id, B = common[1].id;

(async () => {
    give(1, 0); give(2, 10_000); give(3, 0);
    stmts.addItem.run(jid(1), A, 5); stmts.addItem.run(jid(2), B, 5);

    // --- jual dengan koin ---
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '2', '1000']);
    assert.ok(/TAWARAN JUAL/.test(last()), last());
    assert.strictEqual(owned(1, A), 3, 'item ditahan (escrow)');
    await trade.cmdTerima(sock, m(3), []); assert.ok(/Tidak ada tawaran/.test(last()), 'orang lain tak bisa menerima');
    await trade.cmdTerima(sock, m(2), []);
    assert.ok(/TRANSAKSI BERHASIL/.test(last()), last());
    assert.strictEqual(owned(2, A), 2); assert.strictEqual(bal(2), 9_000);
    assert.strictEqual(bal(1), 970, 'penjual dapat 1000 - pajak 3%');
    await trade.cmdTerima(sock, m(2), ['1']); assert.ok(/tidak ditemukan|sudah selesai/.test(last()), 'tidak bisa diterima dua kali');

    // saldo kurang
    give(3, 100);
    await trade.cmdJualKe(sock, m(1, 3), ['@3', A, '1', '5000']);
    await trade.cmdTerima(sock, m(3), []);
    assert.ok(/Saldo tidak cukup/.test(last()) && owned(3, A) === 0, last());
    await trade.cmdTolak(sock, m(3), []); assert.ok(/menolak/.test(last()));
    assert.strictEqual(owned(1, A), 3, 'item kembali saat ditolak');

    // batal & batas tawaran aktif
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '10']);
    await trade.cmdBatal(sock, m(1), []); assert.ok(/dibatalkan/.test(last())); assert.strictEqual(owned(1, A), 3);
    for (let i = 0; i < 3; i++) await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '10']);
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '10']);
    assert.ok(/tawaran aktif/.test(last()), 'maks 3 tawaran aktif');
    await trade.cmdTawaran(sock, m(2)); assert.ok(/Untukmu/.test(last()));
    await trade.cmdTawaran(sock, m(1)); assert.ok(/Dari kamu/.test(last()));
    for (let i = 0; i < 3; i++) await trade.cmdBatal(sock, m(1), []);
    assert.strictEqual(owned(1, A), 3);

    // validasi
    await trade.cmdJualKe(sock, m(1, 1), ['@1', A, '1', '10']); assert.ok(/diri sendiri/.test(last()));
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '99', '10']); assert.ok(/tidak punya/.test(last()));
    await trade.cmdJualKe(sock, m(1, 2), ['@2', 'tidak_ada', '1', '10']); assert.ok(/tidak dikenal/.test(last()));
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '-5']); assert.ok(/Harga harus/.test(last()));
    await trade.cmdJualKe(sock, m(1), ['@2', A, '1', '10']); assert.ok(/Sebutkan pemain|mention/.test(last()));

    // --- tukar item ---
    await trade.cmdTukar(sock, m(1, 2), ['@2', A, '2', B, '3']);
    assert.ok(/TAWARAN TUKAR/.test(last()), last());
    await trade.cmdTerima(sock, m(2), []);
    assert.ok(/TRANSAKSI BERHASIL/.test(last()), last());
    assert.strictEqual(owned(1, A), 1); assert.strictEqual(owned(1, B), 3);
    assert.strictEqual(owned(2, A), 4); assert.strictEqual(owned(2, B), 2);
    // lawan tidak punya item yang diminta
    await trade.cmdTukar(sock, m(1, 3), ['@3', A, '1', B, '1']);
    await trade.cmdTerima(sock, m(3), []); assert.ok(/tidak punya/.test(last()));
    await trade.cmdBatal(sock, m(1), []);

    // --- batas kepemilikan item shop berlaku juga di sini ---
    stmts.addItem.run(jid(1), mythic[0].id, 1); stmts.addItem.run(jid(2), mythic[0].id, 1);
    give(2, 1_000_000);
    await trade.cmdJualKe(sock, m(1, 2), ['@2', mythic[0].id, '1', '100']);
    await trade.cmdTerima(sock, m(2), []);
    assert.ok(/maksimal boleh dimiliki/.test(last()) && owned(2, mythic[0].id) === 1, 'penerima sudah punya 1 mythic: ditolak');
    await trade.cmdTolak(sock, m(2), []);
    assert.strictEqual(owned(1, mythic[0].id), 1);

    // --- kedaluwarsa mengembalikan item ---
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '10']);
    assert.strictEqual(owned(1, A), 0);
    const exp = trade.sweep(Date.now() + trade.EXPIRE_MS + 1000);
    assert.strictEqual(exp.length, 1); assert.strictEqual(owned(1, A), 1, 'item kembali setelah kedaluwarsa');
    await trade.cmdTerima(sock, m(2), []); assert.ok(/Tidak ada tawaran/.test(last()));

    // saldo penjual hampir penuh → pembayaran ditolak, tidak ada yang berubah
    give(1, MAX_BALANCE); give(2, 1_000_000);
    await trade.cmdJualKe(sock, m(1, 2), ['@2', A, '1', '100000']);
    await trade.cmdTerima(sock, m(2), []); assert.ok(/terlalu penuh/.test(last()) && bal(2) === 1_000_000);
    await trade.cmdBatal(sock, m(1), []);
    console.log('✅ Semua tes trade lolos');
})().catch((e) => { console.error('❌ trade', e); process.exit(1); });
