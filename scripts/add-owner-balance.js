// CLI owner-only (lokal Termux): npm run saldo:owner -- <jumlah>
// Sinkronkan saldo lama dari JID nomor HP ke JID LID: npm run saldo:owner -- --sinkron
require('dotenv').config();
const fs = require('fs');
const path = require('path');

function parseAmount(value) {
    const raw = String(value || '');
    if (!/^(\d+|\d{1,3}([.,]\d{3})+)$/.test(raw)) return NaN;
    const amount = Number(raw.replace(/[.,]/g, ''));
    return Number.isSafeInteger(amount) && amount > 0 ? amount : NaN;
}

const syncOnly = process.argv[2] === '--sinkron';
const amount = syncOnly ? 0 : parseAmount(process.argv[2]);
if (!syncOnly && !Number.isSafeInteger(amount)) {
    console.error('Format: npm run saldo:owner -- <jumlah>');
    console.error('Sinkron saldo akun WhatsApp: npm run saldo:owner -- --sinkron');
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
const { db, stmts, MAX_BALANCE } = require('../lib/db');
const economy = require('../lib/economy');

try {
    const mappedLids = stmts.lidsByPn.all(ownerNumber).map((row) => row.lid);
    const targetJid = mappedLids.length ? mappedLids[0] + '@s.whatsapp.net' : phoneJid;
    economy.ensureUser(targetJid);

    let migrated = 0;
    if (targetJid !== phoneJid) {
        const source = stmts.getEconomy.get(phoneJid);
        const target = stmts.getEconomy.get(targetJid);
        const sourceBalance = source?.balance || 0;
        const room = Math.max(0, MAX_BALANCE - (target?.balance || 0) - (target?.bank || 0));
        migrated = Math.min(sourceBalance, room);

        if (migrated > 0) {
            db.transaction(() => {
                db.prepare('UPDATE economy SET balance = balance + ? WHERE user_jid = ?').run(migrated, targetJid);
                db.prepare('UPDATE economy SET balance = balance - ? WHERE user_jid = ?').run(migrated, phoneJid);
            })();
        }
    }

    if (syncOnly) {
        const finalBalance = economy.getBalance(targetJid);
        console.log('=== SINKRON SALDO OWNER ===');
        console.log('Database : ' + path.resolve(process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data'), 'bot.db'));
        console.log('Owner : ' + ownerNumber);
        console.log('Akun bot : ' + targetJid);
        console.log('LID terhubung : ' + (mappedLids.length ? 'YA' : 'TIDAK'));
        console.log('Saldo dipindahkan : ' + migrated.toLocaleString('id-ID'));
        console.log('Saldo yang dibaca bot : ' + finalBalance.toLocaleString('id-ID'));
        if (!mappedLids.length) console.log('Tidak ada pemetaan LID untuk nomor ini. Pastikan bot dan CLI memakai folder/database yang sama, lalu kirim .saldo sekali lagi dan ulangi sinkronisasi.');
        if (migrated < (stmts.getEconomy.get(phoneJid)?.balance || 0) + migrated) console.log('Catatan: pemindahan dibatasi ruang saldo maksimum.');
    } else {
        const before = economy.getBalance(targetJid);
        economy.addBalance(targetJid, amount);
        const after = economy.getBalance(targetJid);
        const added = after - before;

        console.log('=== TAMBAH SALDO OWNER ===');
        console.log('Owner : ' + ownerNumber);
        console.log('Akun bot : ' + targetJid);
        console.log('Saldo awal : ' + before.toLocaleString('id-ID'));
        console.log('Diminta : ' + amount.toLocaleString('id-ID'));
        console.log('Berhasil ditambahkan : ' + added.toLocaleString('id-ID'));
        console.log('Saldo akhir : ' + after.toLocaleString('id-ID'));
        if (added < amount) console.log('Catatan: penambahan dibatasi MAX_BALANCE atau ruang saldo yang tersedia.');
    }
} catch (error) {
    console.error('Gagal memproses saldo:', error.message);
    process.exitCode = 1;
} finally {
    db.close();
}
