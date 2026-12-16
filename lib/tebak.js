// Tebak gambar: soal anime (AniList), otomatis (Wikipedia), dan buatan owner (data/tebak)
const fs = require('fs');
const path = require('path');
const economy = require('./economy');
const logger = require('./logger');
const { jidToNumber } = require('./helpers');

const DIR = path.join(process.env.BOT_DATA_DIR || path.join(__dirname, '..', 'data'), 'tebak');
const INDEX = path.join(DIR, 'soal.json');
const TIME_MS = 60_000;
const REWARD = 300;
const games = new Map(); // chat -> { answers, answer, note, hinted, timer }

// Kata untuk soal otomatis; gambarnya diambil dari artikel Wikipedia Indonesia
const WORDS = {
    Hewan: ['Gajah', 'Harimau', 'Jerapah', 'Zebra', 'Komodo', 'Orang utan', 'Panda', 'Penguin', 'Lumba-lumba', 'Kucing', 'Kuda', 'Sapi', 'Kambing', 'Buaya', 'Kupu-kupu', 'Burung hantu', 'Kelinci', 'Beruang', 'Unta', 'Gurita'],
    Buah: ['Durian', 'Rambutan', 'Manggis', 'Pisang', 'Semangka', 'Nanas', 'Mangga', 'Salak', 'Alpukat', 'Stroberi', 'Jeruk', 'Pepaya', 'Kelapa', 'Anggur', 'Apel'],
    Makanan: ['Nasi goreng', 'Sate', 'Rendang', 'Bakso', 'Martabak', 'Gado-gado', 'Tempe', 'Tahu', 'Pempek', 'Klepon', 'Ketupat', 'Siomay', 'Donat', 'Piza'],
    Benda: ['Sepeda', 'Gitar', 'Payung', 'Lampu', 'Kipas angin', 'Televisi', 'Kamera', 'Helikopter', 'Becak', 'Gamelan', 'Angklung', 'Wayang', 'Kacamata', 'Jam pasir'],
    Tempat: ['Candi Borobudur', 'Monumen Nasional', 'Gunung Bromo', 'Danau Toba', 'Menara Eiffel', 'Piramida', 'Candi Prambanan', 'Tembok Besar Tiongkok'],
};
const WIKI_HEADERS = { 'User-Agent': 'bot-wa-aja/1.0 (https://github.com/rielraito-debug/bot-wa-aja)' };

async function wikiImage(word) {
    const get = (url) => fetch(url, { headers: WIKI_HEADERS, signal: AbortSignal.timeout(15_000) });
    const res = await get(`https://id.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(word.replace(/ /g, '_'))}`);
    if (!res.ok) return null;
    const url = (await res.json()).thumbnail?.source;
    if (!url) return null;
    const img = await get(url);
    return img.ok ? Buffer.from(await img.arrayBuffer()) : null;
}

const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const send = (sock, chat, text, extra = {}) => sock.sendMessage(chat, { text, ...extra });

function loadPuzzles() {
    try { return JSON.parse(fs.readFileSync(INDEX, 'utf-8')); } catch { return []; }
}
function savePuzzles(list) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(INDEX, JSON.stringify(list, null, 2));
}

function finish(chat) {
    clearTimeout(games.get(chat)?.timer);
    games.delete(chat);
}

async function start(sock, chat, title, makeQuestion) {
    if (games.has(chat)) return send(sock, chat, '⏳ Masih ada soal yang belum dijawab. Ketik *.hint* atau *.nyerah*.');
    games.set(chat, { answers: [] }); // kunci chat selagi soal disiapkan
    try {
        const q = await makeQuestion();
        if (!q) { finish(chat); return send(sock, chat, '📭 Belum ada soal. Owner bisa menambah lewat *.addtebak jawaban* pada sebuah foto.'); }
        await sock.sendMessage(chat, { image: q.image, caption: `*${title}*\n\n${q.clue}\n⏱️ ${TIME_MS / 1000} detik · 💰 ${REWARD} koin\nLangsung ketik jawabannya. *.hint* petunjuk, *.nyerah* menyerah.` });
        const timer = setTimeout(() => {
            games.delete(chat);
            send(sock, chat, `⌛ Waktu habis! Jawabannya: *${q.answer}*${q.note}`).catch(() => {});
        }, TIME_MS);
        timer.unref?.();
        games.set(chat, { ...q, image: undefined, timer });
    } catch (e) {
        finish(chat);
        logger.error({ err: e.message }, 'Tebak gambar error');
        await send(sock, chat, '❌ Gagal menyiapkan soal. Coba lagi sebentar.');
    }
}

async function animeQuestion() {
    const query = `query ($p: Int) { Page(page: $p, perPage: 1) { characters(sort: FAVOURITES_DESC) {
        name { full } image { large }
        media(sort: POPULARITY_DESC, perPage: 3) { nodes { title { romaji english } isAdult } } } } }`;
    const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query, variables: { p: 1 + Math.floor(Math.random() * 300) } }),
        signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`AniList ${res.status}`);
    const c = (await res.json()).data?.Page?.characters?.[0];
    const media = c?.media?.nodes || [];
    if (!c?.image?.large || !media.length || media.some((m) => m.isAdult)) throw new Error('Karakter tidak cocok');
    const anime = media[0].title.english || media[0].title.romaji;
    const full = c.name.full;
    return {
        image: { url: c.image.large },
        clue: 'Siapa nama karakter anime ini?',
        answer: full,
        answers: [full, full.split(' ').reverse().join(' '), ...full.split(' ').filter((p) => p.length >= 3)].map(norm),
        note: `\n📺 dari *${anime}*`,
        extraHint: `Anime: *${anime}*`,
    };
}

// Soal otomatis; kalau beberapa kata gagal diambil, pakai soal buatan owner
async function autoQuestion() {
    const all = Object.entries(WORDS).flatMap(([category, words]) => words.map((word) => ({ category, word })));
    for (let i = 0; i < 4; i++) {
        const { category, word } = all[Math.floor(Math.random() * all.length)];
        try {
            const image = await wikiImage(word);
            if (image) return { image, clue: `Gambar apa ini? Kategori: *${category}*`, answer: word, answers: [norm(word)], note: '' };
        } catch (e) { logger.warn({ err: e.message, word }, 'Gagal mengambil gambar Wikipedia'); }
    }
    const own = await ownerQuestion();
    if (!own) throw new Error('Tidak bisa mengambil gambar dari Wikipedia');
    return own;
}

// Kalau owner punya soal sendiri, sesekali (1 dari 4) soal itu yang keluar
async function pictureQuestion() {
    return (Math.random() < 0.25 && await ownerQuestion()) || autoQuestion();
}

async function ownerQuestion() {
    const list = loadPuzzles().filter((p) => fs.existsSync(path.join(DIR, p.file)));
    if (!list.length) return null;
    const p = list[Math.floor(Math.random() * list.length)];
    return { image: fs.readFileSync(path.join(DIR, p.file)), clue: 'Gambar apa ini?', answer: p.answer, answers: [norm(p.answer)], note: '' };
}

const cmdTebakAnime = (sock, msg) => start(sock, msg.key.remoteJid, '🎌 TEBAK KARAKTER ANIME', animeQuestion);
const cmdTebakGambar = (sock, msg) => start(sock, msg.key.remoteJid, '🖼️ TEBAK GAMBAR', pictureQuestion);

async function cmdHint(sock, msg) {
    const chat = msg.key.remoteJid;
    const g = games.get(chat);
    if (!g?.answer) return send(sock, chat, 'Belum ada soal. Ketik *.tebakanime* atau *.tebakgambar*.');
    g.hinted = true;
    const masked = g.answer.split(' ').map((w) => w[0] + ' _'.repeat(w.length - 1)).join('   ');
    await send(sock, chat, `💡 \`${masked}\`${g.extraHint ? `\n${g.extraHint}` : ''}\nHadiah jadi ${REWARD / 2} koin.`);
}

async function cmdNyerah(sock, msg) {
    const chat = msg.key.remoteJid;
    const g = games.get(chat);
    if (!g?.answer) return send(sock, chat, 'Tidak ada soal yang sedang berjalan.');
    finish(chat);
    await send(sock, chat, `🏳️ Jawabannya: *${g.answer}*${g.note}`);
}

// Dipanggil untuk chat biasa (bukan perintah)
async function checkAnswer(sock, msg, text) {
    const chat = msg.key.remoteJid;
    const g = games.get(chat);
    if (!g?.answer || !g.answers.includes(norm(text))) return false;
    finish(chat);
    const sender = msg.key.participant || msg.key.remoteJid;
    const prize = g.hinted ? REWARD / 2 : REWARD;
    economy.addBalance(sender, prize);
    await send(sock, chat, `🎉 Benar, @${jidToNumber(sender)}!\nJawaban: *${g.answer}*${g.note}\n💰 +${prize} koin`, { mentions: [sender] });
    return true;
}

async function cmdAddTebak(sock, msg, args) {
    const chat = msg.key.remoteJid;
    const answer = args.join(' ').trim().slice(0, 60);
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const source = msg.message?.imageMessage ? msg
        : ctxInfo?.quotedMessage?.imageMessage ? { key: { remoteJid: chat, id: ctxInfo.stanzaId, participant: ctxInfo.participant }, message: ctxInfo.quotedMessage } : null;
    if (!source || !norm(answer)) return send(sock, chat, '❌ Kirim atau reply sebuah foto dengan *.addtebak jawabannya*');
    try {
        const buffer = await sock.downloadMediaMessage(source);
        const list = loadPuzzles();
        const id = list.reduce((max, p) => Math.max(max, p.id), 0) + 1;
        fs.mkdirSync(DIR, { recursive: true });
        fs.writeFileSync(path.join(DIR, `${id}.jpg`), buffer);
        savePuzzles([...list, { id, answer, file: `${id}.jpg` }]);
        await send(sock, chat, `✅ Soal #${id} tersimpan. Hapus pesan yang berisi jawabannya supaya member tidak melihat.`);
    } catch (e) {
        logger.error({ err: e.message }, 'Gagal menyimpan soal');
        await send(sock, chat, '❌ Gagal menyimpan foto.');
    }
}

async function cmdListTebak(sock, msg) {
    const list = loadPuzzles();
    // Jawaban sengaja tidak ditampilkan di grup
    const show = !msg.key.remoteJid.endsWith('@g.us');
    await send(sock, msg.key.remoteJid, list.length ? `📋 *${list.length} soal*\n${list.map((p) => `#${p.id}${show ? ` ${p.answer}` : ''}`).join('\n')}` : '📭 Belum ada soal.');
}

async function cmdDelTebak(sock, msg, args) {
    const id = Number(String(args[0] || '').replace('#', ''));
    const list = loadPuzzles();
    const item = list.find((p) => p.id === id);
    if (!item) return send(sock, msg.key.remoteJid, '❌ Format: *.deltebak nomor* (lihat *.listtebak*)');
    savePuzzles(list.filter((p) => p !== item));
    fs.rmSync(path.join(DIR, item.file), { force: true });
    await send(sock, msg.key.remoteJid, `🗑️ Soal #${id} dihapus.`);
}

module.exports = { cmdTebakAnime, cmdTebakGambar, cmdHint, cmdNyerah, cmdAddTebak, cmdListTebak, cmdDelTebak, checkAnswer };
