// Tes fitur: pvp pet, jackpot, turnamen/mingguan, rekap harian, cerdas cermat, ban, maintenance, log pelanggaran,
// anti-promosi, jadwal sholat, TTS, OCR. Jalankan: npm run test:fitur
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fitur-test-'));
process.env.LOG_LEVEL = 'silent';

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const taruhan = require('../lib/taruhan');
const jackpot = require('../lib/jackpot');
const arena = require('../lib/arena');
const harian = require('../lib/harian');
const quiz = require('../lib/quiz');
const keamanan = require('../lib/keamanan');
const pelanggaran = require('../lib/pelanggaran');
const moderation = require('../lib/moderation');
const filters = require('../lib/filters');
const ekstra = require('../lib/ekstra');
const groupLock = require('../lib/groupLock');
const kv = require('../lib/kv');
const { dayKey, weekKey, weekOfDay, daysOfWeek } = require('../lib/periode');

const out = [];
const sent = [];
const sock = { sendMessage: async (to, c) => { sent.push({ to, ...c }); if (c.text) out.push(c.text); }, user: { id: '999:1@s.whatsapp.net' } };
const last = () => out[out.length - 1];
const G = '120363@g.us';
const J = (n) => `${n}@s.whatsapp.net`;
const mk = (n, extra = {}) => ({ key: { remoteJid: G, participant: J(n) }, message: extra.message || { conversation: 'x' } });
const withMention = (n, target) => ({ key: { remoteJid: G, participant: J(n) }, message: { extendedTextMessage: { text: 'x', contextInfo: { mentionedJid: [J(target)] } } } });
const bal = (n) => economy.getBalance(J(n));
const addPet = (n, species, xp, satiety = 100, happiness = 100) => {
    db.prepare('DELETE FROM pets WHERE user_jid=?').run(J(n));
    db.prepare('INSERT INTO pets (user_jid, species, name, xp, satiety, happiness, updated_at) VALUES (?,?,?,?,?,?,?)').run(J(n), species, `Pet${n}`, xp, satiety, happiness, Date.now());
};

(async () => {
    // ---- periode ----
    assert.strictEqual(weekKey(Date.parse('2026-12-13T20:00:00Z') - 8 * 3600_000), '2026-12-07'); // Minggu 13 Des 20:00 WITA
    assert.strictEqual(weekOfDay('2026-12-14'), '2026-12-14'); // Senin
    assert.strictEqual(weekOfDay('2026-12-13'), '2026-12-07');
    assert.deepStrictEqual(daysOfWeek('2026-12-07'), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);

    // ---- jackpot ----
    assert.strictEqual(jackpot.pool(), 1000);
    jackpot.add(1000); // +50
    assert.strictEqual(jackpot.pool(), 1050);
    jackpot.add(5);    // minimal 1
    assert.strictEqual(jackpot.pool(), 1051);
    // slot: kolam bertambah dari taruhan, 💎💎💎 dengan taruhan ≥100 membawa kolam
    const realRandom = Math.random;
    economy.addBalance(J(1), 5000);
    Math.random = () => 0.9; // semua gulungan 💎 (indeks 4)
    await taruhan.slot(sock, mk(1), ['100']);
    Math.random = realRandom;
    assert(last().includes('JACKPOT') && last().includes('1.056'), last()); // 1051 + 5% dari 100
    assert.strictEqual(bal(1), 5000 - 100 + 1000 + 1056);
    assert.strictEqual(jackpot.pool(), 1000, 'kolam diisi ulang ke seed');
    // taruhan kecil: tiga berlian tapi tidak berhak jackpot
    taruhan.judiMark; // jeda: pakai pemain lain
    economy.addBalance(J(2), 1000);
    Math.random = () => 0.9;
    await taruhan.slot(sock, mk(2), ['20']);
    Math.random = realRandom;
    assert(last().includes('minimal 100') && !last().includes('JACKPOT!!!'), last());
    assert.strictEqual(jackpot.pool(), 1001);
    await jackpot.cmdJackpot(sock, mk(1));
    assert(last().includes('JACKPOT SLOT') && last().includes('Pemenang terakhir'));

    // ---- pvp pet ----
    const pvp = (me, target, rng) => arena.cmdPvp(sock, withMention(me, target), [], null, null, rng);
    addPet(10, 'kucing', 2500, 100, 100); // level 11
    addPet(11, 'kucing', 25, 100, 100);   // level 2
    assert(arena.winChance(require('../lib/pet').fighter(J(10)), require('../lib/pet').fighter(J(11))) > 0.8, 'level tinggi harus jauh unggul');
    // makanan menentukan: pet lapar jauh lebih lemah
    const kenyang = require('../lib/pet').fighter(J(10));
    assert(arena.power(kenyang) > arena.power({ ...kenyang, satiety: 25, happiness: 30 }));
    arena._lastFight.clear();
    const before10 = bal(10);
    await pvp(10, 11, () => 0.0); // 0.0 < peluang => penantang menang
    assert(last().includes('PERANG PET') && last().includes('Pemenang'), last());
    assert.strictEqual(bal(10), before10 + arena.WIN_REWARD);
    assert.strictEqual(arena.todayBoard().rows[0].user_jid, J(10));
    // cooldown
    await pvp(10, 11, () => 0.0);
    assert(last().includes('masih pulih'), last());
    // pet lapar tidak bisa bertarung
    arena._lastFight.clear();
    db.prepare('UPDATE pets SET satiety=10, updated_at=? WHERE user_jid=?').run(Date.now(), J(11));
    await pvp(10, 11, () => 0.0);
    assert(last().includes('terlalu lapar'), last());
    // belum punya pet / diri sendiri / tanpa target
    await pvp(10, 99, () => 0);
    assert(last().includes('belum punya peliharaan'));
    await pvp(10, 10, () => 0);
    assert(last().includes('sendiri'));
    await arena.cmdPvp(sock, mk(10), [], null, null, () => 0);
    assert(last().includes('Format'));
    // pemenang bisa dari pihak yang ditantang; batas hadiah harian
    db.prepare('UPDATE pets SET satiety=100, updated_at=? WHERE user_jid=?').run(Date.now(), J(11));
    addPet(10, 'naga', 5000, 100, 100);
    let rewarded = 0;
    for (let i = 0; i < 7; i++) {
        arena._lastFight.clear();
        db.prepare('UPDATE pets SET satiety=100, happiness=100, updated_at=? WHERE user_jid IN (?,?)').run(Date.now(), J(10), J(11));
        const b = bal(10);
        await pvp(10, 11, () => 0);
        if (bal(10) > b) rewarded++;
    }
    assert.strictEqual(rewarded + 1, arena.MAX_REWARDED_PER_DAY, 'hadiah koin dibatasi per hari');
    assert(last().includes('hadiah koin harian sudah habis'));
    await arena.cmdTurnamen(sock, mk(10));
    assert(last().includes('TURNAMEN PET HARIAN') && last().includes('@10'), last());

    // ---- mingguan + hadiah otomatis ----
    const sun = '2026-12-13', mon = '2026-12-14', wk = '2026-12-07';
    db.prepare("INSERT OR REPLACE INTO judi_daily VALUES (?,?,?)").run('2026-12-09', J(21), 900);
    db.prepare("INSERT OR REPLACE INTO judi_daily VALUES (?,?,?)").run('2026-12-11', J(22), 1500);
    db.prepare("INSERT OR REPLACE INTO judi_daily VALUES (?,?,?)").run('2026-12-11', J(23), -4000);
    db.prepare("INSERT OR REPLACE INTO xp_weekly VALUES (?,?,?)").run(wk, J(24), 300);
    db.prepare("INSERT OR REPLACE INTO pvp_daily (day, user_jid, wins, fights) VALUES (?,?,?,?)").run(sun, J(25), 3, 4);
    const boards = arena.weekBoards(wk);
    assert.strictEqual(boards.profit[0].user_jid, J(22)); assert(!boards.profit.some((r) => r.user_jid === J(23)), 'yang rugi tidak masuk papan untung');
    assert.strictEqual(boards.xp[0].user_jid, J(24));
    const b25 = bal(25), b22 = bal(22), b24 = bal(24);
    const lines = harian.giveAwards(sun, mon);
    assert.strictEqual(lines.length, 3);
    assert.strictEqual(bal(25), b25 + arena.PRIZE.pvpDaily);
    assert.strictEqual(bal(22), b22 + arena.PRIZE.profitWeek);
    assert.strictEqual(bal(24), b24 + arena.PRIZE.levelWeek);
    assert.strictEqual(harian.giveAwards(sun, mon).length, 0, 'hadiah hanya sekali');
    // hari biasa (bukan akhir pekan) hanya turnamen harian
    db.prepare("INSERT OR REPLACE INTO pvp_daily (day, user_jid, wins, fights) VALUES (?,?,?,?)").run('2026-12-16', J(26), 1, 1);
    assert.strictEqual(harian.giveAwards('2026-12-16', '2026-12-17').length, 1);
    await arena.cmdMingguan(sock, mk(1));
    assert(last().includes('PAPAN PERINGKAT MINGGUAN'));

    // ---- rekap harian otomatis ----
    groupLock.addToWhitelist(G, 'Tes', 'x');
    const yesterday = dayKey(Date.now() - 86400_000);
    for (let i = 0; i < 5; i++) db.prepare("INSERT INTO activity_daily (day, group_jid, user_jid, msgs) VALUES (?,?,?,?) ON CONFLICT DO UPDATE SET msgs=msgs+excluded.msgs").run(yesterday, G, J(31), 1);
    harian.recordActivity(G, J(32)); // hari ini
    db.prepare("INSERT OR REPLACE INTO activity_daily VALUES (?,?,?,?)").run(yesterday, G, J(32), 2);
    db.prepare("INSERT OR REPLACE INTO judi_daily VALUES (?,?,?)").run(yesterday, J(33), 777);
    const recap = harian.buildRecap(yesterday, G);
    assert(recap.text.includes('Paling aktif') && recap.text.indexOf('@31') < recap.text.indexOf('@32') && recap.text.includes('+777'), recap.text);
    assert.strictEqual(harian.buildRecap(yesterday, '999@g.us'), null, 'grup sepi tidak dikirimi rekap');
    kv.set('harian_last', yesterday);
    sent.length = 0;
    assert.strictEqual(await harian.tick(sock, Date.now(), {}), 1);
    assert(sent[0].to === G && sent[0].text.includes('REKAP HARIAN'));
    assert.strictEqual(await harian.tick(sock, Date.now(), {}), 0, 'tidak terkirim dua kali');
    kv.set('harian_last', yesterday);
    assert.strictEqual(await harian.tick(sock, Date.now(), { features: { dailystats: false } }), 0, 'bisa dimatikan');

    // ---- cerdas cermat & tebak kata ----
    await quiz.cmdCerdas(sock, mk(1), [], null, null, () => 0); // soal pertama: ibu kota Jepang
    assert(last().includes('CERDAS CERMAT') && last().includes('Jepang'), last());
    await quiz.cmdTebakKata(sock, mk(1), [], null, null, () => 0);
    assert(last().includes('Masih ada soal'));
    assert.strictEqual(await quiz.checkAnswer(sock, mk(40), 'salah'), false);
    const b40 = bal(40);
    assert.strictEqual(await quiz.checkAnswer(sock, mk(40), '  TOKYO! '), true);
    assert.strictEqual(bal(40), b40 + quiz.REWARD.cerdas);
    assert.strictEqual(await quiz.checkAnswer(sock, mk(41), 'tokyo'), false, 'soal sudah selesai');
    await quiz.cmdTebakKata(sock, mk(1), [], null, null, () => 0); // kata pertama: komputer
    assert(last().includes('TEBAK KATA') && last().includes('Huruf pertama: *K*'), last());
    const shown = last().match(/\n\*([A-Z ]+)\*\n\n💡/)[1].replace(/ /g, '');
    assert.notStrictEqual(shown, 'KOMPUTER'); assert.strictEqual([...shown].sort().join(''), [...'KOMPUTER'].sort().join(''));
    await quiz.cmdSkip(sock, mk(1));
    assert(last().includes('komputer'));
    await quiz.cmdSkip(sock, mk(1));
    assert(last().includes('Tidak ada soal'));
    // admin menambah soal & kata
    await quiz.cmdAddSoal(sock, mk(1), 'Siapa presiden pertama RI? | Soekarno/Sukarno/Bung Karno'.split(' '));
    assert(last().includes('Soal #1 tersimpan'), last());
    await quiz.cmdAddSoal(sock, mk(1), ['tanpa', 'jawaban']);
    assert(last().includes('Format'));
    await quiz.cmdAddKata(sock, mk(1), ['Kupu-kupu']);
    assert(last().includes('kupukupu') || last().includes('kupu kupu') || last().includes('ditambahkan'), last());
    await quiz.cmdListSoal(sock, mk(1));
    assert(last().includes('Soekarno'));
    // soal tambahan benar-benar muncul (rng ke ujung daftar)
    await quiz.cmdCerdas(sock, mk(1), [], null, null, () => 0.9999);
    assert(last().includes('presiden pertama'), last());
    assert.strictEqual(await quiz.checkAnswer(sock, mk(40), 'bung karno'), true);
    await quiz.cmdDelSoal(sock, mk(1), ['1']);
    assert(last().includes('dihapus'));
    assert.strictEqual(quiz.scramble('aa'), 'aa');

    // ---- ban ----
    const botCfg = { owner: { number: '6281' } };
    assert.strictEqual(keamanan.isBanned(J(50)), false);
    await keamanan.cmdBan(sock, withMention(1, 50), ['@50', 'spam', 'terus'], null, botCfg);
    assert(last().includes('di-ban') && last().includes('spam terus'), last());
    assert.strictEqual(keamanan.isBanned(J(50)), true);
    assert.strictEqual(keamanan.isBanned('50@lid'), true, 'nama lain (LID) dengan angka sama ikut terkena');
    await keamanan.cmdBan(sock, withMention(1, 6281), [], null, botCfg);
    assert(last().includes('tidak bisa di-ban'), last());
    assert.strictEqual(keamanan.isBanned(J(6281)), false);
    await keamanan.cmdBan(sock, mk(1), [], null, botCfg);
    assert(last().includes('Format'));
    await keamanan.cmdBanList(sock, mk(1));
    assert(last().includes('@50'));
    await keamanan.cmdUnban(sock, withMention(1, 50), []);
    assert(last().includes('di-unban') && !keamanan.isBanned(J(50)));

    // ---- maintenance ----
    assert.strictEqual(keamanan.maintenance(), false);
    await keamanan.cmdMaintenance(sock, mk(1), ['on', 'Update', 'fitur', 'baru']);
    assert(keamanan.maintenance() && keamanan.maintenanceMsg() === '🛠️ Update fitur baru');
    assert.strictEqual(keamanan.maintenanceNotice('c1', 1e12), true);
    assert.strictEqual(keamanan.maintenanceNotice('c1', 1e12 + 5000), false, 'pemberitahuan tidak diulang tiap pesan');
    assert.strictEqual(keamanan.maintenanceNotice('c1', 1e12 + 40_000), true);
    await keamanan.cmdMaintenance(sock, mk(1), ['off']);
    assert.strictEqual(keamanan.maintenance(), false);

    // ---- log pelanggaran + anti-promosi ----
    const botConfig = { moderation: { maxWarnings: 99 } };
    await moderation.processViolation(sock, G, J(60), { key: { remoteJid: G, id: 'a' }, message: { conversation: 'cek http://spam.com' } }, 'mengirim link', botConfig);
    await moderation.processViolation(sock, G, J(61), null, 'kata kasar', botConfig);
    await pelanggaran.cmdPelanggaran(sock, mk(1), []);
    assert(last().includes('LOG PELANGGARAN') && last().includes('@60') && last().includes('mengirim link') && last().includes('spam.com') && last().includes('kata kasar: 1'), last());
    assert.strictEqual(filters.isPromo('Join https://chat.whatsapp.com/ABCDEFGHIJKL12'), 'link grup lain');
    assert.strictEqual(filters.isPromo('OPEN ORDER ready stock murah meriah'), 'promosi/iklan');
    assert.strictEqual(filters.isPromo('promo wa.me/6281234567890'), 'promosi/iklan');
    assert.strictEqual(filters.isPromo('halo, nomor aku 08123456789'), null);
    assert.strictEqual(filters.isPromo('diskon'), null);
    assert.strictEqual(filters.isPromo('kodok cod'), null);

    // ---- jadwal sholat ----
    const calls = [];
    const fake = async (url) => {
        calls.push(url);
        if (url.includes('/cari/')) return url.includes('zzz') ? { data: [] } : { data: [{ id: 'abc123', lokasi: 'KOTA MAKASSAR' }] };
        return { data: { jadwal: { tanggal: 'Rabu, 16/12/2026', imsak: '04:10', subuh: '04:20', terbit: '05:35', dhuha: '06:00', dzuhur: '12:00', ashar: '15:15', maghrib: '18:05', isya: '19:15' } } };
    };
    await ekstra.cmdJadwalSholat(sock, mk(1), ['makassar'], null, null, fake);
    assert(last().includes('KOTA MAKASSAR') && last().includes('04:20') && last().includes('18:05'), last());
    assert(/\/jadwal\/abc123\/\d{4}\/\d{2}\/\d{2}$/.test(calls[1]));
    await ekstra.cmdJadwalSholat(sock, mk(1), ['zzz'], null, null, fake);
    assert(last().includes('tidak ditemukan'));
    await ekstra.cmdJadwalSholat(sock, mk(1), [], null, null, fake);
    assert(last().includes('Format'));
    await ekstra.cmdJadwalSholat(sock, mk(1), ['x'], null, null, async () => { throw new Error('mati'); });
    assert(last().includes('Gagal'));

    // ---- quotes, tts, ocr ----
    await ekstra.cmdQuotes(sock, mk(1), [], null, null, () => 0);
    assert(last().includes(ekstra.QUOTES[0]));
    const mp3 = Buffer.alloc(500, 1);
    let ttsUrl = '';
    const fakeFetch = async (url) => { ttsUrl = url; return { ok: true, arrayBuffer: async () => mp3 }; };
    sent.length = 0;
    await ekstra.cmdTts(sock, mk(1), ['en', 'good', 'morning'], null, null, fakeFetch);
    assert(ttsUrl.includes('tl=en') && ttsUrl.includes('good%20morning') && sent.at(-1).audio.equals(mp3) && sent.at(-1).ptt === true);
    await ekstra.cmdTts(sock, mk(1), ['halo', 'dunia'], null, null, fakeFetch);
    assert(ttsUrl.includes('tl=id') && ttsUrl.includes('halo%20dunia'));
    await ekstra.cmdTts(sock, mk(1), ['x'.repeat(201)], null, null, fakeFetch);
    assert(last().includes('terlalu panjang'));
    await ekstra.cmdTts(sock, mk(1), [], null, null, fakeFetch);
    assert(last().includes('Format'));
    // OCR
    const imgMsg = { key: { remoteJid: G, participant: J(1) }, message: { imageMessage: { mimetype: 'image/png' } } };
    const ocrSock = { sendMessage: sock.sendMessage, downloadMediaMessage: async () => Buffer.from('png') };
    await ekstra.cmdOcr(ocrSock, imgMsg, [], null, { ai: {} });
    assert(last().includes('API key'));
    class FakeGen { constructor(k) { this.k = k; } getGenerativeModel() { return { generateContent: async (parts) => { assert(parts[0].inlineData.data === Buffer.from('png').toString('base64')); return { response: { text: () => ' Halo dunia ' } }; } }; } }
    await ekstra.cmdOcr(ocrSock, imgMsg, [], null, { ai: { provider: 'gemini', apiKey: 'k' } }, FakeGen);
    assert(last().includes('HASIL OCR') && last().includes('Halo dunia'), last());
    class EmptyGen { getGenerativeModel() { return { generateContent: async () => ({ response: { text: () => 'TIDAK_ADA_TEKS' } }) }; } }
    await ekstra.cmdOcr(ocrSock, imgMsg, [], null, { ai: { provider: 'gemini', apiKey: 'k' } }, EmptyGen);
    assert(last().includes('Tidak ada teks'));
    await ekstra.cmdOcr(ocrSock, mk(1), [], null, { ai: { provider: 'gemini', apiKey: 'k' } }, FakeGen);
    assert(last().includes('Kirim gambar'));

    console.log('✅ Semua tes fitur lolos');
})().catch((e) => { console.error(e); process.exit(1); });
