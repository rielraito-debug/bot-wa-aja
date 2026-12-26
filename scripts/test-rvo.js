// Tes .rvo. Jalankan: npm run test:rvo
process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const rvo = require('../lib/rvo');
const out = []; let dl;
const sock = { sendMessage: async (to, c, o) => out.push([to, c, o]), downloadMediaMessage: async (m) => { dl = m; return Buffer.from('x'); } };
const reply = (q, id = 'S') => ({ key: { remoteJid: 'u@s.whatsapp.net', id: 'R' }, message: { extendedTextMessage: { text: '.rvo', contextInfo: { stanzaId: id, participant: 'u@s.whatsapp.net', quotedMessage: q } } } });
(async () => {
    // pesan masuk sekali-lihat dicatat; reply yang isinya kosong tetap bisa diunduh dari catatan
    const incoming = { key: { remoteJid: 'u@s.whatsapp.net', id: 'S' }, message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'cap', mediaKey: 'k', url: 'u' } } } } };
    assert.strictEqual(rvo.remember({ key: { id: 'N' }, message: { conversation: 'halo' } }), false, 'pesan biasa tidak dicatat');
    assert.strictEqual(rvo.remember(incoming), true);
    await rvo.cmdRvo(sock, reply({ viewOnceMessageV2: { message: { imageMessage: { jpegThumbnail: 'x' } } } }));
    assert.strictEqual(dl.message.imageMessage.mediaKey, 'k', 'memakai salinan asli yang dicatat');
    assert.deepStrictEqual(Object.keys(out[0][1]), ['image', 'caption']); assert.strictEqual(out[0][1].caption, 'cap');
    // video
    out.length = 0;
    rvo.remember({ key: { remoteJid: 'u@s.whatsapp.net', id: 'V' }, message: { viewOnceMessage: { message: { videoMessage: { caption: 'v' } } } } });
    await rvo.cmdRvo(sock, reply({ viewOnceMessage: { message: { videoMessage: {} } } }, 'V'));
    assert(out[0][1].video && out[0][1].caption === 'v');
    // tanpa catatan: bentuk reply bertanda viewOnce tanpa pembungkus tetap dicoba, gagal → pesan jelas
    out.length = 0;
    await rvo.cmdRvo({ ...sock, downloadMediaMessage: async () => { throw new Error('boom'); } }, reply({ imageMessage: { viewOnce: true } }, 'TIDAK-ADA'));
    assert.match(out[0][1].text, /Gagal[\s\S]*Kirim ulang media sekali lihat/);
    // bukan sekali-lihat
    out.length = 0;
    await rvo.cmdRvo(sock, reply({ imageMessage: {} }, 'Z'));
    assert.match(out[0][1].text, /sekali lihat/);
    // kedaluwarsa
    rvo.remember({ key: { remoteJid: 'a', id: 'OLD' }, message: { viewOnceMessageV2: { message: { imageMessage: {} } } } }, Date.now() - 25 * 60_000);
    assert(rvo._cache.has('OLD'));
    await rvo.cmdRvo(sock, reply({ imageMessage: {} }, 'Z')); // memicu pembersihan memakai waktu sekarang
    assert(!rvo._cache.has('OLD'), 'entri lama dibuang');
    console.log('✅ Semua tes rvo lolos');
})().catch((e) => { console.error(e); process.exit(1); });
