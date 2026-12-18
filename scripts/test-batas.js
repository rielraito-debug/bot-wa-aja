// Tes batas saldo, harga item legendaris, dan .resetuang pada database sementara. Jalankan: npm run test:batas
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'batas-test-'));

const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const items = require('../lib/items');

const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;

const out = [];
const sock = {
    sendMessage: async (_to, c) => { out.push(c.text); },
    groupMetadata: async () => ({ participants: members }),
};
const last = () => out[out.length - 1];
const jidOf = (n) => `${n}@s.whatsapp.net`;
const mk = (num, group = '120363@g.us') => ({ key: { remoteJid: group, participant: jidOf(num) } });
const bal = (n) => { const r = stmts.getEconomy.get(jidOf(n)); return r ? r.balance : undefined; };
const setBal = (n, v) => { economy.ensureUser(jidOf(n)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jidOf(n)); };

// anggota grup: 1 & 2 biasa, 3 tercatat dengan ID tersembunyi (@lid) + nomor HP; 9 ada di luar grup
let members = [
    { id: jidOf(1) }, { id: jidOf(2) },
    { id: '8888@lid', phoneNumber: jidOf(3) },
];

(async () => {
    // 1. batas saldo: penambahan berhenti di MAX_BALANCE
    assert.strictEqual(MAX_BALANCE, 1_000_000_000);
    setBal(1, MAX_BALANCE - 100);
    economy.addBalance(jidOf(1), 1000);
    assert.strictEqual(bal(1), MAX_BALANCE, 'addBalance dipotong di batas');
    economy.addBalance(jidOf(1), 5_000_000);
    assert.strictEqual(bal(1), MAX_BALANCE, 'sudah di batas tidak bertambah');
    setBal(1, MAX_BALANCE - 5);
    stmts.setDaily.run(Date.now(), 1, 600, 600, jidOf(1));
    assert.strictEqual(bal(1), MAX_BALANCE, 'daily dipotong di batas');
    setBal(1, MAX_BALANCE - 5);
    stmts.setWork.run(Date.now(), 200, 200, jidOf(1));
    assert.strictEqual(bal(1), MAX_BALANCE, 'work dipotong di batas');
    // saldo yang sudah melewati batas (data lama) tidak dikurangi paksa
    setBal(1, 1_200_000_000);
    economy.addBalance(jidOf(1), 100);
    assert.strictEqual(bal(1), 1_200_000_000);
    // saldo minus tetap bertambah normal
    setBal(1, -500);
    economy.addBalance(jidOf(1), 200);
    assert.strictEqual(bal(1), -300);

    // 2. .balance menampilkan batas saldo
    await economy.cmdBalance(sock, mk(1));
    assert(last().includes('Batas saldo') && last().includes('1.000.000.000'), last());

    // 3. transfer ke penerima yang hampir penuh ditolak, uang pengirim tidak hilang
    setBal(1, 1_000_000); setBal(2, MAX_BALANCE - 100);
    const msg = mk(1); msg.message = { extendedTextMessage: { contextInfo: { mentionedJid: [jidOf(2)] } } };
    await economy.cmdTransfer(sock, msg, ['@2', '1000']);
    assert(last().includes('melewati batas') && last().includes('*100* koin'), last());
    assert.strictEqual(bal(1), 1_000_000); assert.strictEqual(bal(2), MAX_BALANCE - 100);
    await economy.cmdTransfer(sock, msg, ['@2', '100']);
    assert.strictEqual(bal(2), MAX_BALANCE); assert.strictEqual(bal(1), 1_000_000 - 100);

    // 4. harga item legendaris belasan juta, urutan tetap, tier tetap legendary
    const legend = items.SHOP_ITEMS.filter((i) => i.tier === 'legendary');
    assert(legend.length >= 3);
    for (const i of legend) assert(i.price >= 10_000_000 && i.price <= 19_999_999, `${i.id} ${i.price}`);
    assert(legend.every((i) => i.price <= MAX_BALANCE), 'harga legendaris harus terjangkau di bawah batas saldo');
    assert.strictEqual(items.getItemMeta('mobil_sedan').tier, 'legendary');
    // harga harus naik per tier: item termurah di tier atas > item termahal di tier bawah, dan semua terjangkau
    const order = Object.entries(items.TIERS).sort((a, b) => a[1].order - b[1].order).map(([k]) => k);
    for (let i = 1; i < order.length; i++) {
        const lo = Math.max(...items.SHOP_ITEMS.filter((x) => x.tier === order[i - 1]).map((x) => x.price));
        const hi = Math.min(...items.SHOP_ITEMS.filter((x) => x.tier === order[i]).map((x) => x.price));
        assert(hi > lo, `${order[i]} (${hi}) harus lebih mahal dari ${order[i - 1]} (${lo})`);
    }
    const mythic = items.SHOP_ITEMS.filter((x) => x.tier === 'mythic');
    assert(mythic.every((x) => x.price <= MAX_BALANCE), 'harga mitos harus bisa dicapai di bawah batas saldo');

    // 5. .resetuang: dua langkah, hanya anggota grup, inventory hanya dengan "semua"
    for (const n of [1, 2, 3, 9]) { setBal(n, 5000 + n); stmts.addItem.run(jidOf(n), 'taring_goblin', 2); }
    stmts.recordJudi.run({ jid: jidOf(1), win: 0, loss: 1, draw: 0, bet: 100, gain: 0, lost: 100, now: Date.now() });
    stmts.setCooldown.run(jidOf(1), 'work', Date.now() + 99999);
    const owner = mk(1);

    await economy.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset'), 'tanpa persiapan, "ya" ditolak');
    assert.strictEqual(bal(1), 5001);

    await economy.cmdResetUang(sock, owner, []);
    assert(last().includes('RESET EKONOMI GRUP') && last().includes('.resetuang ya'), last());
    assert.strictEqual(bal(1), 5001, 'belum ada yang berubah sebelum konfirmasi');
    // orang lain tidak bisa memakai konfirmasi milik owner
    await economy.cmdResetUang(sock, mk(2), ['ya']);
    assert(last().includes('Tidak ada reset'));
    await economy.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('DIRESET') && last().includes('3 akun'), last());
    for (const n of [1, 2, 3]) assert.strictEqual(bal(n), undefined, `anggota ${n} harus kembali ke awal`);
    assert.strictEqual(economy.getBalance(jidOf(1)), 0);
    assert.strictEqual(bal(9), 5009, 'orang di luar grup tidak tersentuh');
    assert.strictEqual(stmts.getJudiStats.get(jidOf(1)), undefined, 'rapor judi ikut dihapus');
    assert.strictEqual(stmts.getCooldown.get(jidOf(1), 'work'), undefined, 'cooldown work ikut dihapus');
    assert.strictEqual(stmts.getItem.get(jidOf(1), 'taring_goblin').quantity, 2, 'inventory aman pada mode biasa');
    // konfirmasi hanya sekali pakai
    await economy.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset'));

    // 6. mode "semua" juga mengosongkan inventory; konfirmasi kedaluwarsa setelah 60 detik
    setBal(2, 777);
    await economy.cmdResetUang(sock, owner, ['semua']);
    assert(last().includes('mengosongkan inventory'));
    offset += 61_000;
    await economy.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset'), 'kedaluwarsa');
    assert.strictEqual(bal(2), 777);
    await economy.cmdResetUang(sock, owner, ['semua']);
    await economy.cmdResetUang(sock, owner, ['ya']);
    assert(last().includes('Inventory dikosongkan'), last());
    assert.strictEqual(bal(2), undefined);
    for (const n of [1, 2, 3]) assert.strictEqual(stmts.getItem.get(jidOf(n), 'taring_goblin'), undefined, `inventory ${n} kosong`);
    assert.strictEqual(stmts.getItem.get(jidOf(9), 'taring_goblin').quantity, 2, 'inventory orang luar grup aman');

    // 7. .resetinv: konfirmasi dua langkah, satu orang atau satu grup, saldo tidak berubah
    for (const n of [1, 2, 3, 9]) { setBal(n, 4000 + n); stmts.addItem.run(jidOf(n), 'taring_goblin', 1); stmts.addItem.run(jidOf(n), 'kapak_orc', 3); }
    await economy.cmdResetInv(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset inventory'), 'tanpa persiapan ditolak');
    // satu orang
    const m2 = mk(1); m2.message = { extendedTextMessage: { contextInfo: { mentionedJid: [jidOf(2)] } } };
    await economy.cmdResetInv(sock, m2, ['@2']);
    assert(last().includes('RESET INVENTORY') && last().includes('@2'), last());
    assert(stmts.getItem.get(jidOf(2), 'kapak_orc'), 'belum berubah sebelum konfirmasi');
    await economy.cmdResetInv(sock, mk(2), ['ya']);
    assert(last().includes('Tidak ada reset inventory'), 'orang lain tidak bisa memakai konfirmasi owner');
    await economy.cmdResetInv(sock, owner, ['ya']);
    assert(last().includes('INVENTORY DIRESET') && last().includes('2 jenis item'), last());
    assert.strictEqual(stmts.getItem.get(jidOf(2), 'kapak_orc'), undefined);
    assert(stmts.getItem.get(jidOf(1), 'kapak_orc'), 'pemain lain tidak tersentuh');
    assert.strictEqual(bal(2), 4002, 'saldo tidak berubah');
    // satu grup
    await economy.cmdResetInv(sock, owner, []);
    assert(last().includes('semua anggota grup'), last());
    await economy.cmdResetInv(sock, owner, ['ya']);
    assert(last().includes('2 anggota grup'), last()); // 2 sudah kosong, tinggal 1 & 3
    for (const n of [1, 3]) assert.strictEqual(stmts.getItem.get(jidOf(n), 'kapak_orc'), undefined);
    assert(stmts.getItem.get(jidOf(9), 'kapak_orc'), 'orang di luar grup aman');
    assert.strictEqual(bal(1), 4001); assert.strictEqual(bal(3), 4003);
    await economy.cmdResetInv(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset inventory'), 'konfirmasi sekali pakai');
    await economy.cmdResetInv(sock, owner, []);
    offset += 61_000;
    await economy.cmdResetInv(sock, owner, ['ya']);
    assert(last().includes('Tidak ada reset inventory'), 'kedaluwarsa');
    await economy.cmdResetInv(sock, owner, ['bukanmention']);
    assert(last().includes('Format'));

    // 8. argumen salah
    await economy.cmdResetUang(sock, owner, ['hapus']);
    assert(last().includes('Format'));

    console.log('✅ Semua tes batas saldo, harga item, dan reset lolos');
})().catch((e) => { console.error(e); process.exit(1); });
