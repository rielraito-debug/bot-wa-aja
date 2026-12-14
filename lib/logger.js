const pino = require('pino');
const path = require('path');
const fs = require('fs');

const LOG_DIR = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const today = new Date().toISOString().slice(0, 10);
const LOG_FILE = path.join(LOG_DIR, `bot-${today}.log`);

function createLogger(file) {
    const level = process.env.LOG_LEVEL || 'info';
    const transport = pino.transport({
        targets: [
            { target: 'pino/file', options: { destination: 1 }, level },
            { target: 'pino/file', options: { destination: file, mkdir: true }, level: 'debug' },
        ],
    });
    const instance = pino({ level, base: undefined, timestamp: () => `,"time":"${new Date().toISOString()}"` }, transport);
    return { instance, transport };
}

let current = createLogger(LOG_FILE);
const logger = current.instance;

// Rotate log setiap hari (buat file baru jika tanggal berubah)
let lastDate = today;
setInterval(() => {
    const cur = new Date().toISOString().slice(0, 10);
    if (cur !== lastDate) {
        lastDate = cur;
        const newFile = path.join(LOG_DIR, `bot-${cur}.log`);
        try {
            const old = current.transport;
            current = createLogger(newFile);
            Object.assign(logger, current.instance);
            old.end(); // tutup worker lama supaya RAM tidak menumpuk tiap hari
            logger.info({ file: newFile }, 'Log file rotated');
        } catch (e) {
            console.error('Log rotation error:', e.message);
        }
    }
}, 60_000).unref();

process.on('uncaughtException', (e) => {
    logger.error({ err: e.message, stack: e.stack }, 'uncaughtException');
});
process.on('unhandledRejection', (e) => {
    logger.error({ err: e?.message || String(e) }, 'unhandledRejection');
});

module.exports = logger;