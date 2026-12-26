// Tes fitur tambahan: grup, media/dokumen, AI (tanpa memanggil layanan), dan informasi. Jalankan: npm run test:tambahan
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tambah-test-'));

const assert = require('assert');
const sharp = require('sharp');
const QRCode = require('qrcode');
const { PDFDocument } = require('pdf-lib');
const guard = require('../lib/guard');
const groupLock = require('../lib/groupLock');
require('../lib/pelanggaran');
const g = require('../lib/grupPlus');
const m = require('../lib/media');
const ai = require('../lib/aiPlus');
const info = require('../lib/info');
const { isPrivate, safeFetch } = require('../lib/net');

const G = '120363000000@g.us';
const jid = (n) => `${n}@s.whatsapp.net`;
const BOT = '6280000000000', ADMIN = '6281000000002', MEMBER = '6281000000003';
const CFG = { owner: { number: '6281000000001' }, features: { moderation: true }, moderation: { maxWarnings: 3 }, ai: {} };
const out = [], actions = [];
let file = null;
const sock = {
    user: { id: `${BOT}@s.whatsapp.net` },
    sendMessage: async (to, c) => { out.push({ to, ...c }); },
    groupMetadata: async () => ({ participants: [{ id: jid(ADMIN), admin: 'admin' }, { id: jid(BOT), admin: 'admin' }, { id: jid(MEMBER) }] }),
    groupParticipantsUpdate: async (gr, ps, act) => { actions.push([act, ps[0]]); return [{ status: '200' }]; },
    downloadMediaMessage: async () => file,
};
const mk = (num, message) => ({ key: { remoteJid: G, participant: jid(num), id: 'X' }, message: typeof message === 'string' ? { conversation: message } : message });
const quote = (text, quotedMessage) => ({ extendedTextMessage: { text, contextInfo: { stanzaId: 'Q', participant: jid(MEMBER), quotedMessage } } });
const ctx = { senderNorm: jid(MEMBER) };
const last = () => out[out.length - 1];
const run = (fn, num, message, args = []) => fn(sock, mk(num, message), args, ctx, CFG);

(async () => {
    groupLock.isWhitelisted = () => true;

    // ----- grup -----
    await run(g.cmdTagAdmin, MEMBER, '.tagadmin');
    assert.deepStrictEqual(last().mentions, [jid(ADMIN), jid(BOT)]);
    await run(g.cmdAntiStiker, MEMBER, '.antistiker on', ['on']);
    assert.match(last().text, /admin/);
    await run(g.cmdAntiStiker, ADMIN, '.antistiker on', ['on']);
    assert.strictEqual(await g.checkMessage(sock, mk(MEMBER, { stickerMessage: {} }), CFG), true);
    assert.strictEqual(await g.checkMessage(sock, mk(ADMIN, { stickerMessage: {} }), CFG), false, 'admin dikecualikan');
    assert.strictEqual(await g.checkMessage(sock, mk(MEMBER, 'halo'), CFG), false);

    await run(g.cmdBlacklist, ADMIN, '.blacklist add 081000000009', ['add', '081000000009']);
    actions.length = 0;
    assert.strictEqual(await g.onJoin(sock, G, jid('6281000000009'), null, CFG), true);
    assert.strictEqual(await g.onJoin(sock, G, jid('15550001111'), null, CFG), false);
    guard.setFlag(G, 'antiluar', 'on');
    assert.strictEqual(await g.onJoin(sock, G, jid('15550001111'), null, CFG), true);
    assert.strictEqual(await g.onJoin(sock, G, '999999@lid', null, CFG), false, 'nomor tidak diketahui jangan ditebak');
    assert.strictEqual(actions.length, 2);
    assert.match(g.report(G).text, /Member aktif: 2/);

    await run(g.cmdSetUltah, MEMBER, '.setultah 31-02', ['31-02']);
    assert.match(last().text, /Format/);
    await run(g.cmdSetUltah, MEMBER, '.setultah 26-12', ['26-12']);
    out.length = 0;
    const pagi = Date.parse('2026-12-25T23:30:00Z'); // 26 Des 07:30 WITA
    await g.tick(sock, pagi);
    await g.tick(sock, pagi + 60_000);
    assert.strictEqual(out.length, 1);
    assert.match(last().text, /Selamat ulang tahun/);

    // ----- media -----
    const png = await sharp({ create: { width: 640, height: 360, channels: 3, background: '#3a7' } }).png().toBuffer();
    file = png;
    const img = quote('.x', { imageMessage: { mimetype: 'image/png' } });
    await run(m.cmdResize, MEMBER, img, ['100x50']);
    assert.strictEqual((await sharp(last().image).metadata()).width, 100);
    await run(m.cmdCrop, MEMBER, img, ['1:1']);
    assert.strictEqual((await sharp(last().image).metadata()).width, 360);
    await run(m.cmdKompres, MEMBER, img, []);
    assert.strictEqual(last().mimetype, 'image/jpeg');

    const sticker = await m.memeSticker(png, 'atas', 'bawah');
    const tagged = await m.addStickerInfo(sticker, 'Pack Saya', 'Aku');
    const meta = await sharp(tagged).metadata();
    assert.strictEqual(meta.width, 512);
    assert.ok(tagged.includes('Pack Saya') && tagged.readUInt32LE(4) === tagged.length - 8);

    await run(m.cmdTopdf, MEMBER, img);
    const one = last().document;
    assert.strictEqual((await PDFDocument.load(one)).getPageCount(), 1);
    const long = Buffer.from(await m.textToPdf('baris 🎉\n'.repeat(100)));
    assert.strictEqual((await PDFDocument.load(long)).getPageCount(), 3);
    const pdfMsg = (t) => quote(t, { documentMessage: { mimetype: 'application/pdf' } });
    file = one;
    await run(m.cmdGabungPdf, MEMBER, pdfMsg('.gabungpdf'));
    file = long;
    await run(m.cmdGabungPdf, MEMBER, pdfMsg('.gabungpdf'));
    await run(m.cmdGabungPdf, MEMBER, '.gabungpdf jadi', ['jadi']);
    assert.strictEqual((await PDFDocument.load(last().document)).getPageCount(), 4);
    await run(m.cmdPisahPdf, MEMBER, pdfMsg('.pisahpdf 2-3'), ['2-3']);
    assert.strictEqual((await PDFDocument.load(last().document)).getPageCount(), 2);
    assert.strictEqual(m.pageList('5', 3), null);

    const wav = path.join(process.env.BOT_DATA_DIR, 't.wav');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=duration=4', wav]);
    file = fs.readFileSync(wav);
    const aud = quote('.x', { audioMessage: { mimetype: 'audio/wav' } });
    for (const [fn, args] of [[m.cmdTomp3, []], [m.cmdPotong, ['0:01', '0:02']], [m.cmdCepat, []], [m.cmdLambat, []]]) {
        await run(fn, MEMBER, aud, args);
        assert.strictEqual(last().mimetype, 'audio/mpeg', last().text);
    }

    assert.strictEqual(await m.readQr(await QRCode.toBuffer('https://contoh.id/halo', { width: 400 })), 'https://contoh.id/halo');
    assert.ok(isPrivate('127.0.0.1') && isPrivate('192.168.1.1') && isPrivate('::ffff:10.0.0.1') && !isPrivate('8.8.8.8'));
    await assert.rejects(safeFetch('http://127.0.0.1:3000/'), /lokal/);

    // ----- AI & info -----
    await run(ai.cmdKarakter, MEMBER, '.karakter galak');
    assert.match(last().text, /admin/);
    await run(ai.cmdKarakter, ADMIN, '.karakter kucing ramah');
    assert.strictEqual(guard.getFlag(G, 'karakter'), 'kucing ramah');
    const replyBot = { extendedTextMessage: { text: 'halo', contextInfo: { participant: jid(BOT), quotedMessage: { conversation: 'hai' } } } };
    assert.strictEqual(await ai.onReply(sock, mk(MEMBER, replyBot), 'halo', CFG, jid(MEMBER)), false, 'bawaan mati');
    guard.setFlag(G, 'aireply', 'on');
    assert.strictEqual(await ai.onReply(sock, mk(MEMBER, replyBot), 'halo', CFG, jid(MEMBER)), true);
    assert.match(last().text, /API key/);
    assert.strictEqual(ai.htmlToText('<script>x()</script><p>Halo&nbsp;dunia</p>'), 'Halo dunia');
    assert.deepStrictEqual(info.parseRss('<item><title><![CDATA[Judul]]></title><link>https://a.id/1</link></item>'), [{ title: 'Judul', link: 'https://a.id/1' }]);
    guard.setFlag(G, 'azan', 'Samarinda');
    out.length = 0;
    const jadwal = async () => ({ meta: { timezone: 'Asia/Makassar' }, timings: { Fajr: '04:50', Dhuhr: '12:15', Asr: '15:40', Maghrib: '18:20', Isha: '19:35' } });
    await info.azanTick(sock, Date.parse('2026-12-26T10:21:00Z'), jadwal);
    await info.azanTick(sock, Date.parse('2026-12-26T10:22:00Z'), jadwal);
    assert.strictEqual(out.length, 1);
    assert.match(last().text, /Maghrib/);

    console.log('✅ Semua tes fitur tambahan lolos');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
