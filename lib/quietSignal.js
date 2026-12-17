// libsignal mencetak stack trace panjang ke console tiap ada pesan yang gagal didekripsi
// ("Bad MAC", dll). Itu biasanya terjadi karena sesi enkripsi kontak/grup tertentu tidak sinkron
// dan tidak merusak bot. Di sini log-nya diringkas jadi satu baris per menit.
const NOISE = /^(Session error|Failed to decrypt|Closing session|Removing old closed session|Closing open session|Opening session|Migrating session|Decrypted message with closed session)/;
let count = 0; let timer = null;

function flush() {
    timer = null;
    if (!count) return;
    const n = count; count = 0;
    try { require('./logger').warn({ jumlah: n }, `⚠️ ${n} pesan gagal didekripsi (Bad MAC / sesi tidak sinkron) — diabaikan`); } catch { /* abaikan */ }
}

function wrap(method) {
    const orig = console[method].bind(console);
    console[method] = (...args) => {
        const first = typeof args[0] === 'string' ? args[0] : '';
        if (NOISE.test(first)) {
            if (/Bad MAC|Session error/.test(first + ' ' + String(args[1] || ''))) {
                count++;
                if (!timer) { timer = setTimeout(flush, 60_000); timer.unref?.(); }
            }
            return;
        }
        // stack trace lanjutan dari libsignal (Error: Bad MAC)
        if (args[0] instanceof Error && /Bad MAC/.test(args[0].message)) { count++; if (!timer) { timer = setTimeout(flush, 60_000); timer.unref?.(); } return; }
        orig(...args);
    };
}

['log', 'info', 'warn', 'error'].forEach(wrap);
module.exports = { flush, NOISE };
