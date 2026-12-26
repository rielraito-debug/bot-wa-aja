// Tes: hidetag, pengingat berulang, notifikasi gempa, removebg. Jalankan: npm run test:fitur
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fitur-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const guard = require('../lib/guard');
const groupLock = require('../lib/groupLock');
const remind = require('../lib/remind');
const gempa = require('../lib/gempa');
const { cmdHideTag } = require('../lib/groupUtils');
const { cmdRemoveBg } = require('../lib/removebg');

const G = '120363000000@g.us';
const jid = (n) => `${n}@s.whatsapp.net`;
const ADMIN = '6281000000002';
const MEMBER = '6281000000003';
const CFG = { owner: { number: '6281000000001' } };
const out = [];
const sock = {
    user: { id: '6280000000000@s.whatsapp.net' },
    sendMessage: async (to, c) => { out.push({ to, ...c }); },
    groupMetadata: async () => ({ participants: [{ id: jid(ADMIN), admin: 'admin' }, { id: jid(MEMBER) }] }),
    downloadMediaMessage: async () => Buffer.from('x'),
};
const mk = (num, text, message) => ({ key: { remoteJid: G, participant: jid(num), id: 'X' }, message: message || { conversation: text } });
const last = () => out[out.length - 1];

(async () => {
    groupLock.isWhitelisted = () => true;

    await cmdHideTag(sock, mk(ADMIN, '.hidetag baris 1\nbaris 2'), [], {}, CFG);
    assert.strictEqual(last().text, 'baris 1\nbaris 2');
    assert.strictEqual(last().mentions.length, 2);
    await cmdHideTag(sock, mk(MEMBER, '.hidetag halo'), [], {}, CFG);
    assert.match(last().text, /admin/);

    // Sabtu 26 Des 2026 21:00 WITA
    const now = Date.parse('2026-12-26T13:00:00Z');
    assert.strictEqual(remind.nextTime('22:00', undefined, now), Date.parse('2026-12-26T14:00:00Z'));
    assert.strictEqual(remind.nextTime('07:00', undefined, now), Date.parse('2026-12-26T23:00:00Z'));
    assert.strictEqual(remind.nextTime('07:00', 1, now), Date.parse('2026-12-27T23:00:00Z'));
    assert.strictEqual(remind.nextTime('25:00', undefined, now), null);

    await remind.cmdRemind(sock, mk(MEMBER, ''), ['harian', '07:00', 'x'], {}, CFG);
    assert.match(last().text, /admin/);
    await remind.cmdRemind(sock, mk(ADMIN, ''), ['mingguan', 'senin', '07:00', 'upacara'], {}, CFG);
    assert.match(last().text, /tiap senin 07:00/);
    const row = () => db.prepare('SELECT * FROM reminders').get();
    const first = row().due_at;
    await remind.tick(sock, first + 3 * 7 * 86400_000 + 5000); // bot lama mati: kirim sekali saja
    assert.match(last().text, /upacara/);
    assert.strictEqual(row().due_at, first + 4 * 7 * 86400_000);
    await remind.cmdRemind(sock, mk(MEMBER, ''), ['del', String(row().id)], {}, CFG);
    assert.ok(row(), 'member biasa tidak boleh menghapus');
    await remind.cmdRemind(sock, mk(ADMIN, ''), ['del', String(row().id)], {}, CFG);
    assert.ok(!row());

    guard.setFlag(G, 'gempa', 'on');
    const data = { DateTime: new Date(now).toISOString(), Magnitude: '5.6', Tanggal: '26 Des 2026', Jam: '21:00:00 WITA', Wilayah: 'contoh', Kedalaman: '10 km' };
    out.length = 0;
    await gempa.tick(sock, now + 60_000, async () => data);
    await gempa.tick(sock, now + 180_000, async () => data);
    assert.strictEqual(out.length, 1, 'gempa yang sama hanya dikirim sekali');
    assert.match(last().text, /Sumber: BMKG/);
    await gempa.tick(sock, now + 180_000, async () => ({ ...data, DateTime: new Date(now + 1).toISOString(), Magnitude: '3.0' }));
    assert.strictEqual(out.length, 1);

    process.env.REMBG_PATH = '/tidak/ada/rembg';
    await cmdRemoveBg(sock, mk(MEMBER, '', { imageMessage: { caption: '.removebg' } }));
    assert.match(last().text, /belum terpasang/);

    console.log('✅ Semua tes fitur baru lolos');
})().catch((e) => { console.error(e); process.exit(1); });
