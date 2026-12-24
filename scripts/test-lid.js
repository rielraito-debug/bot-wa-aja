// Tes: pemetaan LID yang bentrok ditolak, dan scripts/lid-fix.js bekerja. Jalankan: npm run test:lid
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lid-test-'));
process.env.BOT_DATA_DIR = dir; process.env.LOG_LEVEL = 'silent';
const assert = require('assert');
const { db, stmts } = require('../lib/db');
const roles = require('../lib/roles');

roles.rememberLid('111@lid', '6281@s.whatsapp.net');
roles.rememberLid('222@lid', '6281@s.whatsapp.net');   // nomor sama, LID lain -> ditolak
assert.deepStrictEqual(stmts.lidsByPn.all('6281').map((r) => r.lid), ['111']);
roles.rememberLid('111@lid', '6299@s.whatsapp.net');   // LID yang sama minta pindah nomor -> ditolak
assert.strictEqual(stmts.allLids.all().find((r) => r.lid === '111').pn, '6281');
roles.rememberLid('333@lid', '6277@s.whatsapp.net');   // pemetaan normal tetap jalan
assert.strictEqual(stmts.allLids.all().find((r) => r.lid === '333').pn, '6277');
roles.rememberLid('111@lid');                          // tanpa nomor: tidak mengubah apa pun
assert.strictEqual(stmts.allLids.all().find((r) => r.lid === '111').pn, '6281');

// data lama yang sudah salah: dua LID untuk satu nomor, dibereskan oleh skrip
db.prepare("INSERT INTO lid_map (lid, pn) VALUES ('999', '6281')").run();
stmts.createEconomy.run('999@s.whatsapp.net');
db.prepare("UPDATE economy SET balance=3690000 WHERE user_jid='999@s.whatsapp.net'").run();
const run = (...a) => execFileSync('node', [path.join(__dirname, 'lid-fix.js'), ...a], { env: process.env, encoding: 'utf8' });
const list = run();
assert(list.includes('Nomor 6281') && list.includes('LID 999') && list.includes('dompet 3690000'), list);
assert(run('unlink', '999').includes('diputus'));
assert(run().includes('Tidak ada nomor'));
assert(run('hapus-uang', '999').includes('dompet 3690000'));
assert.strictEqual(db.prepare("SELECT * FROM economy WHERE user_jid='999@s.whatsapp.net'").get(), undefined);
console.log('✅ Semua tes lid lolos');
