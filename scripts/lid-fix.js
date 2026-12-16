// Rapikan pemetaan ID tersembunyi (LID) yang salah, dan hapus uang sebuah ID.
//   node scripts/lid-fix.js                  -> daftar nomor yang terhubung ke lebih dari satu LID (beserta saldo)
//   node scripts/lid-fix.js unlink <lid>     -> putuskan LID itu dari nomor HP (uang tidak diubah)
//   node scripts/lid-fix.js hapus-uang <lid> -> hapus uang LID itu (saldo, bank, rapor judi); inventory tidak disentuh
// Matikan bot dulu sebelum menjalankan, lalu nyalakan lagi (pemetaan juga tersimpan di memori bot).
const { db, stmts } = require('../lib/db');

const [cmd, arg] = process.argv.slice(2);
const key = (lid) => `${String(lid).replace(/\D/g, '')}@s.whatsapp.net`;
const saldo = (lid) => db.prepare('SELECT balance, bank FROM economy WHERE user_jid=?').get(key(lid));
const fmt = (e) => (e ? `dompet ${e.balance}, bank ${e.bank}` : 'tidak ada data uang');

if (!cmd) {
    const dup = db.prepare('SELECT pn FROM lid_map WHERE pn IS NOT NULL GROUP BY pn HAVING COUNT(*) > 1').all();
    if (!dup.length) console.log('✅ Tidak ada nomor yang terhubung ke lebih dari satu LID.');
    for (const { pn } of dup) {
        console.log(`\nNomor ${pn} terhubung ke ${stmts.lidsByPn.all(pn).length} LID:`);
        for (const { lid } of stmts.lidsByPn.all(pn)) console.log(`  LID ${lid} — ${fmt(saldo(lid))}`);
    }
    if (dup.length) console.log('\nSatu LID biasanya milikmu, yang lain salah sambung. Putuskan yang salah:\n  node scripts/lid-fix.js unlink <lid>');
} else if (cmd === 'unlink' && arg) {
    const r = db.prepare('UPDATE lid_map SET pn=NULL WHERE lid=?').run(String(arg).replace(/\D/g, ''));
    console.log(r.changes ? `✅ LID ${arg} diputus dari nomor HP.` : `❌ LID ${arg} tidak ada di lid_map.`);
} else if (cmd === 'hapus-uang' && arg) {
    const before = saldo(arg);
    const k = key(arg);
    db.transaction(() => { stmts.deleteEconomy.run(k); stmts.deleteJudiStats.run(k); stmts.delCooldown.run(k, 'work'); })();
    console.log(`✅ Uang ${arg} dihapus (sebelumnya: ${fmt(before)}).`);
} else {
    console.log('Perintah: (kosong) | unlink <lid> | hapus-uang <lid>');
    process.exitCode = 1;
}
