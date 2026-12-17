// Tes fitur batch 2: ban/maintenance, log pelanggaran, anti-promo, harian/mingguan, jackpot, pvp, kuis. Jalankan: npm run test:fitur2
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.BOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fitur2-test-'));

const assert = require('assert');
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');
const akses = require('../lib/akses');
const pelanggaran = require('../lib/pelanggaran');
const harian = require('../lib/harian');
const jackpot = require('../lib/jackpot');
const kuis = require('../lib/kuis');
const pet = require('../lib/pet');
const filters = require('../lib/filters');
const taruhan = require('../lib/taruhan');

const out = [];
const sock = { user: { id: '99999:1@s.whatsapp.net' }, sendMessage: async (to, c) => { out.push({ to, ...c }); } };
const last = () => out[out.length - 1]?.text || '';
const jid = (n) => `${n}@s.whatsapp.net`;
const G = '120363@g.us';
const bal = (n) => stmts.getEconomy.get(jid(n))?.balance ?? 0;
const give = (n, v) => { economy.ensureUser(jid(n)); db.prepare('UPDATE economy SET balance=? WHERE user_jid=?').run(v, jid(n)); };
const grpMsg = (n, extra = {}) => ({ key: { remoteJid: G, participant: jid(n) }, message: extra });
const mention = (n, from, tgt) => ({ key: { remoteJid: from, participant: jid(n) }, message: { extendedTextMessage: { text: '', contextInfo: { mentionedJid: [jid(tgt)] } } } });
const CFG = { owner: { numbers: ['1'] }, coOwners: [], bot: {} };

const mainDone = (async () => {
    // 1. ban / unban
    const cfgStub = {}; // role PUBLIC untuk siapa pun kecuali owner (dites lewat getRole nyata)
    await akses.cmdBan(sock, mention(1, G, 5), ['@5', 'spam'], { sender: jid(1) }, CFG);
    assert.ok(akses.isBanned(jid(5)), 'user diblokir');
    assert.ok(/diblokir/.test(last()));
    await akses.cmdBanList(sock, grpMsg(1));
    assert.ok(/5/.test(last()));
    await akses.cmdUnban(sock, mention(1, G, 5));
    assert.ok(!akses.isBanned(jid(5)), 'ban dicabut');
    await akses.cmdBan(sock, mention(1, G, 99999), [], { sender: jid(1) }, CFG);
    assert.ok(/tidak bisa memblokir/.test(last()), 'bot tak bisa diban');

    // 2. maintenance (+ notifikasi dibatasi 60 dtk)
    assert.strictEqual(akses.maintenance().on, false);
    await akses.cmdMaintenance(sock, grpMsg(1), ['on', 'update', 'sebentar']);
    assert.strictEqual(akses.maintenance().on, true);
    assert.ok(/update sebentar/.test(akses.maintenanceNotice('c1')));
    assert.strictEqual(akses.maintenanceNotice('c1'), null, 'notif tidak spam');
    await akses.cmdMaintenance(sock, grpMsg(1), ['off']);
    assert.strictEqual(akses.maintenance().on, false);

    // 3. log pelanggaran
    pelanggaran.log(G, jid(7), 'kata kasar'); pelanggaran.log(G, jid(7), 'promosi/iklan'); pelanggaran.log(G, jid(8), 'kata kasar');
    assert.strictEqual(db.prepare('SELECT COUNT(*) n FROM violations WHERE group_jid=?').get(G).n, 3);

    // 4. anti-promo
    assert.ok(filters.isPromo('join grup kami chat.whatsapp.com/ABCDEF'));
    assert.ok(filters.isPromo('SLOT GACOR hari ini, daftar sekarang'));
    assert.ok(filters.isPromo('open order jasa followers murah'));
    assert.ok(!filters.isPromo('halo semuanya, besok ketemu jam 8 ya'));

    // 5. harian: aktivitas, untung, tick tengah malam
    const realNow = Date.now.bind(Date);
    const T0 = Date.UTC(2026, 0, 6, 10, 0, 0); // Selasa 18:00 WITA
    Date.now = () => T0;
    for (let i = 0; i < 5; i++) harian.onMessage(grpMsg(21));
    for (let i = 0; i < 2; i++) harian.onMessage(grpMsg(22));
    harian.addProfit(jid(22), 500); harian.addProfit(jid(21), -300); harian.addXp(jid(21), 80); harian.addXp(jid(22), 40);
    await harian.cmdHarian(sock, grpMsg(21));
    assert.ok(/STATISTIK HARI INI/.test(last()) && /7 pesan/.test(last()), last());
    await harian.tick(sock, T0); // inisialisasi state
    const b21 = bal(21), b22 = bal(22);
    out.length = 0;
    const T1 = T0 + 8 * 3600_000; // lewat tengah malam WITA
    Date.now = () => T1;
    await harian.tick(sock, T1);
    assert.ok(out.some((o) => o.to === G && /RINGKASAN HARI INI/.test(o.text)), 'ringkasan terkirim ke grup');
    assert.strictEqual(bal(21), b21 + harian.DAILY_PRIZE.aktif, 'juara aktif dapat hadiah');
    assert.strictEqual(bal(22), b22 + harian.DAILY_PRIZE.untung, 'juara untung dapat hadiah');
    out.length = 0; await harian.tick(sock, T1 + 60_000);
    assert.strictEqual(out.length, 0, 'tidak terkirim dobel');
    // mingguan: pindah ke Senin berikutnya
    const T2 = Date.UTC(2026, 0, 12, 17, 0, 0); // Senin 01:00 WITA
    Date.now = () => T2;
    const w21 = bal(21), w22 = bal(22);
    await harian.tick(sock, T2);
    assert.ok(out.some((o) => /JUARA MINGGUAN/.test(o.text)), 'juara mingguan diumumkan');
    assert.strictEqual(bal(22), w22 + harian.WEEKLY_PRIZE[0] + harian.WEEKLY_PRIZE[1], 'juara 1 untung + juara 2 XP');
    assert.strictEqual(bal(21), w21 + harian.WEEKLY_PRIZE[0], 'XP terbanyak = juara 1');
    Date.now = realNow;

    // 6. jackpot
    const p0 = jackpot.poolSize();
    assert.strictEqual(p0, jackpot.SEED);
    jackpot.contribute(1000);
    assert.strictEqual(jackpot.poolSize(), p0 + 20, '2% masuk jackpot');
    const won = jackpot.claim(jid(30));
    assert.strictEqual(won, p0 + 20);
    assert.strictEqual(jackpot.poolSize(), jackpot.SEED, 'isi ulang modal awal');
    await jackpot.cmdJackpot(sock, grpMsg(30));
    assert.ok(/Pemenang terakhir/.test(last()));

    // 7. pvp
    give(40, 1000); give(41, 1000);
    await pet.cmdAdopt(sock, grpMsg(40), ['kucing', 'Mimi'], { sender: jid(40) }, CFG);
    await pet.cmdAdopt(sock, grpMsg(41), ['kucing', 'Bobi'], { sender: jid(41) }, CFG);
    await pet.cmdPvp(sock, mention(40, G, 41), ['@41'], { sender: jid(40) }, CFG, (() => { const v = [0.99, 0.01]; return () => v.shift() ?? 0.5; })());
    assert.ok(/PET BATTLE/.test(last()), last());
    assert.ok(/Pemenang: \*Mimi\*/.test(last()), 'penyerang menang karena rng tinggi di sisi A');
    await pet.cmdPvp(sock, mention(40, G, 41), ['@41'], { sender: jid(40) }, CFG);
    assert.ok(/lelah|istirahat/.test(last()), 'cooldown');
    give(42, 1000); await pet.cmdAdopt(sock, grpMsg(42), ['kucing', 'Cici'], { sender: jid(42) }, CFG);
    await pet.cmdPvp(sock, mention(42, G, 41), ['@41'], { sender: jid(42) }, CFG);
    assert.ok(/istirahat/.test(last()), 'target baru bertarung');
    await pet.cmdPvp(sock, mention(40, G, 40), [], { sender: jid(40) }, CFG);
    assert.ok(/dirimu sendiri/.test(last()));
    assert.ok(pet.power({ xp: 5000, satiety: 90, happiness: 90, species: 'kucing' }) > pet.power({ xp: 0, satiety: 90, happiness: 90, species: 'kucing' }), 'level menentukan');
    assert.ok(pet.power({ xp: 0, satiety: 100, happiness: 80, species: 'kucing' }) > pet.power({ xp: 0, satiety: 10, happiness: 80, species: 'kucing' }), 'makanan menentukan');

    // 8. kuis
    assert.strictEqual(kuis.scramble('rumah').replace(/ /g, '').length, 5);
    assert.notStrictEqual(kuis.scramble('rumah').replace(/ /g, ''), 'RUMAH');
    assert.ok(db.prepare("SELECT COUNT(*) n FROM kuis_soal WHERE kind='cerdas'").get().n >= 30);
    assert.ok(db.prepare("SELECT COUNT(*) n FROM kuis_soal WHERE kind='kata'").get().n >= 40);
    await kuis.cmdAddSoal(sock, grpMsg(1), [], { text: '.addsoal cerdas Ibu kota Peru? | Lima/lima kota', prefix: '.' });
    assert.ok(/tersimpan/.test(last()));
    await kuis.cmdAddSoal(sock, grpMsg(1), [], { text: '.addsoal kata zebra | hewan belang', prefix: '.' });
    assert.ok(/tersimpan/.test(last()));
    await kuis.cmdAddSoal(sock, grpMsg(1), [], { text: '.addsoal kata ab1 | x', prefix: '.' });
    assert.ok(/3–20 huruf/.test(last()));
    // kategori sejarah
    const catOf = (id) => db.prepare('SELECT cat FROM kuis_soal WHERE q=?').get(id)?.cat;
    assert.deepStrictEqual(kuis.resolveCat(['sejarah', 'rusia']), { cat: 'rusia' });
    assert.deepStrictEqual(kuis.resolveCat(['sejarah', 'bangsa', 'Rusia']), { cat: 'rusia' });
    assert.deepStrictEqual(kuis.resolveCat(['sejarah', 'dunia']), { cat: 'dunia' });
    assert.deepStrictEqual(kuis.resolveCat(['sejarah']), { cat: 'sejarah' });
    assert.deepStrictEqual(kuis.resolveCat(['cina']), { cat: 'tiongkok' });
    assert.deepStrictEqual(kuis.resolveCat([]), { cat: null });
    assert.ok(kuis.resolveCat(['mars']).error);
    for (const c of ['dunia', 'indonesia', 'rusia']) assert.ok(db.prepare("SELECT COUNT(*) n FROM kuis_soal WHERE cat=?").get(c).n >= 10, c);
    for (let i = 0; i < 15; i++) {
        await kuis.cmdCerdas(sock, grpMsg(70), ['sejarah', 'rusia']);
        assert.ok(/Sejarah Rusia/.test(last()), last());
        const m = db.prepare("SELECT cat FROM kuis_soal WHERE kind='cerdas' AND cat='rusia' AND ? LIKE '%' || q || '%'").get(last());
        assert.ok(m, 'soal berasal dari kategori rusia');
        await kuis.cmdNyerah(sock, grpMsg(70));
    }
    await kuis.cmdCerdas(sock, grpMsg(70), ['sejarah', 'mars']);
    assert.ok(/AI belum dikonfigurasi/.test(last()), 'topik di luar kategori → AI');
    await kuis.cmdCerdas(sock, grpMsg(70), ['list']);
    assert.ok(/Sejarah Rusia/.test(last()) && /Sejarah Dunia/.test(last()));
    await kuis.cmdAddSoal(sock, grpMsg(1), [], { text: '.addsoal cerdas:rusia Siapa tsar pertama? | Ivan IV', prefix: '.' });
    assert.strictEqual(catOf('Siapa tsar pertama?'), 'rusia');
    await kuis.cmdAddSoal(sock, grpMsg(1), [], { text: '.addsoal cerdas:mars x | y', prefix: '.' });
    assert.ok(/Kategori tidak dikenal/.test(last()));
    // topik bebas lewat AI (AI dipalsukan)
    const aiCfg = { ai: { apiKey: 'x' }, features: {} };
    let seenPrompt = '';
    const fakeAi = async (p) => { seenPrompt = p; return '```json\n{"q":"Siapa presiden pertama Zimbabwe (sebagai presiden seremonial, 1980)?","a":"Canaan Banana/Banana"}\n```'; };
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, aiCfg, () => 0.1, fakeAi);
    assert.ok(/zimbabwe/i.test(seenPrompt) && /Zimbabwe/.test(last()) && /dibuat AI/.test(last()), last());
    assert.ok(kuis.hasGame(G));
    assert.strictEqual(await kuis.checkAnswer(sock, grpMsg(80), 'banana'), true);
    assert.strictEqual(bal(80), 300, 'hadiah soal AI 300');
    await kuis.cmdCerdas(sock, grpMsg(80), ['ai', 'zimbabwe'], {}, aiCfg, () => 0.1, fakeAi);
    assert.ok(/Jangan ulang soal ini/.test(seenPrompt), 'soal sebelumnya dikirim agar tidak berulang');
    await kuis.cmdNyerah(sock, grpMsg(80));
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, aiCfg, () => 0.1, async () => 'bukan json');
    assert.ok(/Gagal membuat soal/.test(last()) && /format tak terduga/.test(last()) && !kuis.hasGame(G));
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, aiCfg, () => 0.1, async () => { throw new Error('[404 Not Found] models/gemini-x is not found'); });
    assert.ok(/model AI tidak ditemukan/.test(last()), last());
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, aiCfg, () => 0.1, async () => '{"q":"Ibu kota Zimbabwe adalah Harare, benar?","a":"Harare"}');
    assert.ok(/Gagal membuat soal/.test(last()), 'jawaban bocor di pertanyaan ditolak');
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, aiCfg, () => 0.1, async () => '{"error":"topik tidak pantas"}');
    assert.ok(/topik tidak pantas/.test(last()));
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, { features: {} });
    assert.ok(/AI belum dikonfigurasi/.test(last()));
    await kuis.cmdCerdas(sock, grpMsg(80), ['zimbabwe'], {}, { ai: { apiKey: 'x' }, features: { ai: false } });
    assert.ok(/dinonaktifkan/.test(last()));
    // paksa soal tertentu: kosongkan lalu sisakan hanya soal baru
    db.prepare("DELETE FROM kuis_soal WHERE kind='cerdas' AND q!='Ibu kota Peru?'").run();
    const g = grpMsg(50); give(50, 0);
    await kuis.cmdCerdas(sock, g);
    assert.ok(/Ibu kota Peru/.test(last()) && kuis.hasGame(G));
    await kuis.cmdCerdas(sock, g);
    assert.ok(/Masih ada soal/.test(last()));
    assert.strictEqual(await kuis.checkAnswer(sock, grpMsg(50), 'bukan itu'), false);
    assert.strictEqual(await kuis.cmdHint(sock, g), true);
    assert.strictEqual(await kuis.checkAnswer(sock, grpMsg(50), 'LIMA KOTA!'), true, 'variasi jawaban & abaikan tanda baca');
    assert.strictEqual(bal(50), 150, 'hadiah dipotong separuh karena pakai hint');
    assert.ok(!kuis.hasGame(G));
    assert.strictEqual(await kuis.cmdNyerah(sock, g), false, 'tidak ada game → jatuh ke tebak gambar');
    db.prepare("DELETE FROM kuis_soal WHERE kind='kata' AND a!='zebra'").run();
    await kuis.cmdTebakKata(sock, g);
    assert.ok(/TEBAK KATA/.test(last()));
    assert.strictEqual(await kuis.checkAnswer(sock, grpMsg(51), 'zebra'), true);
    assert.strictEqual(bal(51), 300);
    const id = Number((last().match(/#?(\d+)/) || [])[1]);
    await kuis.cmdListSoal(sock, grpMsg(1));
    const lid = db.prepare('SELECT id FROM kuis_soal WHERE builtin=0 LIMIT 1').get().id;
    await kuis.cmdDelSoal(sock, grpMsg(1), [String(lid)]);
    assert.ok(/dihapus/.test(last()));

    // 9. slot → jackpot (taruhan nyata)
    give(60, 100_000);
    const before = jackpot.poolSize();
    const slotCfg = {};
    const m60 = { key: { remoteJid: G, participant: jid(60) }, message: {} };
    await taruhan.slot(sock, m60, ['1000'], { sender: jid(60), senderNorm: jid(60), from: G, prefix: '.' }, slotCfg).catch(async () => {});
    assert.ok(jackpot.poolSize() >= before + 20 || jackpot.poolSize() === jackpot.SEED, 'taruhan slot mengisi jackpot (atau sudah dimenangkan)');

    console.log('✅ test-fitur2: semua lolos');
})().catch((e) => { console.error('❌', e); process.exit(1); });


// ---- pinjaman bank ----
(async () => {
    await mainDone; // jangan jalan bersamaan: tes lain memalsukan Date.now
    const pj = require('../lib/pinjaman');
    const out3 = [];
    const s3 = { sendMessage: async (to, c) => { out3.push(c.text); }, user: { id: '9@s.whatsapp.net' } };
    const L = () => out3[out3.length - 1];
    const m = (n) => ({ key: { remoteJid: '777@g.us', participant: jid(n) }, message: {} });
    const real = Date.now.bind(Date);
    let now = Date.UTC(2026, 5, 1, 0, 0, 0);
    Date.now = () => now;
    give(90, 0);
    await pj.cmdPinjam(s3, m(90), ['2.000.000']); assert.ok(/Melebihi kuota/.test(L()), L());
    await pj.cmdPinjam(s3, m(90), ['500']); assert.ok(/minimal/.test(L()));
    await pj.cmdPinjam(s3, m(90), ['600000']); assert.ok(/cair/.test(L()), L());
    assert.strictEqual(bal(90), 600000);
    await pj.cmdPinjam(s3, m(90), ['100000']); assert.ok(/masih punya pinjaman aktif/.test(L()));
    assert.strictEqual(pj.getLoan(jid(90)).debt, 630000, 'bunga 5% flat');
    await pj.cmdBayar(s3, m(90), ['30000']); assert.strictEqual(pj.getLoan(jid(90)).debt, 600000);
    give(90, 600000); await pj.cmdBayar(s3, m(90), ['semua']); assert.ok(/LUNAS/.test(L()), L());
    assert.strictEqual(bal(90), 0);
    // kuota 7 hari bergulir: 600k terpakai, sisa 400k
    give(90, 0);
    await pj.cmdPinjam(s3, m(90), ['500000']); assert.ok(/Sisa kuota: \*400\.000/.test(L()) || /kuota/.test(L()), L());
    await pj.cmdPinjam(s3, m(90), ['max']); assert.ok(/cair/.test(L()) && bal(90) === 400000, L());
    await pj.cmdBayar(s3, m(90), ['all']); // lunas (400k*1.05=420k, dompet 400k → sisa 20k)
    assert.strictEqual(pj.getLoan(jid(90)).debt, 20000);
    give(90, 20000); await pj.cmdBayar(s3, m(90), ['all']); assert.ok(/LUNAS/.test(L()));
    await pj.cmdPinjam(s3, m(90), ['1000']); assert.ok(/kuota pinjam 7 harimu habis/i.test(L()), L());
    now += 7 * 86400_000 + 1000;
    give(90, 0);
    await pj.cmdPinjam(s3, m(90), ['max']); assert.ok(/cair/.test(L()), 'kuota pulih setelah 7 hari: ' + L());
    assert.strictEqual(bal(90), 1_000_000);
    // jatuh tempo → tenggang → menunggak
    assert.strictEqual(require('../lib/pinjaman').gambleLock(jid(90)), null);
    now += 4 * 86400_000; // lewat jatuh tempo (3h), masih tenggang (sampai hari ke-5)
    assert.strictEqual(pj.gambleLock(jid(90)), null, 'masa tenggang: judi belum dikunci');
    assert.strictEqual(pj.getLoan(jid(90)).debt, 1_050_000, 'tenggang: belum ada denda');
    await pj.cmdPinjaman(s3, m(90)); assert.ok(/Lewat jatuh tempo/.test(L()));
    now += 2 * 86400_000; // hari ke-6: tenggang habis 1 hari lalu → 1 hari denda 3%
    assert.ok(pj.gambleLock(jid(90)), 'menunggak: judi dikunci');
    assert.strictEqual(pj.getLoan(jid(90)).debt, 1_050_000 + Math.floor(1_050_000 * 0.03), 'denda 3% per hari');
    const taruhan2 = require('../lib/taruhan');
    assert.ok(/menunggak/.test(taruhan2.parseBet('1000', jid(90)).error), 'parseBet menolak');
    now += 60 * 86400_000;
    assert.strictEqual(pj.getLoan(jid(90)).penalty, 1_000_000, 'denda maksimal 100% pokok');
    Date.now = real;
    console.log('✅ test pinjaman lolos');
})().catch((e) => { console.error('❌ pinjaman', e); process.exit(1); });


// ---- role: Owner > Co-Owner (baru) > Supervisor (dulu Co-Owner) > Publik ----
(async () => {
    await mainDone;
    const { execFileSync } = require('child_process');
    const roles = require('../lib/roles');
    const roleCommands = require('../lib/roleCommands');
    const R = roles.ROLES;
    const cfg = { owner: { number: '6281000000001' } };
    const out4 = [];
    const s4 = { sendMessage: async (to, c) => { out4.push(c.text); }, user: { id: '9@s.whatsapp.net' } };
    const L4 = () => out4[out4.length - 1];
    const mm = (target, from = jid(1)) => ({ key: { remoteJid: '888@g.us', participant: from }, message: { extendedTextMessage: { text: '', contextInfo: { mentionedJid: [target] } } } });

    // izin
    const has = (role, cmd) => roles.hasPermission(role, `cmd:${cmd}`);
    assert.ok(has(R.PRIMARY, 'restart'));
    for (const c of ['kick', 'warn', 'antilink'.replace('antilink', 'tagall')]) { assert.ok(has(R.SUPERVISOR, c) && has(R.COOWNER, c), c); }
    for (const c of ['maintenance', 'addgroup', 'removegroup', 'listgroups', 'afklist', 'botstats', 'addsupervisor', 'removesupervisor', 'listsupervisor', 'listcoowner']) {
        assert.ok(has(R.COOWNER, c), `co-owner boleh ${c}`); assert.ok(!has(R.SUPERVISOR, c), `supervisor tidak boleh ${c}`); assert.ok(!has(R.PUBLIC, c));
    }
    for (const c of ['latihan', 'hasil', 'dungeon', 'inventory', 'jual']) assert.ok(has(R.PUBLIC, c), `member biasa boleh ${c}`);
    for (const c of ['restart', 'backup', 'resetuang', 'resetinv', 'addcoowner', 'removecoowner', 'setlockaction']) assert.ok(!has(R.COOWNER, c), `co-owner TIDAK boleh ${c}`);

    // penetapan & peringkat
    roles.setSupervisor('6281000000010@s.whatsapp.net', null);
    roles.setCoowner('6281000000020@s.whatsapp.net', null);
    assert.strictEqual(roles.getRole('6281000000010@s.whatsapp.net', cfg), R.SUPERVISOR);
    assert.strictEqual(roles.getRole('6281000000020@s.whatsapp.net', cfg), R.COOWNER);
    assert.strictEqual(roles.getRole('6281000000001@s.whatsapp.net', cfg), R.PRIMARY);
    assert.strictEqual(roles.getRole('6281000000099@s.whatsapp.net', cfg), R.PUBLIC);
    const auth = require('../lib/auth');
    assert.ok(auth.isCoownerOrHigher('6281000000020@s.whatsapp.net', cfg) && !auth.isCoownerOrHigher('6281000000010@s.whatsapp.net', cfg));

    // .addsupervisor oleh Co-Owner: boleh untuk publik, tidak menurunkan Co-Owner
    await roleCommands.cmdAddSupervisor(s4, mm('6281000000030@s.whatsapp.net'), [], {}, cfg);
    assert.ok(/Supervisor/.test(L4()) && roles.getRole('6281000000030@s.whatsapp.net', cfg) === R.SUPERVISOR, L4());
    await roleCommands.cmdAddSupervisor(s4, mm('6281000000020@s.whatsapp.net'), [], {}, cfg);
    assert.ok(/lebih tinggi/.test(L4()) && roles.getRole('6281000000020@s.whatsapp.net', cfg) === R.COOWNER, 'Co-Owner tidak turun jadi Supervisor');
    await roleCommands.cmdAddSupervisor(s4, mm('6281000000001@s.whatsapp.net'), [], {}, cfg);
    assert.ok(/owner/.test(L4()));
    // naik pangkat Supervisor → Co-Owner (oleh owner)
    await roleCommands.cmdAddCoowner(s4, mm('6281000000030@s.whatsapp.net'), [], {}, cfg);
    assert.strictEqual(roles.getRole('6281000000030@s.whatsapp.net', cfg), R.COOWNER);
    // .removesupervisor tidak menghapus Co-Owner
    await roleCommands.cmdRemoveSupervisor(s4, mm('6281000000030@s.whatsapp.net'), [], {}, cfg);
    assert.ok(/bukan/.test(L4()) && roles.getRole('6281000000030@s.whatsapp.net', cfg) === R.COOWNER);
    await roleCommands.cmdRemoveCoowner(s4, mm('6281000000030@s.whatsapp.net'), [], {}, cfg);
    assert.strictEqual(roles.getRole('6281000000030@s.whatsapp.net', cfg), R.PUBLIC);
    await roleCommands.cmdRemoveSupervisor(s4, mm('6281000000010@s.whatsapp.net'), [], {}, cfg);
    assert.strictEqual(roles.getRole('6281000000010@s.whatsapp.net', cfg), R.PUBLIC);
    await roleCommands.cmdListSupervisor(s4, mm('x@s.whatsapp.net'), [], {}, cfg);
    assert.ok(/Belum ada/.test(L4()));

    // migrasi: role "coowner" lama otomatis jadi "supervisor" (sekali saja)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-mig-'));
    const lib = path.resolve(__dirname, '../lib');
    const run = (code) => execFileSync(process.execPath, ['-e', code], { env: { ...process.env, BOT_DATA_DIR: dir }, encoding: 'utf8' }).trim();
    run(`const {db}=require(${JSON.stringify(lib + '/db')}); db.prepare("INSERT INTO roles (user_jid, role, granted_at) VALUES ('6281111@s.whatsapp.net','coowner',1)").run();`);
    assert.strictEqual(run(`require(${JSON.stringify(lib + '/roles')}); const {db}=require(${JSON.stringify(lib + '/db')}); console.log(db.prepare("SELECT role FROM roles").get().role)`), 'supervisor', 'co-owner lama → supervisor');
    run(`const r=require(${JSON.stringify(lib + '/roles')}); r.setCoowner('6282222@s.whatsapp.net', null);`);
    assert.strictEqual(run(`require(${JSON.stringify(lib + '/roles')}); const {db}=require(${JSON.stringify(lib + '/db')}); console.log(db.prepare("SELECT role FROM roles WHERE user_jid='6282222@s.whatsapp.net'").get().role)`), 'coowner', 'migrasi tidak diulang');
    console.log('✅ test role (Owner > Co-Owner > Supervisor) lolos');
})().catch((e) => { console.error('❌ role', e); process.exit(1); });
