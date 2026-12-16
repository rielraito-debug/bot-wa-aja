// Tes anti tag status. Jalankan: npm run test:antisw
const fs = require('fs'), os = require('os'), path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'antisw-test-')); process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const helpers = require('../lib/helpers');
const filters = require('../lib/filters');

const G = '1@g.us', U = '628111@s.whatsapp.net', ADM = '628222@s.whatsapp.net';
const sent = [], removed = [];
const sock = {
    sendMessage: async (to, c) => { sent.push(c); },
    groupParticipantsUpdate: async (g, ps, act) => { removed.push([ps, act]); },
    groupMetadata: async () => ({ participants: [{ id: U }, { id: ADM, admin: 'admin' }] }),
};
const mk = (who, message) => ({ key: { remoteJid: G, participant: who, id: 'X' + Math.random() }, message });
const sw2 = { groupStatusMessageV2: { message: { imageMessage: {} } } };
const sw3 = { videoMessage: { contextInfo: { isGroupStatus: true } } };
const sw = { groupStatusMentionMessage: { message: { protocolMessage: { type: 25 } } } };
(async () => {
    assert(helpers.isStatusMention(sw) && helpers.isStatusMention({ protocolMessage: { type: 25 } }) && helpers.isStatusMention({ statusMentionMessage: {} }));
    assert(helpers.isStatusMention(sw2) && helpers.isStatusMention(sw3) && helpers.isStatusMention({ groupStatusMessage: {} }), 'status yang dibuat di grup');
    assert(!helpers.isStatusMention({ videoMessage: { contextInfo: {} } }) && !helpers.isStatusMention({ conversation: 'halo' }) && !helpers.isStatusMention({ protocolMessage: { type: 0 } }));
    assert(helpers.isChatMessage({ protocolMessage: { type: 25 } }), 'tag status tidak boleh dianggap bukan chat');
    assert(!helpers.isChatMessage({ protocolMessage: { type: 0 } }));

    const cfg = { moderation: { maxWarnings: 3 } };
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), cfg), true);
    assert(sent.some((c) => c.delete), 'pesan dihapus');
    assert(sent.some((c) => c.text && /peringatan|warn|⚠/i.test(c.text)), 'ada peringatan: ' + JSON.stringify(sent.map((c) => c.text)));
    assert.strictEqual(removed.length, 0);
    await filters.checkMessage(sock, mk(U, sw), cfg); await filters.checkMessage(sock, mk(U, sw), cfg);
    assert(removed.length === 1 && removed[0][1] === 'remove', 'peringatan ketiga = dikeluarkan');
    sent.length = 0;
    sent.length = 0;
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw2), cfg), true, 'status grup dihapus');
    assert(sent.some((c) => c.delete));
    assert.strictEqual(await filters.checkMessage(sock, mk(ADM, sw), {}), false, 'admin dikecualikan');
    assert.strictEqual(await filters.checkMessage(sock, mk(ADM, sw2), {}), false);
    assert.strictEqual(await filters.checkMessage(sock, mk(U, { conversation: 'halo' }), {}), false, 'chat biasa aman');
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), { features: { moderation: false } }), false, 'ikut saklar moderasi');
    // bisa dimatikan per grup
    const toggle = { key: { remoteJid: G, participant: ADM }, message: { conversation: '.antisw off' } };
    await filters.cmdAntiSw(sock, toggle, ['off'], null, {});
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), {}), false);
    console.log('✅ Semua tes antisw lolos');
})().catch((e) => { console.error(e); process.exit(1); });
