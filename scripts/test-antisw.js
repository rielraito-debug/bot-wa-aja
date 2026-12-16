// Tes anti tag status. Jalankan: npm run test:antisw
const fs = require('fs'), os = require('os'), path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'antisw-test-')); process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const helpers = require('../lib/helpers');
const filters = require('../lib/filters');

const G = '1@g.us', U = '628111@s.whatsapp.net', ADM = '628222@s.whatsapp.net';
const sent = [];
const sock = {
    sendMessage: async (to, c) => { sent.push(c); },
    groupMetadata: async () => ({ participants: [{ id: U }, { id: ADM, admin: 'admin' }] }),
};
const mk = (who, message) => ({ key: { remoteJid: G, participant: who, id: 'X' + Math.random() }, message });
const sw = { groupStatusMentionMessage: { message: { protocolMessage: { type: 25 } } } };
(async () => {
    assert(helpers.isStatusMention(sw) && helpers.isStatusMention({ protocolMessage: { type: 25 } }) && helpers.isStatusMention({ statusMentionMessage: {} }));
    assert(!helpers.isStatusMention({ conversation: 'halo' }) && !helpers.isStatusMention({ protocolMessage: { type: 0 } }));
    assert(helpers.isChatMessage({ protocolMessage: { type: 25 } }), 'tag status tidak boleh dianggap bukan chat');
    assert(!helpers.isChatMessage({ protocolMessage: { type: 0 } }));

    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), {}), true);
    assert(sent.some((c) => c.delete) && sent.some((c) => c.text?.includes('menandai grup')), 'dihapus + pemberitahuan');
    sent.length = 0;
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), {}), true);
    assert(sent.length === 1 && sent[0].delete, 'pemberitahuan tidak diulang dalam 30 detik, tapi tetap dihapus');
    sent.length = 0;
    assert.strictEqual(await filters.checkMessage(sock, mk(ADM, sw), {}), false, 'admin dikecualikan');
    assert.strictEqual(await filters.checkMessage(sock, mk(U, { conversation: 'halo' }), {}), false, 'chat biasa aman');
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), { features: { moderation: false } }), false, 'ikut saklar moderasi');
    // bisa dimatikan per grup
    const toggle = { key: { remoteJid: G, participant: ADM }, message: { conversation: '.antisw off' } };
    await filters.cmdAntiSw(sock, toggle, ['off'], null, {});
    assert.strictEqual(await filters.checkMessage(sock, mk(U, sw), {}), false);
    console.log('✅ Semua tes antisw lolos');
})().catch((e) => { console.error(e); process.exit(1); });
