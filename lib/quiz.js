// Cerdas cermat (pertanyaan umum) dan tebak kata (susun huruf acak). Soal bisa ditambah admin.
const { db } = require('./db');
const economy = require('./economy');
const { jidToNumber, formatNumber } = require('./helpers');

db.exec(`
CREATE TABLE IF NOT EXISTS quiz_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question TEXT NOT NULL,
    answer TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS quiz_words (
    word TEXT PRIMARY KEY
);`);
const q = {
    qAll: db.prepare('SELECT id, question, answer FROM quiz_questions ORDER BY id'),
    qAdd: db.prepare('INSERT INTO quiz_questions (question, answer) VALUES (?, ?)'),
    qDel: db.prepare('DELETE FROM quiz_questions WHERE id=?'),
    wAll: db.prepare('SELECT word FROM quiz_words ORDER BY word'),
    wAdd: db.prepare('INSERT OR IGNORE INTO quiz_words (word) VALUES (?)'),
    wDel: db.prepare('DELETE FROM quiz_words WHERE word=?'),
};

// Soal bawaan; jawaban dipisah "/" untuk beberapa penulisan yang diterima
const DEFAULT_QUESTIONS = [
    ['Apa ibu kota Jepang?', 'Tokyo/Tokio'], ['Planet apa yang paling besar di tata surya?', 'Jupiter/Yupiter'],
    ['Hewan apa yang tercepat di darat?', 'Cheetah/Citah'], ['Apa nama gunung tertinggi di dunia?', 'Everest/Gunung Everest'],
    ['Siapa proklamator kemerdekaan Indonesia selain Soekarno?', 'Hatta/Mohammad Hatta/Bung Hatta'], ['Apa rumus kimia air?', 'H2O'],
    ['Alat musik tradisional dari bambu asal Jawa Barat?', 'Angklung'], ['Berapa hasil 12 x 12?', '144'],
    ['Benua apa yang paling luas?', 'Asia'], ['Samudra apa yang paling luas?', 'Pasifik/Samudra Pasifik'],
    ['Apa ibu kota Prancis?', 'Paris'], ['Planet apa yang paling dekat dengan Matahari?', 'Merkurius'],
    ['Menara Eiffel berada di negara apa?', 'Prancis/Perancis'], ['Apa bahasa resmi Brasil?', 'Portugis'],
    ['Berapa jumlah huruf dalam alfabet Indonesia?', '26/dua puluh enam'], ['Organ apa yang memompa darah ke seluruh tubuh?', 'Jantung'],
    ['Candi Buddha terbesar di Indonesia?', 'Borobudur/Candi Borobudur'], ['Apa mata uang Jepang?', 'Yen'],
    ['Gas apa yang kita hirup untuk bernapas?', 'Oksigen'], ['Tahun berapa Indonesia merdeka?', '1945'],
    ['Berapa jumlah sisi segitiga?', '3/tiga'], ['Mamalia apa yang bisa terbang?', 'Kelelawar'],
    ['Apa ibu kota Malaysia?', 'Kuala Lumpur'], ['Warna apa hasil campuran merah dan kuning?', 'Oranye/Jingga'],
    ['Apa satuan arus listrik?', 'Ampere/Amper'], ['Siapa pencipta lagu Indonesia Raya?', 'W.R. Supratman/Supratman/Wage Rudolf Supratman'],
    ['Mesir berada di benua apa?', 'Afrika'], ['Berapa hasil 15 + 27?', '42'],
    ['Danau terbesar di Indonesia?', 'Toba/Danau Toba'], ['Hewan berkantung yang melompat, asal Australia?', 'Kanguru/Kangguru'],
].map(([question, answer], i) => ({ id: `b${i + 1}`, question, answer }));

const DEFAULT_WORDS = ['komputer', 'sepeda', 'jendela', 'matahari', 'pelangi', 'harimau', 'gunung', 'sekolah', 'perahu', 'kenangan', 'pensil', 'telepon', 'bintang', 'semangka', 'rembulan', 'jembatan', 'petualang', 'kerupuk', 'tetangga', 'makanan', 'pesawat', 'lukisan', 'warung', 'keluarga', 'bahagia', 'perpustakaan', 'nasi goreng', 'sahabat', 'pelukis', 'kebun', 'hujan deras', 'kapal laut', 'buku tulis', 'penghapus', 'pemandangan', 'kemerdekaan', 'persahabatan', 'kesehatan', 'minuman', 'lapangan'];

const TIME_MS = 60_000;
const REWARD = { cerdas: 150, kata: 100 };
const games = new Map(); // chat -> { type, answers, answer, timer }
const norm = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const send = (sock, chat, text, mentions) => sock.sendMessage(chat, { text, mentions });
const pick = (list, rng = Math.random) => list[Math.floor(rng() * list.length)];

const allQuestions = () => [...DEFAULT_QUESTIONS, ...q.qAll.all()];
const allWords = () => [...new Set([...DEFAULT_WORDS, ...q.wAll.all().map((r) => r.word)])];

// Acak huruf kata; hasilnya dijamin berbeda dari aslinya (kecuali semua huruf sama)
function scramble(word, rng = Math.random) {
    const letters = word.split('');
    if (new Set(letters.filter((c) => c !== ' ')).size < 2) return word;
    let out = word;
    for (let i = 0; i < 20 && out === word; i++) {
        const a = [...letters];
        for (let j = a.length - 1; j > 0; j--) { const k = Math.floor(rng() * (j + 1)); [a[j], a[k]] = [a[k], a[j]]; }
        out = a.join('');
    }
    return out;
}

function finish(chat) { clearTimeout(games.get(chat)?.timer); games.delete(chat); }

function begin(sock, chat, game, text) {
    games.set(chat, game);
    game.timer = setTimeout(() => {
        games.delete(chat);
        send(sock, chat, `⌛ Waktu habis! Jawabannya: *${game.display}*`).catch(() => {});
    }, TIME_MS);
    game.timer.unref?.();
    return send(sock, chat, text);
}

async function cmdCerdas(sock, msg, args, ctx, cfg, rng = Math.random) {
    const chat = msg.key.remoteJid;
    if (games.has(chat)) return send(sock, chat, '⏳ Masih ada soal yang belum dijawab. Jawab, atau ketik *.skip*.');
    const item = pick(allQuestions(), rng);
    const answers = item.answer.split('/').map(norm).filter(Boolean);
    await begin(sock, chat, { type: 'cerdas', answers, display: item.answer.split('/')[0].trim() },
        `🧠 *CERDAS CERMAT*\n\n${item.question}\n\n⏱️ ${TIME_MS / 1000} detik · 💰 ${REWARD.cerdas} koin\nLangsung ketik jawabannya. *.skip* untuk menyerah.`);
}

async function cmdTebakKata(sock, msg, args, ctx, cfg, rng = Math.random) {
    const chat = msg.key.remoteJid;
    if (games.has(chat)) return send(sock, chat, '⏳ Masih ada soal yang belum dijawab. Jawab, atau ketik *.skip*.');
    const word = pick(allWords(), rng);
    const first = word[0].toUpperCase();
    await begin(sock, chat, { type: 'kata', answers: [norm(word)], display: word },
        `🔤 *TEBAK KATA*\n\nSusun huruf ini jadi kata:\n*${scramble(word, rng).toUpperCase().split('').join(' ')}*\n\n💡 Huruf pertama: *${first}* · ${word.replace(/\S/g, '_')} (${word.replace(/ /g, '').length} huruf)\n⏱️ ${TIME_MS / 1000} detik · 💰 ${REWARD.kata} koin\nLangsung ketik jawabannya. *.skip* untuk menyerah.`);
}

async function cmdSkip(sock, msg) {
    const chat = msg.key.remoteJid;
    const g = games.get(chat);
    if (!g) return send(sock, chat, '❌ Tidak ada soal cerdas cermat / tebak kata yang berjalan.');
    finish(chat);
    await send(sock, chat, `🏳️ Jawabannya: *${g.display}*`);
}

// Dipanggil untuk chat biasa (bukan perintah)
async function checkAnswer(sock, msg, text) {
    const chat = msg.key.remoteJid;
    const g = games.get(chat);
    if (!g || !g.answers.includes(norm(text))) return false;
    finish(chat);
    const sender = msg.key.participant || msg.key.remoteJid;
    economy.addBalance(sender, REWARD[g.type]);
    await send(sock, chat, `🎉 Benar, @${jidToNumber(sender)}!\nJawaban: *${g.display}*\n💰 +${REWARD[g.type]} koin`, [sender]);
    return true;
}

// ---------- Admin ----------
async function cmdAddSoal(sock, msg, args) {
    const chat = msg.key.remoteJid;
    const [question, answer] = args.join(' ').split('|').map((s) => s.trim());
    if (!question || !answer || question.length > 300 || answer.length > 100) {
        return send(sock, chat, '❌ Format: *.addsoal pertanyaan | jawaban*\nBeberapa jawaban diterima: pisahkan dengan /\nContoh: .addsoal Ibu kota Jepang? | Tokyo/Tokio');
    }
    const id = q.qAdd.run(question, answer).lastInsertRowid;
    await send(sock, chat, `✅ Soal #${id} tersimpan. Hapus pesan yang berisi jawabannya supaya member tidak melihat.`);
}
async function cmdListSoal(sock, msg) {
    const rows = q.qAll.all();
    const words = q.wAll.all();
    await send(sock, msg.key.remoteJid, `📚 *SOAL TAMBAHAN*\n(bawaan: ${DEFAULT_QUESTIONS.length} soal, ${DEFAULT_WORDS.length} kata)\n\n`
        + (rows.length ? rows.map((r) => `#${r.id} ${r.question} → ${r.answer}`).join('\n') : 'Belum ada soal tambahan. Tambah dengan *.addsoal*.')
        + `\n\n🔤 *Kata tambahan:* ${words.length ? words.map((w) => w.word).join(', ') : '-'}`);
}
async function cmdDelSoal(sock, msg, args) {
    const chat = msg.key.remoteJid;
    const id = Number(args[0]);
    if (!Number.isInteger(id) || id < 1) return send(sock, chat, '❌ Format: *.delsoal [nomor]* (lihat *.listsoal*)');
    await send(sock, chat, q.qDel.run(id).changes ? `🗑️ Soal #${id} dihapus.` : `❌ Soal #${id} tidak ditemukan.`);
}
async function cmdAddKata(sock, msg, args) {
    const chat = msg.key.remoteJid;
    const word = args.join(' ').toLowerCase().replace(/[^\p{L} ]/gu, '').replace(/\s+/g, ' ').trim();
    if (word.replace(/ /g, '').length < 4 || word.length > 20) return send(sock, chat, '❌ Format: *.addkata [kata]* (4–20 huruf, tanpa angka/simbol)');
    await send(sock, chat, q.wAdd.run(word).changes ? `✅ Kata *${word}* ditambahkan ke tebak kata.` : `ℹ️ Kata *${word}* sudah ada.`);
}

module.exports = { cmdCerdas, cmdTebakKata, cmdSkip, checkAnswer, cmdAddSoal, cmdListSoal, cmdDelSoal, cmdAddKata, scramble, norm, DEFAULT_QUESTIONS, DEFAULT_WORDS, REWARD };
