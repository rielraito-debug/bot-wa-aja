// CLI owner-only (lokal Termux): npm run saldo:owner -- <jumlah>
require('dotenv').config();
const fs = require('fs');
const path = require('path');

function parseAmount(value) {
    const raw = String(value || '');
    if (!/^(\\d+|\\d{1,3}([.,]\\d{3})+)$/.test(raw)) return NaN;
    const amount = Number(raw.replace(/[.,]/g, ''));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : NaN;
}

const amount = parseAmount(process.argv[2]);
if (!Number.isSafeInteger(amount)) {
    console.error('Format: npm run saldo:owner -- <jumlah>');
    console.error('Contoh: npm run saldo:owner -- 1000000');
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

const ownerNumber = String(process.env.OWNER_NUMBER || config.owner?.number || '').replace(/\\D/g, '');
if (!ownerNumber) {
    console.error('Nomor owner belum diatur. Isi OWNER_NUMBER di .env atau owner.number di dashboard/config.json.');
    process.exit(1);
}

const ownerJid = ownerNumber + '@s.whatsapp.net';
const { db } = require('../lib/db');
const economy = require('../lib/economy');

try {
    const before = economy.getBalance(ownerJid);
    economy.addBalance(ownerJid, amount);
    const after = economy.getBalance(ownerJid);
    const added = after - before;

    console.log('=== TAMBAH SALDO OWNER ===');
    console.log('Owner : ' + ownerNumber);
    console.log('Saldo awal : ' + before.toLocaleString('id-ID'));
    console.log('Diminta : ' + amount.toLocaleString('id-ID'));
    console.log('Berhasil ditambahkan : ' + added.toLocaleString('id-ID'));
    console.log('Saldo akhir : ' + after.toLocaleString('id-ID'));
    if (added < amount) console.log('Catatan: penambahan dibatasi MAX_BALANCE atau ruang saldo yang tersedia.');
} catch (error) {
    console.error('Gagal menambah saldo:', error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
