// Tes inventory per tingkat & jual massal. Jalankan: npm run test:jual
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jual-test-'));
const assert = require('assert');
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');
const items = require('../lib/items');
const minigame = require('../lib/minigame');

const out = []; const sock = { sendMessage: async (to, c) => { out.push(c.text); } };
const last = () => out[out.length - 1];
const jid = '5@s.whatsapp.net';
const msg = { key: { remoteJid: '1@g.us', participant: jid }, message: {} };
const give = (v) => { economy.ensureUser(jid); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jid); };
const bal = () => stmts.getEconomy.get(jid).balance;
const qty = (id) => stmts.getItem.get(jid, id)?.quantity || 0;
const metas = items.allItemMetas();
const pick = (tier, nonShop = true) => metas.find((i) => i.tier === tier && (!nonShop || !i.buyable));
const common = metas.find((i) => i.tier === 'common'),  epic = metas.find((i) => i.tier === 'epic' && !i.buyable && !/ikan/i.test(i.id)), mythic = metas.find((i) => i.tier === 'mythic' && !i.buyable && !/ikan/i.test(i.id));
const fish = metas.find((i) => !i.buyable && /ikan/i.test(i.id) && i.tier !== 'epic' && i.tier !== 'mythic');

(async () => {
    give(0);
    for (const [it, n] of [[common, 5], [epic, 2], [mythic, 1], [fish, 3]]) stmts.addItem.run(jid, it.id, n);

    // inventory dikelompokkan per tingkat + ringkasan + filter
    await minigame.cmdInventory(sock, msg, []);
    const inv = last();
    assert.ok(/UMUM/.test(inv) && /EPIK/.test(inv) && /MITOS/.test(inv), 'header per tingkat');
    assert.ok(inv.indexOf('MITOS') < inv.indexOf('EPIK') && inv.indexOf('EPIK') < inv.indexOf('UMUM'), 'urut dari langka ke umum');
    assert.ok(/Mitos 1/.test(inv) && /Epik 2/.test(inv), 'ringkasan jumlah per tingkat');
    await minigame.cmdInventory(sock, msg, ['epik']);
    assert.ok(/EPIK/.test(last()) && !/MITOS/.test(last()) && /terfilter/.test(last()));
    await minigame.cmdInventory(sock, msg, ['<=epik']);
    assert.ok(/EPIK/.test(last()) && /UMUM/.test(last()) && !/MITOS/.test(last()), '<= berarti tingkat itu dan di bawahnya');
    await minigame.cmdInventory(sock, msg, ['tidakada']);
    assert.ok(/Tidak ada item yang cocok/.test(last()));

    // jual all: pratinjau tidak mengubah apa pun
    const before = bal();
    await minigame.cmdSell(sock, msg, ['all', 'umum']);
    assert.ok(/PRATINJAU/.test(last()) && /\.jual all umum ya/.test(last()));
    assert.strictEqual(bal(), before); assert.strictEqual(qty(common.id), 5);
    // konfirmasi: hanya tingkat umum yang terjual
    const expected = require('../lib/pasar').sellPrice(items.getShopItem(common.id)) * 5 + (fish.tier === 'common' ? fish.value * 3 : 0);
    await minigame.cmdSell(sock, msg, ['all', 'umum', 'ya']);
    assert.ok(/JUAL MASSAL BERHASIL/.test(last()), last());
    assert.strictEqual(qty(common.id), 0); assert.strictEqual(qty(epic.id), 2); assert.strictEqual(qty(mythic.id), 1);
    assert.strictEqual(bal() - before, expected - Math.floor(expected * 0.06));
    // filter nama
    if (fish.tier === 'common') stmts.addItem.run(jid, fish.id, 3);
    await minigame.cmdSell(sock, msg, ['all', 'ikan', 'ya']);
    assert.strictEqual(qty(fish.id), 0); assert.strictEqual(qty(epic.id), 2);
    // jual all tanpa filter memperingatkan item langka dan butuh "ya"
    await minigame.cmdSell(sock, msg, ['semua']);
    assert.ok(/Legendaris\/Mitos/.test(last()) && /\.jual all ya/.test(last()));
    assert.strictEqual(qty(mythic.id), 1);
    // batas saldo
    give(MAX_BALANCE - 10);
    await minigame.cmdSell(sock, msg, ['all', 'ya']);
    assert.ok(/melebihi batas/.test(last()) && qty(mythic.id) === 1 && bal() === MAX_BALANCE - 10, 'ditolak tanpa mengubah apa pun');
    // jual semua
    give(0);
    await minigame.cmdSell(sock, msg, ['all', 'ya']);
    assert.ok(/JUAL MASSAL BERHASIL/.test(last()));
    assert.strictEqual(stmts.listInventory.all(jid).length, 0, 'inventory kosong');
    await minigame.cmdSell(sock, msg, ['all', 'ya']); assert.ok(/Tidak ada item yang cocok/.test(last()));
    // jual satuan tetap jalan
    stmts.addItem.run(jid, common.id, 2);
    await minigame.cmdSell(sock, msg, [common.id, '2']); assert.ok(/JUAL BERHASIL/.test(last()));
    console.log('✅ Semua tes jual massal lolos');
})().catch((e) => { console.error('❌ jual', e); process.exit(1); });
