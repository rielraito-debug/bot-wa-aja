const { execFile } = require('child_process');
const { promisify } = require('util');
const logger = require('./logger');

const exec = promisify(execFile);

async function searchYouTube(keyword, max = 5) {
    if (!keyword || keyword.trim().length === 0) throw new Error('Kata kunci kosong.');
    try {
        const { stdout } = await exec('yt-dlp', [
            `ytsearch${max}:${keyword}`, '--dump-json', '--no-warnings', '--flat-playlist', '--skip-download'
        ], { maxBuffer: 10 * 1024 * 1024, timeout: 30_000 });

        return stdout.trim().split('\n').filter(Boolean).map((line) => {
            const j = JSON.parse(line);
            return {
                title: j.title || '(tanpa judul)',
                url: j.url || j.webpage_url || `https://youtu.be/${j.id}`,
                duration: j.duration || 0,
                uploader: j.uploader || j.channel || '-',
            };
        });
    } catch (e) {
        logger.error({ err: e.message }, 'yt-dlp error');
        throw new Error('Gagal mencari video. Pastikan yt-dlp terinstal.');
    }
}

async function cmdVideoSearch(sock, msg, args) {
    const from = msg.key.remoteJid;
    const keyword = args.join(' ').trim();
    
    if (!keyword) return sock.sendMessage(from, { text: '❌ Format: .video [kata kunci]\nContoh: .video lofi hip hop' });

    await sock.sendMessage(from, { text: '🔎 Mencari video...' });
    try {
        const results = await searchYouTube(keyword, 5);
        if (results.length === 0) return sock.sendMessage(from, { text: '❌ Tidak ada hasil.' });
        
        let txt = `🎬 *Hasil pencarian: "${keyword}"*\n\n`;
        results.forEach((r, i) => {
            const dur = r.duration ? `${Math.floor(r.duration / 60)}:${String(r.duration % 60).padStart(2, '0')}` : '-';
            txt += `${i + 1}. *${r.title}*\n   👤 ${r.uploader} | ⏱️ ${dur}\n   🔗 ${r.url}\n\n`;
        });
        await sock.sendMessage(from, { text: txt });
    } catch (e) {
        await sock.sendMessage(from, { text: `❌ ${e.message}` });
    }
}

module.exports = { searchYouTube, cmdVideoSearch };