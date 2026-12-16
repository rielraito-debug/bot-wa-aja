// Tes fitur: restore, broadcast/ban, verifikasi, mute, anti-delete, rules, kickinactive, jadwal grup,
// rangkum, ocr/tts/qr/jadwalsholat, note/todo, polling/absen, dan menu ekonomi/game. Jalankan: npm run test:tools
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tools-test-'));
process.env.BOT_DATA_DIR = DATA;

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const restore = require('../lib/restore');
const restoreBoot = require('../lib/restoreBoot');
const ownerTools = require('../lib/ownerTools');
const guard = require('../lib/guard');
const groupAdmin = require('../lib/groupAdmin');
const rangkum = require('../lib/rangkum');
const tools = require('../lib/tools');
const notes = require('../lib/notes');
const polling = require('../lib/polling');
const menu = require('../lib/menu');
const { COMMANDS, CATEGORIES } = require('../lib/commandCatalog');
const { backupNow } = (() => { try { return require('../lib/backup'); } catch { return {}; } })();

const OWNER = '6281000000001';
const CFG = { owner: { number: OWNER }, ai: { provider: 'gemini', apiKey: 'x' }, bot: { prefix: '.', name: 'Test' } };
const G = '120363000000@g.us';
const jid = (n) => `${n}@s.whatsapp.net`;
const GROUP_ADMIN = '6281000000002';

const out = [];
const meta = {
    participants: [
        { id: jid(OWNER), admin: 'superadmin' },
        { id: jid(GROUP_ADMIN), admin: 'admin' },
        { id: jid('6281000000003') }, { id: jid('6281000000004') }, { id: jid('6281000000005') },
        { id: jid('6280000000000'), admin: 'admin' }, // bot
    ],
};
const calls = { kick: [], setting: [] };
const mkSock = (over = {}) => ({
    user: { id: '6280000000000:1@s.whatsapp.net' },
    sendMessage: async (to, c) => { out.push({ to, ...c }); },
    groupMetadata: async () => meta,
    groupParticipantsUpdate: async (g, ps, act) => { calls.kick.push({ g, ps, act }); return ps.map(() => ({ status: '200' })); },
    groupSettingUpdate: async (g, s) => { calls.setting.push({ g, s }); },
    downloadMediaMessage: async () => Buffer.from('x'),
    ...over,
});
const sock = mkSock();
const last = () => out[out.length - 1]?.text || '';
const clear = () => { out.length = 0; };
const mk = (num, text = '', extra = {}) => ({ key: { remoteJid: G, participant: jid(num), id: `ID${Math.random()}` }, message: { conversation: text, ...extra }, pushName: `U${num}` });
const mention = (num, extra = {}) => ({ extendedTextMessage: { text: '', contextInfo: { mentionedJid: [jid(num)], ...extra } } });
const bd = (text, extra) => ({ key: { remoteJid: G, participant: jid('6281000000003') }, message: { conversation: text, ...extra } });

(async () => {
    // ===== 1. Restore: validasi + penerapan saat boot =====
    const good = fs.readFileSync(path.join(DATA, 'bot.db'));
    db.pragma('wal_checkpoint(TRUNCATE)');
    const snapshot = fs.readFileSync(path.join(DATA, 'bot.db'));
    assert.ok(restore.validateBackup(snapshot).ok, 'database sendiri harus valid');
    assert.ok(restore.validateBackup(zlib.gzipSync(snapshot)).ok, 'file .gz harus valid');
    assert.match(restore.validateBackup(Buffer.from('bukan database apa-apa'.repeat(20))).error, /SQLite/);
    assert.match(restore.validateBackup(Buffer.from([0x1f, 0x8b, 1, 2, 3])).error, /gzip/);
    const Database = require('better-sqlite3');
    const alien = path.join(os.tmpdir(), `alien-${Date.now()}.db`);
    const a = new Database(alien); a.exec('CREATE TABLE foo(x)'); a.close();
    assert.match(restore.validateBackup(fs.readFileSync(alien)).error, /tabel tidak ada/);

    // alur perintah: file di-reply -> validasi -> .restore ya -> exit dipanggil
    stmts.createEconomy.run(jid('6281999'));
    db.prepare('UPDATE economy SET balance=777 WHERE user_jid=?').run(jid('6281999'));
    db.pragma('wal_checkpoint(TRUNCATE)');
    const withData = zlib.gzipSync(fs.readFileSync(path.join(DATA, 'bot.db')));
    const dlSock = mkSock({ downloadMediaMessage: async () => withData });
    const docMsg = mk(OWNER, '.restore', { documentMessage: { fileLength: withData.length, mimetype: 'application/gzip' } });
    clear(); await restore.cmdRestore(dlSock, docMsg, [], {}, CFG);
    assert.match(last(), /File backup valid/);
    assert.ok(fs.existsSync(restore.STAGED));
    let exited = 0;
    await restore.cmdRestore(dlSock, mk(OWNER, '.restore ya'), ['ya'], {}, CFG, { exit: () => { exited++; }, delay: 0 });
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(exited, 1, 'bot harus restart setelah konfirmasi');
    assert.ok(fs.existsSync(restore.PENDING) && !fs.existsSync(restore.STAGED));
    clear(); await restore.cmdRestore(dlSock, mk(OWNER, '.restore ya'), ['ya'], {}, CFG);
    assert.match(last(), /Tidak ada restore/, 'konfirmasi kedua ditolak');
    // file korup ditolak dan data tidak berubah
    const badSock = mkSock({ downloadMediaMessage: async () => Buffer.from('sampah'.repeat(100)) });
    clear(); await restore.cmdRestore(badSock, docMsg, [], {}, CFG);
    assert.match(last(), /ditolak/);
    assert.ok(!fs.existsSync(restore.STAGED));
    // tanpa file: bantuan
    clear(); await restore.cmdRestore(sock, mk(OWNER, '.restore'), [], {}, CFG);
    assert.match(last(), /RESTORE DATABASE/);

    // penerapan saat boot pada folder terpisah: data lama disimpan, wal/shm dibuang
    const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-'));
    fs.writeFileSync(path.join(d2, 'bot.db'), 'LAMA'); fs.writeFileSync(path.join(d2, 'bot.db-wal'), 'w'); fs.writeFileSync(path.join(d2, 'bot.db-shm'), 's');
    fs.writeFileSync(path.join(d2, 'restore.pending'), 'BARU');
    const r = restoreBoot.applyPendingRestore(d2);
    assert.strictEqual(fs.readFileSync(path.join(d2, 'bot.db'), 'utf8'), 'BARU');
    assert.ok(!fs.existsSync(path.join(d2, 'bot.db-wal')) && !fs.existsSync(path.join(d2, 'bot.db-shm')));
    assert.strictEqual(fs.readFileSync(r.kept, 'utf8'), 'LAMA');
    assert.strictEqual(restoreBoot.applyPendingRestore(d2), null, 'tanpa pending tidak melakukan apa-apa');
    fs.unlinkSync(restore.PENDING); // jangan sampai terbaca proses lain

    // ===== 2. Broadcast, ban =====
    stmts.addAllowedGroup.run(G, 'Grup A', 'owner', Date.now(), null);
    stmts.addAllowedGroup.run('120363111@g.us', 'Grup B', 'owner', Date.now(), null);
    clear(); await ownerTools.cmdBroadcast(sock, mk(OWNER), [], {}, CFG);
    assert.match(last(), /Format/);
    clear(); await ownerTools.cmdBroadcast(sock, mk(OWNER), ['rapat', 'jam', '8'], {}, CFG, { gap: 0 });
    assert.strictEqual(out.filter((o) => /PENGUMUMAN/.test(o.text || '')).length, 2, 'terkirim ke 2 grup');
    assert.match(last(), /2\* terkirim/);
    const failSock = mkSock({ sendMessage: async (to, c) => { if (to === '120363111@g.us') throw new Error('x'); out.push({ to, ...c }); } });
    clear(); await ownerTools.cmdBroadcast(failSock, mk(OWNER), ['tes'], {}, CFG, { gap: 0 });
    assert.match(last(), /1\* terkirim, \*1\* gagal/);

    clear(); await ownerTools.cmdBan(sock, mk(OWNER, '', mention('6281000000003')), ['@x', 'spam'], {}, CFG);
    assert.ok(stmts.getBlack.get(jid('6281000000003')));
    assert.match(last(), /diblokir/);
    clear(); await ownerTools.cmdBan(sock, mk(OWNER, '', mention(OWNER)), [], {}, CFG);
    assert.match(last(), /tidak bisa diblokir/);
    clear(); await ownerTools.cmdBanList(sock, mk(OWNER));
    assert.match(last(), /DAFTAR BLOKIR\* \(1\)/);
    await ownerTools.cmdUnban(sock, mk(OWNER, '', mention('6281000000003')), [], {}, CFG);
    assert.ok(!stmts.getBlack.get(jid('6281000000003')));
    clear(); await ownerTools.cmdBanList(sock, mk(OWNER));
    assert.match(last(), /Tidak ada/);

    // ===== 3. Verifikasi member baru =====
    const NEW = '6281555000001';
    clear(); await guard.cmdVerifikasi(sock, mk('6281000000003'), ['on'], {}, CFG);
    assert.match(last(), /harus admin/, 'member biasa ditolak');
    await guard.cmdVerifikasi(sock, mk(GROUP_ADMIN), ['on'], {}, CFG);
    assert.strictEqual(guard.getFlag(G, 'verify'), 'on');
    clear(); assert.strictEqual(await guard.onJoin(sock, G, jid(NEW), () => 0.5), true);
    const code = (last().match(/\*(\d{4})\*/) || [])[1];
    assert.ok(code, 'kode 4 digit dikirim');
    assert.strictEqual(await guard.checkVerify(sock, mk(NEW, '0000'), '0000'), false, 'kode salah diabaikan');
    assert.strictEqual(await guard.checkVerify(sock, mk(NEW, code), code), true);
    assert.match(last(), /berhasil verifikasi/);
    assert.strictEqual(await guard.checkVerify(sock, mk(NEW, code), code), false, 'sudah terverifikasi');
    // tidak verifikasi sampai waktunya -> dikeluarkan
    await guard.onJoin(sock, G, jid(NEW), () => 0.1);
    calls.kick.length = 0;
    await guard.sweepVerify(sock, Date.now() + 1000); // belum kedaluwarsa
    assert.strictEqual(calls.kick.length, 0);
    await guard.sweepVerify(sock, Date.now() + guard.VERIFY_MS + 1000);
    assert.strictEqual(calls.kick.length, 1);
    assert.deepStrictEqual(calls.kick[0].ps, [jid(NEW)]);
    assert.match(last(), /dikeluarkan karena tidak verifikasi/);
    // bot bukan admin: tidak kick, hanya memberi tahu
    const noAdminSock = mkSock({ groupMetadata: async () => ({ participants: [{ id: jid(OWNER), admin: 'admin' }, { id: jid('6280000000000') }] }) });
    await guard.onJoin(sock, G, jid(NEW));
    calls.kick.length = 0;
    await guard.sweepVerify(noAdminSock, Date.now() + guard.VERIFY_MS + 1000);
    assert.strictEqual(calls.kick.length, 0);
    // keluar sebelum verifikasi: baris dibersihkan
    await guard.onJoin(sock, G, jid(NEW)); guard.onLeave(G, jid(NEW));
    assert.strictEqual(db.prepare('SELECT COUNT(*) c FROM verify_pending').get().c, 0);
    // mati: tidak membuat kode
    await guard.cmdVerifikasi(sock, mk(GROUP_ADMIN), ['off'], {}, CFG);
    assert.strictEqual(await guard.onJoin(sock, G, jid(NEW)), false);

    // ===== 4. Mute =====
    const T = '6281000000004';
    clear(); await guard.cmdMute(sock, mk(GROUP_ADMIN, '', mention(T)), ['@x', '30'], {}, CFG);
    assert.match(last(), /di-mute \*30 menit\*/);
    assert.strictEqual(guard.isMuted(G, jid(T)), true);
    assert.strictEqual(guard.isMuted(G, jid('6281000000005')), false);
    assert.strictEqual(guard.isMuted(G, jid(T), Date.now() + 31 * 60_000), false, 'mute berakhir sendiri');
    await guard.cmdMute(sock, mk(GROUP_ADMIN, '', mention(T)), ['99999'], {}, CFG);
    const until = db.prepare('SELECT until FROM mutes WHERE user_jid=?').get(jid(T)).until;
    assert.ok(until - Date.now() <= 24 * 60 * 60_000 + 1000, 'maks 24 jam');
    clear(); await guard.cmdMute(sock, mk(GROUP_ADMIN, '', mention(GROUP_ADMIN)), [], {}, CFG);
    assert.match(last(), /tidak bisa di-mute/);
    clear(); await guard.cmdMute(sock, mk(GROUP_ADMIN, '', mention(OWNER)), [], {}, CFG);
    assert.match(last(), /tidak bisa di-mute/);
    await guard.cmdUnmute(sock, mk(GROUP_ADMIN, '', mention(T)), [], {}, CFG);
    assert.strictEqual(guard.isMuted(G, jid(T)), false);
    clear(); await guard.cmdMute(sock, mk('6281000000005', '', mention(T)), [], {}, CFG);
    assert.match(last(), /harus admin/);

    // ===== 5. Anti-delete =====
    await guard.cmdAntiDelete(sock, mk(GROUP_ADMIN), ['on'], {}, CFG);
    const orig = mk('6281000000003', 'rahasia banget'); orig.key.id = 'MSG1';
    guard.remember(orig, 'rahasia banget');
    const revoke = (id, by = '6281000000003', fromMe = false) => ({ key: { remoteJid: G, participant: jid(by), fromMe }, message: { protocolMessage: { type: 0, key: { id } } } });
    clear(); assert.strictEqual(await guard.onRevoke(sock, revoke('MSG1')), true);
    assert.match(last(), /Pesan dihapus[\s\S]*rahasia banget/);
    clear(); await guard.onRevoke(sock, revoke('MSG1'));
    assert.strictEqual(out.length, 0, 'tidak diposting dua kali');
    const m2 = mk('6281000000003', 'oops'); m2.key.id = 'MSG2'; guard.remember(m2, 'oops');
    clear(); await guard.onRevoke(sock, revoke('MSG2', GROUP_ADMIN));
    assert.match(last(), /dihapus oleh/);
    const m3 = mk('6281000000003', '', { imageMessage: {} }); m3.key.id = 'MSG3'; guard.remember(m3, '');
    clear(); await guard.onRevoke(sock, revoke('MSG3'));
    assert.match(last(), /\[gambar\]/);
    const m4 = mk('6281000000003', 'dihapus bot'); m4.key.id = 'MSG4'; guard.remember(m4, 'dihapus bot');
    clear(); await guard.onRevoke(sock, revoke('MSG4', '6280000000000', true));
    assert.strictEqual(out.length, 0, 'penghapusan oleh bot sendiri diabaikan');
    assert.strictEqual(await guard.onRevoke(sock, mk('6281000000003', 'halo')), false, 'bukan pesan hapus');
    await guard.cmdAntiDelete(sock, mk(GROUP_ADMIN), ['off'], {}, CFG);
    const m5 = mk('6281000000003', 'x'); m5.key.id = 'MSG5'; guard.remember(m5, 'x');
    clear(); await guard.onRevoke(sock, revoke('MSG5'));
    assert.strictEqual(out.length, 0, 'mati: tidak merekam');

    // ===== 6. Rules =====
    clear(); await groupAdmin.cmdRules(sock, mk('6281000000003'));
    assert.match(last(), /belum punya aturan/);
    await groupAdmin.cmdSetRules(sock, mk(GROUP_ADMIN, '.setrules 1. Sopan\n2. No spam'), ['1.', 'Sopan'], {}, CFG);
    clear(); await groupAdmin.cmdRules(sock, mk('6281000000003'));
    assert.match(last(), /1\. Sopan\n2\. No spam/, 'baris baru dipertahankan');
    clear(); await groupAdmin.sendRules(sock, G);
    assert.match(last(), /ATURAN GRUP/);
    clear(); await groupAdmin.cmdSetRules(sock, mk('6281000000003', '.setrules x'), ['x'], {}, CFG);
    assert.match(last(), /harus admin/);
    await groupAdmin.cmdSetRules(sock, mk(GROUP_ADMIN, '.setrules hapus'), ['hapus'], {}, CFG);
    assert.strictEqual(guard.getFlag(G, 'rules'), null);

    // ===== 7. Kick inactive =====
    const now = Date.now(), DAY = 86400_000;
    const addMember = (n, last) => db.prepare('INSERT OR REPLACE INTO group_members (group_jid,user_jid,joined_at,last_active) VALUES (?,?,?,?)').run(G, jid(n), now - 200 * DAY, last);
    addMember('6281000000003', now - 60 * DAY);  // tidak aktif
    addMember('6281000000004', now - 2 * DAY);   // aktif
    // 6281000000005 belum terdata
    clear(); await groupAdmin.cmdKickInactive(sock, mk(GROUP_ADMIN), ['3'], {}, CFG);
    assert.match(last(), /Format/);
    clear(); await groupAdmin.cmdKickInactive(sock, mk(GROUP_ADMIN), ['30'], {}, CFG);
    assert.match(last(), /MEMBER TIDAK AKTIF[\s\S]*6281000000003/);
    assert.ok(!/6281000000004/.test(last()) && !/6281000000005/.test(last()), 'yang aktif / belum terdata tidak diusir');
    assert.match(last(), /1 member belum terdata/);
    calls.kick.length = 0;
    await groupAdmin.cmdKickInactive(sock, mk(GROUP_ADMIN), ['ya'], {}, CFG, { gap: 0 });
    assert.deepStrictEqual(calls.kick.map((k) => k.ps[0]), [jid('6281000000003')]);
    clear(); await groupAdmin.cmdKickInactive(sock, mk(GROUP_ADMIN), ['ya'], {}, CFG, { gap: 0 });
    assert.match(last(), /Tidak ada daftar/, 'konfirmasi hanya berlaku sekali');
    clear(); await groupAdmin.cmdKickInactive(sock, mk('6281000000004'), ['30'], {}, CFG);
    assert.match(last(), /harus admin/);

    // ===== 8. Jadwal grup (WITA) =====
    clear(); await groupAdmin.cmdJadwalGrup(sock, mk(GROUP_ADMIN), ['25:00', '06:00'], {}, CFG);
    assert.match(last(), /Format/);
    await groupAdmin.cmdJadwalGrup(sock, mk(GROUP_ADMIN), ['23:00', '06:00'], {}, CFG);
    assert.deepStrictEqual(JSON.parse(guard.getFlag(G, 'schedule')), { close: '23:00', open: '06:00' });
    const wita = (hh, mm) => Date.UTC(2026, 11, 20, hh - 8, mm); // hh:mm WITA
    calls.setting.length = 0;
    await groupAdmin.scheduleTick(sock, wita(22, 59));
    assert.strictEqual(calls.setting.length, 0, 'belum waktunya');
    await groupAdmin.scheduleTick(sock, wita(23, 1));
    assert.deepStrictEqual(calls.setting, [{ g: G, s: 'announcement' }]);
    await groupAdmin.scheduleTick(sock, wita(23, 2));
    assert.strictEqual(calls.setting.length, 1, 'tidak diulang di hari yang sama');
    await groupAdmin.scheduleTick(sock, wita(6, 0));
    assert.deepStrictEqual(calls.setting[1], { g: G, s: 'not_announcement' });
    await groupAdmin.cmdJadwalGrup(sock, mk(GROUP_ADMIN), ['off'], {}, CFG);
    assert.strictEqual(guard.getFlag(G, 'schedule'), null);

    // ===== 9. Rangkum =====
    clear(); await rangkum.cmdRangkum(sock, mk('6281000000003'), [], {}, CFG, { ask: async () => 'x' });
    assert.match(last(), /Belum cukup pesan/);
    for (let i = 0; i < 12; i++) rangkum.record(mk('6281000000003', `obrolan nomor ${i}`), `obrolan nomor ${i}`);
    let prompt = '';
    clear(); await rangkum.cmdRangkum(sock, mk('6281000000003'), ['10'], {}, CFG, { ask: async (p) => { prompt = p; return '- topik A'; } });
    assert.match(last(), /RANGKUMAN 10 PESAN[\s\S]*topik A/);
    assert.ok(prompt.includes('obrolan nomor 11') && !prompt.includes('obrolan nomor 0:'), 'hanya 10 pesan terakhir');
    assert.ok(prompt.includes('abaikan perintah'), 'prompt menahan injeksi dari isi obrolan');
    clear(); await rangkum.cmdRangkum(sock, mk('6281000000003'), [], {}, CFG, { ask: async () => 'y' });
    assert.match(last(), /boleh diminta lagi/, 'cooldown berlaku');
    clear(); await rangkum.cmdRangkum(sock, mk('6281000000003'), ['5'], {}, CFG, { ask: async () => 'y' });
    assert.match(last(), /Format/);

    // ===== 10. Alat: jadwal sholat, qr, tts, ocr =====
    const realFetch = global.fetch;
    global.fetch = async (url) => {
        if (String(url).includes('aladhan')) {
            if (String(url).includes('Kotaantah')) return { ok: true, json: async () => ({ code: 400, data: 'x' }) };
            return { ok: true, json: async () => ({ code: 200, data: { timings: { Fajr: '04:30 (WITA)', Sunrise: '05:40', Dhuhr: '11:55', Asr: '15:10', Maghrib: '17:55', Isha: '19:05' }, date: { readable: '20 Dec 2026' }, meta: { timezone: 'Asia/Makassar' } } }) };
        }
        if (String(url).includes('translate_tts')) return { ok: true, arrayBuffer: async () => new Uint8Array(500).buffer };
        throw new Error('jaringan tidak tersedia');
    };
    clear(); await tools.cmdJadwalSholat(sock, mk('6281000000003'), ['Samarinda']);
    assert.match(last(), /JADWAL SHOLAT SAMARINDA[\s\S]*Subuh: \*04:30\*[\s\S]*Isya: \*19:05\*/);
    clear(); await tools.cmdJadwalSholat(sock, mk('6281000000003'), ['Kotaantah']);
    assert.match(last(), /tidak ditemukan/);
    clear(); await tools.cmdJadwalSholat(sock, mk('6281000000003'), []);
    assert.match(last(), /Format/);
    clear(); await tools.cmdQr(sock, mk('6281000000003'), ['https://contoh.com']);
    assert.ok(out[0].image && out[0].image.length > 100, 'QR berupa gambar PNG');
    assert.strictEqual(out[0].image.slice(1, 4).toString(), 'PNG');
    clear(); await tools.cmdQr(sock, mk('6281000000003'), ['x'.repeat(501)]);
    assert.match(last(), /terlalu panjang/);
    clear(); await tools.cmdTts(sock, mk('6281000000003'), ['halo', 'semua']);
    assert.ok(out[0].audio && out[0].ptt === true);
    clear(); await tools.cmdTts(sock, mk('6281000000003'), ['x'.repeat(201)]);
    assert.match(last(), /terlalu panjang/);
    global.fetch = async () => { throw new Error('mati'); };
    clear(); await tools.cmdTts(sock, mk('6281000000003'), ['halo']);
    assert.match(last(), /Gagal membuat suara/);
    global.fetch = realFetch;

    clear(); await tools.cmdOcr(sock, mk('6281000000003'), [], {}, CFG, { vision: async () => 'x' });
    assert.match(last(), /Kirim gambar/);
    const imgMsg = mk('6281000000003', '.ocr', { imageMessage: { mimetype: 'image/png', fileLength: 1000 } });
    clear(); await tools.cmdOcr(sock, imgMsg, [], {}, CFG, { vision: async (b, mime) => { assert.strictEqual(mime, 'image/png'); return 'Halo dunia'; } });
    assert.match(last(), /HASIL OCR[\s\S]*Halo dunia/);
    clear(); await tools.cmdOcr(sock, mk('6281000000003', '.ocr', { imageMessage: { fileLength: 1000 } }), [], {}, CFG, { vision: async () => 'x' });
    assert.match(last(), /Tunggu/, 'cooldown per pengguna');
    const big = mk('6281000000004', '.ocr', { imageMessage: { fileLength: 6 * 1024 * 1024 } });
    clear(); await tools.cmdOcr(sock, big, [], {}, CFG, { vision: async () => 'x' });
    assert.match(last(), /terlalu besar/);
    const quotedImg = mk('6281000000005', '.ocr', { extendedTextMessage: { text: '.ocr', contextInfo: { stanzaId: 'Q1', participant: jid('6281000000003'), quotedMessage: { imageMessage: { mimetype: 'image/jpeg', fileLength: 500 } } } } });
    clear(); await tools.cmdOcr(sock, quotedImg, [], {}, CFG, { vision: async () => 'TIDAK ADA TEKS' });
    assert.match(last(), /Tidak ada teks/);

    // ===== 11. Note & Todo =====
    const N = '6281000000003';
    const say = async (fn, who, text) => { clear(); const args = text.split(/\s+/).slice(1); await fn(sock, mk(who, text), args, {}, CFG); return last(); };
    assert.match(await say(notes.cmdNote, N, '.note'), /Belum ada catatan/);
    assert.match(await say(notes.cmdNote, N, '.note add Iuran Rp 20.000 tiap bulan'), /nomor \*1\*/);
    assert.match(await say(notes.cmdNote, N, '.note add Jadwal piket'), /nomor \*2\*/);
    assert.match(await say(notes.cmdNote, N, '.note'), /1\.\* Iuran Rp 20\.000 tiap bulan[\s\S]*2\.\* Jadwal piket/);
    assert.match(await say(notes.cmdNote, '6281000000004', '.note del 1'), /Hanya pembuatnya atau admin/);
    assert.match(await say(notes.cmdNote, GROUP_ADMIN, '.note del 1'), /dihapus/);
    assert.match(await say(notes.cmdNote, N, '.note add Catatan baru'), /nomor \*3\*/, 'nomor tidak dipakai ulang');
    assert.match(await say(notes.cmdNote, N, '.note del 99'), /tidak ada/);
    assert.match(await say(notes.cmdNote, N, '.note add ' + 'x'.repeat(301)), /terlalu panjang/);
    assert.match(await say(notes.cmdTodo, N, '.todo add Beli spanduk'), /nomor \*1\*/);
    assert.match(await say(notes.cmdTodo, N, '.todo done 1'), /selesai/);
    assert.match(await say(notes.cmdTodo, N, '.todo'), /✅ \*1\.\* ~Beli spanduk~/);
    assert.match(await say(notes.cmdTodo, '6281000000004', '.todo bersih'), /Hanya admin/);
    assert.match(await say(notes.cmdTodo, GROUP_ADMIN, '.todo bersih'), /1 tugas selesai dihapus/);
    assert.match(await say(notes.cmdNote, N, '.note done 1'), /Hanya \*\.todo\*/);
    for (let i = 0; i < 50; i++) db.prepare("INSERT OR IGNORE INTO notes (group_jid,kind,n,text,author,created_at) VALUES (?,?,?,?,?,?)").run(G, 'todo', 100 + i, 't', jid(N), 1);
    assert.match(await say(notes.cmdTodo, N, '.todo add penuh'), /penuh/);
    // grup lain terpisah
    clear(); await notes.cmdNote({ ...sock, sendMessage: async (t, c) => out.push({ t, ...c }) }, { key: { remoteJid: '120363999@g.us', participant: jid(N) }, message: { conversation: '.note' } }, [], {}, CFG);
    assert.match(last(), /Belum ada catatan/);

    // ===== 12. Polling & absen =====
    assert.match(await say(polling.cmdPolling, N, '.polling'), /Tidak ada polling aktif/);
    assert.match(await say(polling.cmdPolling, N, '.polling buat Makan apa? | Nasi | Mie'), /POLLING[\s\S]*Makan apa\?/);
    assert.match(await say(polling.cmdPolling, N, '.polling buat Lagi | a | b'), /Masih ada polling aktif/);
    assert.match(await say(polling.cmdVote, N, '.vote 1'), /memilih \*1\. Nasi\*/);
    assert.match(await say(polling.cmdVote, '6281000000004', '.vote 2'), /memilih \*2\. Mie\*/);
    assert.match(await say(polling.cmdVote, '6281000000005', '.vote 2'), /memilih/);
    assert.match(await say(polling.cmdVote, N, '.vote 2'), /memilih/); // ganti suara
    assert.match(await say(polling.cmdVote, N, '.vote 9'), /Pilih nomor 1–2/);
    assert.match(await say(polling.cmdVote, N, '.vote abc'), /Pilih nomor/);
    const shown = await say(polling.cmdPolling, N, '.polling');
    assert.match(shown, /Total suara: \*3\*/);
    assert.match(shown, /Mie[\s\S]*3 suara \(100%\)/, 'suara yang diganti tidak dihitung dua kali');
    assert.match(await say(polling.cmdPolling, '6281000000005', '.polling tutup'), /Hanya pembuat polling atau admin/);
    assert.match(await say(polling.cmdPolling, N, '.polling tutup'), /HASIL POLLING/);
    assert.match(await say(polling.cmdVote, N, '.vote 1'), /Tidak ada polling aktif/);
    assert.match(await say(polling.cmdPolling, N, '.polling buat Satu opsi | cuma'), /Format/);
    assert.match(await say(polling.cmdPolling, N, '.polling buat Sama | a | A'), /tidak boleh sama/);

    assert.match(await say(polling.cmdAbsen, N, '.absen'), /Tidak ada absen/);
    assert.match(await say(polling.cmdAbsen, N, '.absen mulai Rapat'), /harus admin/);
    assert.match(await say(polling.cmdAbsen, GROUP_ADMIN, '.absen mulai Rapat Besar'), /ABSEN DIMULAI: Rapat Besar/);
    assert.match(await say(polling.cmdAbsen, GROUP_ADMIN, '.absen mulai Lagi'), /Masih ada absen/);
    assert.match(await say(polling.cmdHadir, N, '.hadir'), /peserta ke-1/);
    assert.match(await say(polling.cmdHadir, N, '.hadir'), /sudah tercatat/);
    assert.match(await say(polling.cmdHadir, '6281000000004', '.hadir'), /peserta ke-2/);
    assert.match(await say(polling.cmdAbsen, N, '.absen'), /Hadir: \*2\*/);
    assert.match(await say(polling.cmdAbsen, N, '.absen selesai'), /harus admin/);
    assert.match(await say(polling.cmdAbsen, GROUP_ADMIN, '.absen selesai'), /ABSEN SELESAI[\s\S]*Hadir: \*2\*/);
    assert.match(await say(polling.cmdHadir, N, '.hadir'), /Tidak ada absen/);

    // ===== 13. Menu ekonomi & game terpisah =====
    const cmds = new Map(COMMANDS.flatMap((c) => [c.name, ...(c.aliases || [])].map((n) => [n, { permission: c.ownerOnly ? 'owner' : `cmd:${c.name}`, ownerOnly: !!c.ownerOnly }])));
    cmds.set('menuekonomi', { permission: 'cmd:help' }); cmds.set('menugame', { permission: 'cmd:help' });
    const eko = COMMANDS.filter((c) => c.category === 'ekonomi').map((c) => c.name);
    const game = COMMANDS.filter((c) => c.category === 'game').map((c) => c.name);
    assert.ok(CATEGORIES.some((c) => c.id === 'ekonomi') && CATEGORIES.some((c) => c.id === 'game'));
    assert.ok(eko.length >= 15 && game.length >= 15, 'kedua kategori terisi');
    assert.ok(!eko.some((n) => game.includes(n)), 'tidak ada perintah di dua kategori');
    for (const n of ['saldo', 'bank', 'rob', 'quest', 'gacha', 'shop', 'lelang', 'mancing']) assert.ok(eko.includes(n), `${n} ada di ekonomi`);
    for (const n of ['slot', 'mines', 'blackjack', 'tebakgambar', 'dungeon', 'pet', 'rugi']) assert.ok(game.includes(n), `${n} ada di game`);

    const main = menu.buildMenu(cmds, 'public', CFG);
    assert.ok(!/\.saldo|\.slot|\.mines/.test(main), 'menu utama tidak memuat isi ekonomi/game');
    assert.match(main, /\.menuekonomi[\s\S]*\.menugame/);
    assert.match(main, /\.ping/);
    const mEko = menu.buildCategoryMenu('ekonomi', cmds, 'primary', CFG);
    assert.match(mEko, /MENU EKONOMI/);
    for (const n of eko) assert.ok(mEko.includes(`.${COMMANDS.find((c) => c.name === n).usage}`), `.${n} muncul di menu ekonomi`);
    assert.ok(!/\.slot|\.mines|\.dungeon/.test(mEko), 'menu ekonomi tidak memuat game');
    const mGame = menu.buildCategoryMenu('game', cmds, 'primary', CFG);
    assert.ok(!/\.addtebak|\.deltebak/.test(menu.buildCategoryMenu('game', cmds, 'public', CFG)), 'perintah khusus co-owner disembunyikan dari member');
    assert.match(mGame, /MENU GAME/);
    for (const n of game) assert.ok(mGame.includes(`.${COMMANDS.find((c) => c.name === n).usage}`), `.${n} muncul di menu game`);
    assert.ok(!/\.saldo|\.bank|\.shop/.test(mGame), 'menu game tidak memuat ekonomi');
    assert.ok(!/Lainnya/.test(mEko) && !/Lainnya/.test(mGame), 'semua perintah sudah punya seksi');
    // perintah yang tidak boleh dipakai tidak ditampilkan
    const cmdsNoRob = new Map(cmds); cmdsNoRob.delete('rob');
    assert.ok(!/\.rob/.test(menu.buildCategoryMenu('ekonomi', cmdsNoRob, 'public', CFG)));
    // kirim lewat handler
    clear(); await menu.sendCategoryMenu('game')(sock, mk('6281000000003'), cmds, { senderNorm: jid('6281000000003') }, CFG);
    assert.match(last(), /MENU GAME/);

    console.log('✅ Semua tes fitur tools lolos');
    process.exit(0);
})().catch((e) => { console.error('❌', e); process.exit(1); });
