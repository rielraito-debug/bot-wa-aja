// Uji otomatis API dashboard (tanpa menyentuh data asli). Jalankan: npm run test:dashboard
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const assert = require('assert/strict');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-test-'));
const env = {
    BOT_DATA_DIR: path.join(TMP, 'data'), DASHBOARD_CONFIG_PATH: path.join(TMP, 'config.json'),
    DASHBOARD_UPLOAD_DIR: path.join(TMP, 'uploads'), BOT_STATUS_PATH: path.join(TMP, 'bot-status.json'), BOT_LOG_DIR: path.join(TMP, 'logs'),
    // Isolasi tes dari .env lokal yang mungkin mengaktifkan Basic Auth.
    DASHBOARD_PASSWORD: '', DASHBOARD_USER: 'admin',
};
Object.assign(process.env, env);
fs.mkdirSync(env.BOT_LOG_DIR, { recursive: true });

const app = require('../dashboard/server');
let pass = 0, fail = 0;
const results = [];
async function t(name, fn) {
    try { await fn(); pass++; results.push(`  ✓ ${name}`); }
    catch (e) { fail++; results.push(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 4).join('\n      ')}`); }
}

let base;
const call = async (method, p, body, raw) => {
    const res = await fetch(base + p, { method, headers: body !== undefined || raw ? { 'Content-Type': 'application/json' } : {}, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const upload = async (type, buf, mime, name) => {
    const fd = new FormData(); fd.append('image', new Blob([buf], { type: mime }), name);
    const res = await fetch(`${base}/api/upload/${type}`, { method: 'POST', body: fd });
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
};

(async () => {
    const server = http.createServer(app).listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    await t('GET /api/config memberi config lengkap & tidak membocorkan API key', async () => {
        const { status, json } = await call('GET', '/api/config');
        assert.equal(status, 200);
        assert.equal(json.bot.prefix, '.');
        assert.equal(json.features.economy, true);
        assert.equal(json.ai.apiKey, '');
        assert.equal(json.ai.apiKeySet, false);
    });

    await t('POST config valid tersimpan, menyinkronkan moderation.antilink & tidak merusak field lain', async () => {
        const r = await call('POST', '/api/config', { bot: { name: 'RielBot', cooldown: 5, mode: 'self' }, features: { antilink: false, ai: false }, moderation: { maxWarnings: 4 } });
        assert.equal(r.status, 200);
        const raw = JSON.parse(fs.readFileSync(env.DASHBOARD_CONFIG_PATH, 'utf-8'));
        assert.equal(raw.bot.name, 'RielBot'); assert.equal(raw.bot.mode, 'self'); assert.equal(raw.bot.cooldown, 5);
        assert.equal(raw.features.antilink, false); assert.equal(raw.moderation.antilink, false);
        assert.equal(raw.moderation.antispam, true); assert.equal(raw.moderation.maxWarnings, 4);
        assert.equal(raw.bot.prefix, '.');
        assert.equal(fs.existsSync(env.DASHBOARD_CONFIG_PATH + '.tmp'), false);
    });

    const invalid = [
        ['nama bot kosong', { bot: { name: '   ' } }], ['nama bot > 32', { bot: { name: 'x'.repeat(33) } }],
        ['prefix berspasi', { bot: { prefix: '. x' } }], ['prefix 4 karakter', { bot: { prefix: '....' } }],
        ['cooldown 999', { bot: { cooldown: 999 } }], ['cooldown pecahan', { bot: { cooldown: 1.5 } }], ['cooldown teks', { bot: { cooldown: 'abc' } }],
        ['mode asal', { bot: { mode: 'admin' } }], ['bahasa asing', { bot: { language: 'en' } }],
        ['nomor owner pendek', { owner: { number: '123' } }], ['fitur bukan boolean', { features: { ai: 'ya' } }],
        ['maxWarnings 0', { moderation: { maxWarnings: 0 } }], ['maxWarnings 21', { moderation: { maxWarnings: 21 } }],
        ['provider AI asal', { ai: { provider: 'skynet' } }], ['lockAction asal', { security: { lockAction: 'ban' } }],
        ['welcome > 1000', { welcome: { text: 'x'.repeat(1001) } }], ['deskripsi > 200', { bot: { description: 'x'.repeat(201) } }],
    ];
    for (const [name, body] of invalid) await t(`menolak input tidak valid: ${name}`, async () => {
        const r = await call('POST', '/api/config', body);
        assert.equal(r.status, 400, JSON.stringify(r.json)); assert.ok(r.json.error);
    });

    await t('field tak dikenal diabaikan (tidak bisa menimpa bot.pp, owner.name, ai.apiKey tanpa key)', async () => {
        await call('POST', '/api/config', { bot: { pp: '/etc/passwd' }, owner: { name: 'hacker' }, hack: { a: 1 } });
        const raw = JSON.parse(fs.readFileSync(env.DASHBOARD_CONFIG_PATH, 'utf-8'));
        assert.notEqual(raw.bot.pp, '/etc/passwd'); assert.notEqual(raw.owner.name, 'hacker'); assert.equal(raw.hack, undefined);
    });

    await t('prototype pollution tidak berhasil', async () => {
        await call('POST', '/api/config', null, '{"__proto__":{"polluted":"yes"},"bot":{"__proto__":{"polluted2":"yes"},"name":"Aman"}}');
        assert.equal({}.polluted, undefined); assert.equal({}.polluted2, undefined);
    });

    await t('JSON rusak → 400 dengan pesan, server tetap hidup', async () => {
        const r = await call('POST', '/api/config', null, '{rusak');
        assert.equal(r.status, 400); assert.equal((await call('GET', '/api/config')).status, 200);
    });

    await t('body > 100kb ditolak', async () => {
        const r = await call('POST', '/api/config', { welcome: { text: 'x'.repeat(200000) } });
        assert.ok([400, 413].includes(r.status), String(r.status));
    });

    await t('API key tersimpan, tidak pernah dikirim balik, bisa dihapus', async () => {
        let r = await call('POST', '/api/config', { ai: { apiKey: 'KUNCI-RAHASIA-123', provider: 'openai' } });
        assert.equal(r.json.config.ai.apiKeySet, true); assert.equal(r.json.config.ai.apiKey, '');
        assert.ok(!JSON.stringify((await call('GET', '/api/config')).json).includes('KUNCI-RAHASIA'));
        assert.equal(JSON.parse(fs.readFileSync(env.DASHBOARD_CONFIG_PATH, 'utf-8')).ai.apiKey, 'KUNCI-RAHASIA-123');
        await call('POST', '/api/config', { ai: { model: 'gpt-4o-mini' } }); // kosong tidak menghapus key
        assert.equal((await call('GET', '/api/config')).json.ai.apiKeySet, true);
        r = await call('POST', '/api/config', { ai: { clearApiKey: true } });
        assert.equal(r.json.config.ai.apiKeySet, false);
    });

    await t('upload banner: gambar valid diterima & config diperbarui', async () => {
        const r = await upload('banner-welcome', PNG, 'image/png', 'x.png');
        assert.equal(r.status, 200, JSON.stringify(r.json)); assert.match(r.json.path, /^\/uploads\/banner-welcome-\d+\.png$/);
        assert.equal((await call('GET', '/api/config')).json.welcome.banner, r.json.path);
        const file = path.join(env.DASHBOARD_UPLOAD_DIR, path.basename(r.json.path));
        assert.ok(fs.existsSync(file));
        const r2 = await upload('banner-welcome', PNG, 'image/png', 'y.png'); // banner lama dihapus
        await new Promise((ok) => setTimeout(ok, 100));
        assert.equal(r2.status, 200); assert.equal(fs.existsSync(file) && r.json.path !== r2.json.path, false);
        const served = await fetch(base + r2.json.path); assert.equal(served.status, 200);
    });
    await t('upload ditolak: bukan gambar (HTML/skrip), tipe tak dikenal, terlalu besar', async () => {
        assert.equal((await upload('pp', Buffer.from('<script>alert(1)</script>'), 'text/html', 'a.html')).status, 400);
        assert.equal((await upload('pp', Buffer.from('MZ'), 'application/x-msdownload', 'a.png')).status, 400);
        assert.ok([400, 404].includes((await upload('../../etc', PNG, 'image/png', 'a.png')).status));
        assert.equal((await upload('hack', PNG, 'image/png', 'a.png')).status, 400);
        assert.equal((await upload('pp', Buffer.alloc(6 * 1024 * 1024), 'image/png', 'big.png')).status, 400);
        assert.equal((await fetch(`${base}/api/upload/pp`, { method: 'POST' })).status, 400);
    });
    await t('path traversal pada /uploads tidak membaca file di luar folder', async () => {
        for (const p of ['/uploads/../config.json', '/uploads/%2e%2e/config.json', '/uploads/..%2fconfig.json']) {
            const res = await fetch(base + p); const body = await res.text();
            assert.ok(!body.includes('"features"'), `${p} membocorkan config`);
        }
    });

    await t('Co-Owner: validasi nomor, tambah, daftar, cabut', async () => {
        assert.equal((await call('POST', '/api/roles/promote', { number: 'abc' })).status, 400);
        assert.equal((await call('POST', '/api/roles/promote', { number: '12' })).status, 400);
        assert.equal((await call('POST', '/api/roles/promote', { number: '+62 815-0000-0001' })).status, 200);
        assert.equal((await call('POST', '/api/roles/promote', { number: '6281500000002', role: 'supervisor' })).status, 200);
        const l = (await call('GET', '/api/roles')).json;
        assert.ok(l.coowners.some((c) => c.number === '6281500000001'));
        assert.ok(l.supervisors.some((c) => c.number === '6281500000002'));
        assert.equal((await call('POST', '/api/roles/promote', { number: '6281500000001', role: 'supervisor' })).status, 400, 'tidak boleh menurunkan Co-Owner lewat tambah Supervisor');
        assert.equal((await call('POST', '/api/roles/demote', { number: '6281500000001', role: 'supervisor' })).json.removed, false, 'cabut Supervisor tidak menghapus Co-Owner');
        assert.equal((await call('POST', '/api/roles/demote', { number: '6281500000001' })).json.removed, true);
        assert.equal((await call('POST', '/api/roles/demote', { number: '6281500000002', role: 'supervisor' })).json.removed, true);
        const l2 = (await call('GET', '/api/roles')).json;
        assert.equal(l2.coowners.length, 0); assert.equal(l2.supervisors.length, 0);
    });
    await t('owner utama tidak bisa dijadikan Co-Owner', async () => {
        await call('POST', '/api/config', { owner: { number: '6281200000000' } });
        assert.equal((await call('POST', '/api/roles/promote', { number: '6281200000000' })).status, 400);
    });

    await t('Whitelist grup: validasi JID, tambah, daftar, hapus; nama berisi HTML tidak merusak API', async () => {
        assert.equal((await call('POST', '/api/groups/add', { jid: '628123@s.whatsapp.net' })).status, 400);
        assert.equal((await call('POST', '/api/groups/add', { jid: "x'; DROP TABLE users;--@g.us" })).status, 400);
        assert.equal((await call('POST', '/api/groups/add', { jid: '120363111@g.us', name: '<img src=x onerror=alert(1)>' })).status, 200);
        const g = (await call('GET', '/api/groups')).json;
        assert.equal(g.total, 1); assert.equal(g.groups[0].jid, '120363111@g.us');
        assert.equal((await call('POST', '/api/groups/remove', { jid: '120363111@g.us' })).json.removed, true);
        assert.equal((await call('GET', '/api/groups')).json.total, 0);
        assert.equal((await call('GET', '/api/stats')).status, 200); // tabel users masih ada
    });
    await t('lock-action: valid disimpan, tidak valid ditolak', async () => {
        assert.equal((await call('POST', '/api/groups/lock-action', { action: 'leave' })).status, 200);
        assert.equal((await call('GET', '/api/groups')).json.lockAction, 'leave');
        assert.equal((await call('POST', '/api/groups/lock-action', { action: 'x' })).status, 400);
    });

    await t('status bot: online saat heartbeat segar, offline saat basi/tidak ada/rusak', async () => {
        let s = (await call('GET', '/api/status')).json; assert.equal(s.state, 'offline'); assert.equal(s.uptime, 0);
        const fresh = { connected: true, botNumber: '628', version: '1.2.3', startedAt: Date.now() - 125000, rss: 150, heapUsed: 70, heapTotal: 90, external: 5, pid: 1, updatedAt: Date.now() };
        fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify(fresh));
        s = (await call('GET', '/api/status')).json; assert.equal(s.state, 'online'); assert.ok(s.uptime >= 124 && s.uptime <= 130); assert.equal(s.version, '1.2.3');
        fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify({ ...fresh, connected: false }));
        assert.equal((await call('GET', '/api/status')).json.state, 'connecting');
        fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify({ ...fresh, updatedAt: Date.now() - 60000 }));
        s = (await call('GET', '/api/status')).json; assert.equal(s.state, 'offline'); assert.equal(s.connected, false); assert.equal(s.uptime, 0);
        fs.writeFileSync(env.BOT_STATUS_PATH, '{rusak'); assert.equal((await call('GET', '/api/status')).json.state, 'offline');
        fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify(fresh));
    });
    await t('health: level RAM mengikuti ambang auto-maintenance & riwayat tersedia', async () => {
        const h = (await call('GET', '/api/health')).json;
        assert.equal(h.level, 'normal'); assert.ok(Array.isArray(h.history)); assert.equal(h.thresholds.critical, 450);
        const base0 = { connected: true, startedAt: Date.now(), heapUsed: 1, heapTotal: 2, external: 0, pid: 1, updatedAt: Date.now() };
        for (const [rss, lv] of [[310, 'soft'], [400, 'medium'], [460, 'critical']]) {
            fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify({ ...base0, rss }));
            assert.equal((await call('GET', '/api/health')).json.level, lv);
        }
        fs.writeFileSync(env.BOT_STATUS_PATH, JSON.stringify({ ...base0, rss: 150, updatedAt: Date.now() }));
    });

    await t('stats & detail: 24 bucket per jam, urut, angka non-negatif', async () => {
        const { db, stmts } = require('../lib/db');
        const h = Math.floor(Date.now() / 3600000);
        stmts.bumpHourMessage.run(h); stmts.bumpHourMessage.run(h); stmts.bumpHourCommand.run(h);
        stmts.bumpUser.run('628111@s.whatsapp.net', 1, 1);
        const d = (await call('GET', '/api/stats/detail')).json;
        assert.equal(d.hourly.length, 24); assert.equal(d.hourly[23].hour_ts, h);
        assert.equal(d.hourly[23].messages, 2); assert.equal(d.hourly[23].commands, 1);
        assert.ok(d.hourly.every((x, i) => i === 0 || x.hour_ts === d.hourly[i - 1].hour_ts + 1));
        assert.equal((await call('GET', '/api/stats')).json.totalMessages, 1);
        db.prepare('DELETE FROM users').run();
    });

    await t('katalog perintah: akses mengikuti roles.js', async () => {
        const c = (await call('GET', '/api/commands')).json;
        const by = Object.fromEntries(c.commands.map((x) => [x.name, x]));
        assert.equal(c.commands.length, require('../lib/commandCatalog').COMMANDS.length);
        assert.equal(by.ping.access, 'public'); assert.equal(by.rugi.access, 'public'); assert.equal(by.kick.access, 'supervisor'); assert.equal(by.maintenance.access, 'coowner'); assert.equal(by.addsupervisor.access, 'coowner'); assert.equal(by.restart.access, 'owner'); assert.equal(by.backup.access, 'owner'); assert.equal(by.addcoowner.access, 'owner');
        assert.ok(c.commands.every((x) => c.categories.some((k) => k.id === x.category)));
    });

    await t('log sistem: membaca JSON pino, memfilter level & kata kunci, mengabaikan baris rusak', async () => {
        const day = new Date().toISOString().slice(0, 10);
        fs.writeFileSync(path.join(env.BOT_LOG_DIR, `bot-${day}.log`), [
            JSON.stringify({ level: 30, time: Date.now() - 3000, msg: 'Bot terhubung' }), 'bukan json',
            JSON.stringify({ level: 50, time: Date.now() - 2000, msg: 'Gagal kirim', code: 500 }), JSON.stringify({ level: 40, time: Date.now() - 1000, msg: 'RAM tinggi' }), ''].join('\n'));
        const all = (await call('GET', '/api/logs/system')).json.logs; assert.equal(all.length, 3); assert.equal(all[0].msg, 'RAM tinggi');
        assert.equal((await call('GET', '/api/logs/system?level=error')).json.logs.length, 1);
        assert.equal((await call('GET', '/api/logs/system?q=terhubung')).json.logs[0].msg, 'Bot terhubung');
        assert.equal((await call('GET', '/api/logs/system?limit=abc')).status, 200);
    });

    await t('rute /api tak dikenal → 404 JSON; moderasi, about, logs commands mengembalikan data', async () => {
        const r = await call('GET', '/api/tidak-ada'); assert.equal(r.status, 404); assert.ok(r.json.error);
        assert.ok(Array.isArray((await call('GET', '/api/logs/moderation')).json.kicks));
        const a = (await call('GET', '/api/about')).json; assert.ok(a.version); assert.ok(a.deps.express);
        assert.ok(Array.isArray((await call('GET', '/api/logs/commands')).json));
    });

    await t('config.json rusak → dashboard tetap hidup memakai default', async () => {
        const keep = fs.readFileSync(env.DASHBOARD_CONFIG_PATH, 'utf-8');
        fs.writeFileSync(env.DASHBOARD_CONFIG_PATH, '{ini rusak');
        assert.equal((await call('GET', '/api/config')).status, 200);
        fs.writeFileSync(env.DASHBOARD_CONFIG_PATH, keep);
    });

    await t('halaman statis & aset gambar tersedia; file lama (app.js, background.jpg) sudah tidak ada', async () => {
        for (const p of ['/', '/style.css', '/script.js', '/assets/columbina.jpg', '/assets/columbina-avatar.jpg', '/assets/nodkrai.jpg']) assert.equal((await fetch(base + p)).status, 200, p);
        assert.ok(!fs.existsSync(path.join(__dirname, '..', 'dashboard', 'public', 'app.js')));
    });

    await t('HTML: semua id yang dipakai script.js ada di index.html', async () => {
        const html = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'public', 'index.html'), 'utf-8');
        const js = fs.readFileSync(path.join(__dirname, '..', 'dashboard', 'public', 'script.js'), 'utf-8');
        const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
        const used = new Set([...js.matchAll(/\$\('#([A-Za-z0-9_-]+)'/g)].map((m) => m[1]));
        const missing = [...used].filter((i) => !ids.has(i) && i !== 'ramLegend'); // ramLegend dibuat dinamis
        assert.deepEqual(missing, []);
        const dup = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]).filter((v, i, a) => a.indexOf(v) !== i);
        assert.deepEqual(dup, []);
        const pages = [...js.matchAll(/^    (\w+): \{ title:/gm)].map((m) => m[1]);
        for (const p of pages) assert.ok(ids.has(`page-${p}`), `halaman ${p} tidak ada di HTML`);
        for (const a of html.matchAll(/data-page="(\w+)"/g)) assert.ok(pages.includes(a[1]), `menu ${a[1]} tanpa halaman`);
    });

    await t('unduh backup ditolak (403) bila dashboard tanpa password', async () => {
        const { status, json } = await call('GET', '/api/backup/download');
        assert.equal(status, 403);
        assert.match(json.error, /DASHBOARD_PASSWORD/);
    });

    server.close();

    // ---- proteksi password (proses terpisah) ----
    await t('proteksi password: 401 tanpa kredensial, 200 dengan kredensial benar, 401 jika salah', async () => {
        const port = 40000 + Math.floor(Math.random() * 10000);
        const child = spawn(process.execPath, [path.join(__dirname, '..', 'dashboard', 'server.js')], { env: { ...process.env, ...env, PORT: String(port), DASHBOARD_PASSWORD: 's3cret!', DASHBOARD_USER: 'rielku' }, stdio: 'ignore' });
        try {
            let up = false; for (let i = 0; i < 40 && !up; i++) { await new Promise((ok) => setTimeout(ok, 150)); try { up = (await fetch(`http://127.0.0.1:${port}/api/config`)).status > 0; } catch {} }
            assert.ok(up, 'server tidak naik');
            const u = `http://127.0.0.1:${port}`;
            assert.equal((await fetch(u + '/api/config')).status, 401);
            assert.equal((await fetch(u + '/')).status, 401);
            assert.equal((await fetch(u + '/uploads/x.png')).status, 401);
            const hdr = (s) => ({ headers: { Authorization: 'Basic ' + Buffer.from(s).toString('base64') } });
            assert.equal((await fetch(u + '/api/config', hdr('rielku:s3cret!'))).status, 200);
            assert.equal((await fetch(u + '/api/config', hdr('rielku:salah'))).status, 401);
            assert.equal((await fetch(u + '/api/config', hdr('admin:s3cret!'))).status, 401);
            assert.equal((await fetch(u + '/api/config', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).status, 401);
            // unduh backup: wajib login, hasilnya file gzip database
            assert.equal((await fetch(u + '/api/backup/download')).status, 401);
            const dl = await fetch(u + '/api/backup/download', hdr('rielku:s3cret!'));
            assert.equal(dl.status, 200);
            assert.match(dl.headers.get('content-disposition'), /attachment; filename="bot-backup-.*\.db\.gz"/);
            const bytes = Buffer.from(await dl.arrayBuffer());
            assert.ok(bytes[0] === 0x1f && bytes[1] === 0x8b, 'harus berupa gzip');
            assert.equal(require('zlib').gunzipSync(bytes).slice(0, 15).toString(), 'SQLite format 3');
        } finally { child.kill(); }
    });

    console.log(results.join('\n'));
    console.log(`\n${fail ? '❌' : '✅'} ${pass} lulus, ${fail} gagal`);
    fs.rmSync(TMP, { recursive: true, force: true });
    process.exit(fail ? 1 : 0);
})();
