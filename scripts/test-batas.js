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
    assert.strictEqual(MAX_BALANCE, 50_000_000);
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
    setBal(1, 80_000_000);
    economy.addBalance(jidOf(1), 100);
    assert.strictEqual(bal(1), 80_000_000);
    // saldo minus tetap bertambah normal
    setBal(1, -500);
    economy.addBalance(jidOf(1), 200);
    assert.strictEqual(bal(1), -300);

    // 2. .balance menampilkan batas saldo
    await economy.cmdBalance(sock, mk(1));
    assert(last().includes('Batas saldo') && last().includes('50.000.000'), last());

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

    // 7. argumen salah
    await economy.cmdResetUang(sock, owner, ['hapus']);
    assert(last().includes('Format'));

    console.log('✅ Semua tes batas saldo, harga legendaris, dan reset lolos');
})().catch((e) => { console.error(e); process.exit(1); });
