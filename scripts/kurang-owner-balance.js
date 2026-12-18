// CLI owner-only (lokal Termux): npm run saldo:kurang -- <jumlah>
// Kebalikan dari saldo:owner. Saldo dikurangi paling banyak sampai 0, tidak dibuat minus.
require('dotenv').config();
const fs = require('fs');
const path = require('path');

function parseAmount(value) {
    const raw = String(value || '');
    if (!/^(\d+|\d{1,3}([.,]\d{3})+)$/.test(raw)) return NaN;
    const amount = Number(raw.replace(/[.,]/g, ''));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : NaN;
}

const amount = parseAmount(process.argv[2]);
if (!Number.isSafeInteger(amount)) {
    console.error('Format: npm run saldo:kurang -- <jumlah>');
    console.error('Contoh : npm run saldo:kurang -- 5000000');
    process.exit(1);
}

const configPath = path.join(__dirname, '..', 'dashboard', 'config.json');
let config = {};
try {
    if (fs.existsSync(configPath)) config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
} catch (error) {
    console.error('Gagal membaca dashboard/config.json:', error.message);
    process.exit(1);
}

const ownerNumber = String(process.env.OWNER_NUMBER || config.owner?.number || '').replace(/\D/g, '');
if (!ownerNumber) {
    console.error('Nomor owner belum diatur. Isi OWNER_NUMBER di .env atau owner.number di dashboard/config.json.');
    process.exit(1);
}

const phoneJid = ownerNumber + '@s.whatsapp.net';
const { db, stmts } = require('../lib/db');
const economy = require('../lib/economy');

try {
    // Akun yang dipilih sama persis dengan saldo:owner (utamakan JID LID kalau sudah terhubung)
    const mappedLids = stmts.lidsByPn.all(ownerNumber).map((row) => row.lid);
    const targetJid = mappedLids.length ? mappedLids[0] + '@s.whatsapp.net' : phoneJid;
    economy.ensureUser(targetJid);

    const before = economy.getBalance(targetJid);
    // Satu UPDATE atomik: kurangi sebesar min(jumlah, saldo), jadi aman walau bot sedang berjalan
    db.prepare('UPDATE economy SET balance = balance - MIN(?, MAX(balance, 0)) WHERE user_jid = ?').run(amount, targetJid);
    const after = economy.getBalance(targetJid);
    const removed = before - after;

    console.log('=== KURANGI SALDO OWNER ===');
    console.log('Owner : ' + ownerNumber);
    console.log('Akun bot : ' + targetJid);
    console.log('Saldo awal : ' + before.toLocaleString('id-ID'));
    console.log('Diminta : ' + amount.toLocaleString('id-ID'));
    console.log('Berhasil dikurangi : ' + removed.toLocaleString('id-ID'));
    console.log('Saldo akhir : ' + after.toLocaleString('id-ID'));
    if (removed < amount) console.log('Catatan: pengurangan dibatasi sampai saldo 0 (saldo tidak dibuat minus).');
} catch (error) {
    console.error('Gagal memproses saldo:', error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
