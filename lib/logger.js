const pino = require('pino');
const path = require('path');
const fs = require('fs');

const LOG_DIR = path.join(__dirname, '..', 'logs');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

const today = new Date().toISOString().slice(0, 10);
const LOG_FILE = path.join(LOG_DIR, `bot-${today}.log`);

const targets = [
    {
        target: 'pino/file',
        options: { destination: 1 },
        level: process.env.LOG_LEVEL || 'info',
    },
    {
        target: 'pino/file',
        options: { destination: LOG_FILE, mkdir: true },
        level: 'debug',
    },
];

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    transport: { targets },
    base: undefined,
    timestamp: () => `,"time":"${new Date().toISOString()}"`,
});

// Rotate log setiap hari (buat file baru jika tanggal berubah)
let lastDate = today;
setInterval(() => {
    const cur = new Date().toISOString().slice(0, 10);
    if (cur !== lastDate) {
        lastDate = cur;
        const newFile = path.join(LOG_DIR, `bot-${cur}.log`);
        try {
            const newLogger = pino({
                level: process.env.LOG_LEVEL || 'info',
                transport: {
                    targets: [
                        { target: 'pino/file', options: { destination: 1 } },
                        { target: 'pino/file', options: { destination: newFile, mkdir: true } },
                    ],
                },
                base: undefined,
            });
            Object.assign(logger, newLogger);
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