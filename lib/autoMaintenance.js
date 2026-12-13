const os = require('os');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const THRESHOLDS = {
    SOFT_MB: parseInt(process.env.MEM_SOFT_MB || '250', 10),
    MEDIUM_MB: parseInt(process.env.MEM_MEDIUM_MB || '300', 10),
    CRITICAL_MB: parseInt(process.env.MEM_CRITICAL_MB || '350', 10),
};

const CHECK_INTERVAL_MS = parseInt(process.env.MEM_CHECK_INTERVAL_SEC || '30', 10) * 1000;
const NOTIFY_COOLDOWN_MS = parseInt(process.env.MEM_NOTIFY_COOLDOWN_SEC || '600', 10) * 1000;

let intervalHandle = null;
let notifier = null;
let cleanupHooks = [];
let lastNotifyAt = 0;
let checking = false;
let lastSnapshot = null;

function setNotifier(fn) {
    if (typeof fn === 'function') notifier = fn;
}

function registerCleanup(name, fn) {
    if (typeof fn === 'function') {
        cleanupHooks.push({ name, fn });
    }
}

async function notifyOwner(text) {
    if (!notifier) return;
    const now = Date.now();
    if (now - lastNotifyAt < NOTIFY_COOLDOWN_MS) return;
    lastNotifyAt = now;
    try {
        await notifier(text);
        logger.info('Owner notified via WA (Memory Alert)');
    } catch (e) {
        logger.warn({ err: e.message }, 'notifyOwner gagal');
    }
}

function getMemoryMB() {
    const m = process.memoryUsage();
    return {
        rss: Math.round(m.rss / 1024 / 1024),
        heapTotal: Math.round(m.heapTotal / 1024 / 1024),
        heapUsed: Math.round(m.heapUsed / 1024 / 1024),
        external: Math.round(m.external / 1024 / 1024),
        arrayBuffers: Math.round(m.arrayBuffers / 1024 / 1024),
    };
}

function getSystemMemoryMB() {
    const total = Math.round(os.totalmem() / 1024 / 1024);
    const free = Math.round(os.freemem() / 1024 / 1024);
    return { total, free, used: total - free };
}

function forceGC() {
    if (typeof global.gc === 'function') {
        try { global.gc(); return true; } catch (e) {}
    }
    return false;
}

async function runCleanupHooks(level) {
    for (const { name, fn } of cleanupHooks) {
        try { await fn(level); } catch (e) {}
    }
}

async function pruneLogs(keepDays = 7) {
    const LOG_DIR = path.join(__dirname, '..', 'logs');
    if (!fs.existsSync(LOG_DIR)) return 0;
    const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    let deleted = 0;
    for (const f of fs.readdirSync(LOG_DIR)) {
        const fp = path.join(LOG_DIR, f);
        try {
            const st = fs.statSync(fp);
            if (st.isFile() && st.mtimeMs < cutoff) { fs.unlinkSync(fp); deleted++; }
        } catch {}
    }
    return deleted;
}

async function sqliteMaintenance() {
    try {
        const { db } = require('./db');
        db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {}
}

async function sharpMaintenance() {
    try {
        const sharp = require('sharp');
        sharp.cache(false);
        sharp.concurrency(1);
    } catch {}
}

async function softCleanup() {
    logger.info('🧹 SOFT cleanup');
    await runCleanupHooks('soft');
    forceGC();
}

async function mediumCleanup() {
    logger.warn('🧹 MEDIUM cleanup');
    await runCleanupHooks('medium');
    await pruneLogs(7);
    await sqliteMaintenance();
    await sharpMaintenance();
    forceGC();
}

async function criticalCleanup(reason) {
    logger.error({ reason }, '🚨 CRITICAL cleanup — akan restart');
    await mediumCleanup();

    const mem = getMemoryMB();
    const sys = getSystemMemoryMB();

    try {
        await Promise.race([
            notifyOwner(`🚨 *MEMORY CRITICAL*\n\n📊 Bot RSS: *${mem.rss} MB*\n💻 Sistem: ${sys.used}/${sys.total} MB\n📌 Alasan: ${reason}\n\n⏳ Bot akan *restart otomatis* dalam 5 detik.`),
            new Promise((r) => setTimeout(r, 3000)),
        ]);
    } catch {}

    await new Promise((r) => setTimeout(r, 2000));

    try {
        const { db } = require('./db');
        db.pragma('wal_checkpoint(TRUNCATE)');
        db.close();
    } catch (e) {}

    logger.error({ rss: mem.rss, reason }, 'Exit untuk restart');
    process.exit(1);
}

async function checkMemory() {
    if (checking) return;
    checking = true;
    try {
        const mem = getMemoryMB();
        const rss = mem.rss;
        const sys = getSystemMemoryMB();
        lastSnapshot = { ...mem, timestamp: Date.now() };

        if (rss >= THRESHOLDS.CRITICAL_MB) {
            await criticalCleanup(`RSS ${rss}MB ≥ critical ${THRESHOLDS.CRITICAL_MB}MB`);
            return;
        }

        if (rss >= THRESHOLDS.MEDIUM_MB) {
            await mediumCleanup();
            await notifyOwner(`⚠️ *Memory tinggi*\n\n📊 Bot RSS: *${rss} MB*\n💻 Sistem: ${sys.used}/${sys.total} MB\n\n🧹 Cleanup agresif dijalankan.`);
            return;
        }

        if (rss >= THRESHOLDS.SOFT_MB) {
            await softCleanup();
            return;
        }
    } catch (e) {
        logger.error({ err: e.message }, 'checkMemory error');
    } finally {
        checking = false;
    }
}

function start() {
    if (intervalHandle) return;
    logger.info({ thresholds: THRESHOLDS }, '🧹 Auto-maintenance START');
    intervalHandle = setInterval(() => { checkMemory().catch(() => {}); }, CHECK_INTERVAL_MS);
}

function stop() {
    if (intervalHandle) {
        clearInterval(intervalHandle);
        intervalHandle = null;
    }
}

function getStatus() {
    const mem = getMemoryMB();
    const sys = getSystemMemoryMB();
    let level = 'normal';
    if (mem.rss >= THRESHOLDS.CRITICAL_MB) level = 'critical';
    else if (mem.rss >= THRESHOLDS.MEDIUM_MB) level = 'medium';
    else if (mem.rss >= THRESHOLDS.SOFT_MB) level = 'soft';

    return { level, mem, sys, thresholds: THRESHOLDS, lastCheck: lastSnapshot?.timestamp || null };
}

module.exports = {
    start, stop, setNotifier, registerCleanup,
    getMemoryMB, getSystemMemoryMB, getStatus, forceGC, THRESHOLDS,
};