// Unduh video dari link TikTok / Instagram / YouTube (butuh yt-dlp; TikTok punya cadangan tanpa yt-dlp)
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('./logger');

const exec = promisify(execFile);
const MAX_MB = 60;
const MAX_ACTIVE = 2;
let active = 0;

const SITES = {
    tiktok: { label: 'TikTok', hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'], format: 'best[ext=mp4]/best' },
    ig: { label: 'Instagram', hosts: ['instagram.com', 'instagr.am'], format: 'best[ext=mp4]/best' },
    yt: { label: 'YouTube', hosts: ['youtube.com', 'youtu.be', 'm.youtube.com', 'music.youtube.com'], format: 'best[height<=480][ext=mp4]/best[height<=480]/best', filter: 'duration<=900' },
};

// Hanya https dan hanya host yang sesuai (subdomain boleh)
function validUrl(site, raw) {
    let u;
    try { u = new URL(raw); } catch { return null; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    const ok = SITES[site].hosts.some((h) => host === h || host.endsWith(`.${h}`));
    return ok ? u.href : null;
}

async function viaYtDlp(site, url, dir) {
    const s = SITES[site];
    const args = ['--no-playlist', '--no-warnings', '--max-filesize', `${MAX_MB}M`, '-f', s.format, '-o', path.join(dir, 'video.%(ext)s')];
    if (s.filter) args.push('--match-filter', s.filter);
    args.push(url);
    await exec('yt-dlp', args, { timeout: 150_000, maxBuffer: 5 * 1024 * 1024 });
    const file = fs.readdirSync(dir).find((f) => f.startsWith('video.'));
    if (!file) throw new Error('video tidak ditemukan (mungkin terlalu besar/panjang)');
    return fs.readFileSync(path.join(dir, file));
}

async function viaTikwm(url) {
    const res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(20_000) });
    const json = await res.json();
    const link = json?.data?.play;
    if (!link) throw new Error('TikTok tidak ditemukan');
    const vid = await fetch(link, { signal: AbortSignal.timeout(90_000) });
    const buf = Buffer.from(await vid.arrayBuffer());
    if (buf.length > MAX_MB * 1048576) throw new Error('video terlalu besar');
    return buf;
}

function command(site) {
    return async (sock, msg, args) => {
        const from = msg.key.remoteJid;
        const raw = (args[0] || '').trim();
        const info = msg.message?.extendedTextMessage?.contextInfo;
        const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
        const found = raw || (quoted.match(/https?:\/\/\S+/) || [])[0] || '';
        const url = validUrl(site, found);
        if (!url) {
            return sock.sendMessage(from, { text: `❌ Format: *.${site} [link ${SITES[site].label}]*\nBisa juga reply pesan yang berisi link.` });
        }
        if (active >= MAX_ACTIVE) return sock.sendMessage(from, { text: '⏳ Bot sedang memproses unduhan lain. Coba lagi sebentar.' });

        active++;
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
        try {
            await sock.sendMessage(from, { text: `⏬ Mengunduh dari ${SITES[site].label}...` });
            let buf;
            try {
                buf = await viaYtDlp(site, url, dir);
            } catch (e) {
                logger.warn({ err: String(e.message).slice(0, 200), site }, 'yt-dlp gagal');
                if (site !== 'tiktok') throw e;
                buf = await viaTikwm(url);
            }
            await sock.sendMessage(from, { video: buf, mimetype: 'video/mp4', caption: `✅ ${SITES[site].label}` }, { quoted: msg });
        } catch (e) {
            logger.error({ err: String(e.message).slice(0, 200), site }, 'Unduh gagal');
            const hint = site === 'ig' ? ' Instagram sering butuh login; coba link postingan publik.' : site === 'yt' ? ' Maksimal 15 menit & 60 MB.' : '';
            await sock.sendMessage(from, { text: `❌ Gagal mengunduh. Pastikan link benar dan *yt-dlp* terpasang.${hint}` }).catch(() => {});
        } finally {
            active--;
            try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
        }
    };
}

// Audio YouTube: m4a langsung (tanpa ffmpeg); kalau tidak ada, coba ekstrak mp3 (butuh ffmpeg)
async function cmdYtmp3(sock, msg, args) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage?.conversation || info?.quotedMessage?.extendedTextMessage?.text || '';
    const found = (args[0] || '').trim() || (quoted.match(/https?:\/\/\S+/) || [])[0] || '';
    const url = validUrl('yt', found);
    if (!url) return sock.sendMessage(from, { text: '❌ Format: *.ytmp3 [link YouTube]*\nBisa juga reply pesan yang berisi link.' });
    if (active >= MAX_ACTIVE) return sock.sendMessage(from, { text: '⏳ Bot sedang memproses unduhan lain. Coba lagi sebentar.' });

    active++;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-'));
    try {
        await sock.sendMessage(from, { text: '🎵 Mengunduh audio...' });
        const base = ['--no-playlist', '--no-warnings', '--max-filesize', '40M', '--match-filter', 'duration<=900', '-o', path.join(dir, 'audio.%(ext)s')];
        let mime = 'audio/mp4';
        try {
            await exec('yt-dlp', [...base, '-f', 'bestaudio[ext=m4a]', url], { timeout: 150_000, maxBuffer: 5 * 1024 * 1024 });
        } catch (e) {
            if (e.code === 'ENOENT') throw e;
            await exec('yt-dlp', [...base, '-x', '--audio-format', 'mp3', url], { timeout: 180_000, maxBuffer: 5 * 1024 * 1024 });
            mime = 'audio/mpeg';
        }
        const file = fs.readdirSync(dir).find((f) => f.startsWith('audio.'));
        if (!file) throw new Error('audio tidak ditemukan (mungkin terlalu panjang/besar)');
        await sock.sendMessage(from, { audio: fs.readFileSync(path.join(dir, file)), mimetype: mime }, { quoted: msg });
    } catch (e) {
        logger.error({ err: String(e.message).slice(0, 200) }, 'ytmp3 gagal');
        await sock.sendMessage(from, { text: '❌ Gagal mengunduh audio. Pastikan link benar dan *yt-dlp* terpasang (maks 15 menit & 40 MB).' }).catch(() => {});
    } finally {
        active--;
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

module.exports = { cmdYtmp3, cmdTiktok: command('tiktok'), cmdInstagram: command('ig'), cmdYoutube: command('yt'), validUrl };
