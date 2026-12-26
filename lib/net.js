// Pengambilan data dari internet: batas waktu, batas ukuran, dan menolak alamat jaringan lokal
const dns = require('dns').promises;
const net = require('net');

const UA = { 'User-Agent': 'Mozilla/5.0' };

function isPrivate(ip) {
    if (net.isIPv6(ip)) {
        const v = ip.toLowerCase();
        if (v.startsWith('::ffff:')) return isPrivate(v.slice(7));
        return v === '::1' || v === '::' || /^f[cd]/.test(v) || /^fe[89ab]/.test(v);
    }
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128)
        || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168);
}

async function assertPublic(url) {
    const u = new URL(url);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('hanya link http/https');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const list = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
    if (list.some((x) => isPrivate(x.address))) throw new Error('alamat jaringan lokal tidak diizinkan');
}

// Untuk link dari pengguna: setiap pengalihan diperiksa ulang
async function safeFetch(url, maxHops = 6) {
    const chain = [url];
    for (let i = 0; i <= maxHops; i++) {
        await assertPublic(url);
        const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: UA });
        const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
        if (!next) return { res, url, chain };
        url = new URL(next, url).href;
        chain.push(url);
    }
    throw new Error('terlalu banyak pengalihan');
}

async function readText(res, max = 2_000_000) {
    const parts = [];
    let size = 0;
    for await (const chunk of res.body || []) {
        parts.push(chunk);
        size += chunk.length;
        if (size >= max) break;
    }
    return Buffer.concat(parts).toString('utf-8');
}

async function get(url, type = 'json') {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: UA });
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    return type === 'json' ? res.json() : res.text();
}

module.exports = { safeFetch, readText, get, isPrivate };
