// Skrip login pertama (pairing code) memakai Baileys RESMI (@whiskeysockets/baileys).
// Dipakai hanya untuk menautkan akun. Sesinya disimpan ke SESSION_DIR (default auth_info_baileys)
// dan setelah itu bot (index.js, fork ichigo-baileys) jalan seperti biasa dengan sesi yang sama.
//
// Cara pakai (bot harus mati dulu):
//   pkill node
//   rm -rf auth_info_baileys
//   node pair.js
// Kalau modul belum ada:  npm install @whiskeysockets/baileys --no-save
require('dotenv').config();
const fs = require('fs');
const pino = require('pino');
const { Boom } = require('@hapi/boom');

const SESSION_DIR = process.env.SESSION_DIR || 'auth_info_baileys';
const NUMBER = String(process.env.BOT_NUMBER || '').replace(/\D/g, '');
const MAX_ATTEMPTS = 3;

if (!NUMBER) {
    console.error('BOT_NUMBER di .env kosong. Isi dengan nomor WhatsApp (format 62..., tanpa + dan spasi).');
    process.exit(1);
}

const short = (node) => JSON.stringify(node, (k, v) => (v && v.type === 'Buffer') || Buffer.isBuffer(v) ? '<bin>' : v);

let attempts = 0;

async function main() {
    let baileys;
    try {
        baileys = await import('@whiskeysockets/baileys');
    } catch (e) {
        console.error('Modul @whiskeysockets/baileys belum terpasang. Jalankan: npm install @whiskeysockets/baileys --no-save');
        process.exit(1);
    }
    const makeWASocket = baileys.default;
    const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, makeCacheableSignalKeyStore, Browsers } = baileys;
    const logger = pino({ level: 'silent' });

    async function connect() {
        const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
        if (state.creds.registered) {
            console.log('Sesi sudah terdaftar di', SESSION_DIR, '- tidak perlu pairing. Jalankan bot: npm start');
            process.exit(0);
        }
        const { version } = await fetchLatestBaileysVersion();
        console.log('Versi WhatsApp Web:', version.join('.'));

        const sock = makeWASocket({
            version,
            auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
            logger,
            printQRInTerminal: false,
            browser: Browsers.ubuntu('Chrome'),
        });
        sock.ev.on('creds.update', saveCreds);

        // Tampilkan balasan error dari server WhatsApp (requestPairingCode tidak menunggu balasan, jadi penolakan tidak terlihat).
        try {
            sock.ws.on('CB:iq,type:error', (node) => console.log('[server error iq]', short(node)));
            sock.ws.on('CB:notification', (node) => {
                const t = node && node.attrs && node.attrs.type;
                if (t && /link_code|passkey|crsc/i.test(t)) console.log('[notifikasi]', t);
            });
        } catch (_) { /* abaikan kalau versi library tidak punya sock.ws */ }

        let asked = false;
        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;

            if (qr && !asked) {
                asked = true;
                try {
                    const code = await sock.requestPairingCode(NUMBER);
                    console.log(`\n🔗 KODE PAIRING untuk ${NUMBER}: ${String(code).match(/.{1,4}/g).join('-')}`);
                    console.log('   Buka WhatsApp yang login dengan nomor itu (WhatsApp Business kalau nomornya di sana)');
                    console.log('   Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon > ketik kode di atas\n');
                } catch (e) {
                    console.error('Gagal meminta kode pairing:', e.message);
                    if (/rate-overlimit|429/i.test(String(e.message))) {
                        console.error('\n⛔ WhatsApp membatasi permintaan kode pairing (429 rate-overlimit) untuk nomor/IP ini.');
                        console.error('   Berhenti supaya tidak memperpanjang pembatasan. Tunggu beberapa jam tanpa mencoba lagi,');
                        console.error('   lalu jalankan node pair.js SEKALI. Atau pakai login QR dari perangkat lain (kosongkan BOT_NUMBER).\n');
                        process.exit(2);
                    }
                    asked = false;
                }
            }

            if (connection === 'open') {
                console.log('\n✅ BERHASIL tertaut sebagai', sock.user && sock.user.id);
                console.log('   Sesi tersimpan di', SESSION_DIR, '. Sekarang jalankan bot: npm start\n');
                setTimeout(() => process.exit(0), 4000); // beri waktu creds tersimpan
            }

            if (connection === 'close') {
                const statusCode = lastDisconnect && lastDisconnect.error instanceof Boom ? lastDisconnect.error.output.statusCode : null;
                console.log('Koneksi putus, kode:', statusCode, '-', lastDisconnect && lastDisconnect.error && lastDisconnect.error.message);
                if (statusCode === DisconnectReason.restartRequired) {
                    // Normal tepat setelah pairing berhasil: sambung ulang dengan sesi yang sama.
                    return void connect().catch((e) => { console.error(e); process.exit(1); });
                }
                if (++attempts >= MAX_ATTEMPTS) {
                    console.error(`Pairing gagal ${MAX_ATTEMPTS} kali. Berhenti.`);
                    process.exit(1);
                }
                console.log('Mengulang dari awal dengan kode baru...');
                try { fs.rmSync(SESSION_DIR, { recursive: true, force: true }); } catch (_) {}
                setTimeout(() => connect().catch((e) => { console.error(e); process.exit(1); }), 3000);
            }
        });
    }

    await connect();
}

main().catch((e) => { console.error(e); process.exit(1); });
