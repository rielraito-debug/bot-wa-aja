const { stmts } = require('./db');
const logger = require('./logger');

const SPOTIFY_AUTH = 'https://accounts.spotify.com';
const SPOTIFY_API = 'https://api.spotify.com/v1';

function getCredentials() {
    return {
        clientId: process.env.SPOTIFY_CLIENT_ID,
        clientSecret: process.env.SPOTIFY_CLIENT_SECRET,
        redirectUri: process.env.SPOTIFY_REDIRECT_URI,
    };
}

function isConfigured() {
    const { clientId, clientSecret, redirectUri } = getCredentials();
    return !!(clientId && clientSecret && redirectUri);
}

function saveTokens(tokens) { stmts.setKv.run('spotify_tokens', JSON.stringify(tokens)); }
function loadTokens() {
    const row = stmts.getKv.get('spotify_tokens');
    if (!row) return null;
    try { return JSON.parse(row.value); } catch { return null; }
}

async function refreshAccessToken() {
    const tokens = loadTokens();
    if (!tokens?.refresh_token) throw new Error('Belum login Spotify.');
    const { clientId, clientSecret } = getCredentials();
    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

    const res = await fetch(`${SPOTIFY_AUTH}/api/token`, {
        method: 'POST',
        headers: { 'Authorization': `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token }),
    });
    
    if (!res.ok) throw new Error(`Refresh token gagal: ${res.status}`);
    const data = await res.json();
    const newTokens = { ...tokens, access_token: data.access_token, expires_at: Date.now() + data.expires_in * 1000, refresh_token: data.refresh_token || tokens.refresh_token };
    saveTokens(newTokens);
    return newTokens;
}

async function getValidAccessToken() {
    let tokens = loadTokens();
    if (!tokens) throw new Error('Belum login Spotify.');
    if (Date.now() >= (tokens.expires_at || 0) - 30_000) tokens = await refreshAccessToken();
    return tokens.access_token;
}

async function spotifyFetch(endpoint, options = {}) {
    const token = await getValidAccessToken();
    const res = await fetch(`${SPOTIFY_API}${endpoint}`, {
        ...options,
        headers: { ...(options.headers || {}), 'Authorization': `Bearer ${token}` },
    });
    if (res.status === 204) return null;
    if (!res.ok) throw new Error(`Spotify ${res.status}: ${await res.text()}`);
    return res.json();
}

const play = () => spotifyFetch('/me/player/play', { method: 'PUT' });
const pause = () => spotifyFetch('/me/player/pause', { method: 'PUT' });
const next = () => spotifyFetch('/me/player/next', { method: 'POST' });
const previous = () => spotifyFetch('/me/player/previous', { method: 'POST' });
const getPlayback = () => spotifyFetch('/me/player');
const search = (q) => spotifyFetch(`/search?q=${encodeURIComponent(q)}&type=track&limit=5`);
const playTrack = (uri) => spotifyFetch('/me/player/play', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ uris: [uri] }) });

async function cmdSpotify(sock, msg, args) {
    const from = msg.key.remoteJid;
    if (!isConfigured()) return sock.sendMessage(from, { text: '⚠️ Spotify belum dikonfigurasi.' });

    const sub = (args[0] || '').toLowerCase();
    try {
        switch (sub) {
            case 'play': await play(); return sock.sendMessage(from, { text: '▶️ Playing...' });
            case 'pause': await pause(); return sock.sendMessage(from, { text: '⏸️ Paused.' });
            case 'next': await next(); return sock.sendMessage(from, { text: '⏭️ Skipped.' });
            case 'prev': await previous(); return sock.sendMessage(from, { text: '⏮️ Previous.' });
            case 'now': {
                const data = await getPlayback();
                if (!data?.item) return sock.sendMessage(from, { text: 'ℹ️ Tidak ada yang diputar.' });
                const item = data.item;
                return sock.sendMessage(from, { text: `🎵 *Now Playing*\n\n🎤 ${item.name}\n👤 ${item.artists.map(a=>a.name).join(', ')}\n💿 ${item.album?.name || '-'}` });
            }
            case 'search': {
                const q = args.slice(1).join(' ');
                if (!q) return sock.sendMessage(from, { text: '❌ .spotify search [lagu]' });
                const res = await search(q);
                const tracks = res.tracks?.items || [];
                let txt = `🎵 *Hasil: "${q}"*\n\n`;
                tracks.forEach((t, i) => { txt += `${i + 1}. ${t.name} — ${t.artists.map(a=>a.name).join(', ')}\n`; });
                return sock.sendMessage(from, { text: txt });
            }
            default: return sock.sendMessage(from, { text: `🎵 *Spotify Commands*\n.spotify now|play|pause|next|prev|search [lagu]` });
        }
    } catch (e) {
        logger.error({ err: e.message }, 'Spotify error');
        await sock.sendMessage(from, { text: `❌ ${e.message}` });
    }
}

module.exports = { isConfigured, saveTokens, loadTokens, getValidAccessToken, cmdSpotify, SPOTIFY_AUTH, SPOTIFY_API };