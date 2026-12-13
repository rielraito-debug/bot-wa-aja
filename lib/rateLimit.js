const autoMaintenance = require('./autoMaintenance');

const buckets = new Map();
const DEFAULT_MS = parseInt(process.env.RATE_LIMIT_MS || '3000', 10);

function check(userJid, command, cooldownMs = DEFAULT_MS) {
    const key = `${userJid}:${command}`;
    const now = Date.now();
    const last = buckets.get(key) || 0;
    if (now - last < cooldownMs) {
        return { allowed: false, remainingMs: cooldownMs - (now - last) };
    }
    buckets.set(key, now);
    return { allowed: true, remainingMs: 0 };
}

function reset(userJid, command) {
    buckets.delete(`${userJid}:${command}`);
}

setInterval(() => {
    const now = Date.now();
    for (const [key, ts] of buckets.entries()) {
        if (now - ts > 60_000) buckets.delete(key);
    }
}, 60_000).unref();

autoMaintenance.registerCleanup('rate-limit-buckets', () => buckets.clear());

module.exports = { check, reset };