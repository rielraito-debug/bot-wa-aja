const fs = require('fs');
const path = require('path');
const roles = require('./roles');
const { formatDuration } = require('./helpers');
const { CATEGORIES, COMMANDS } = require('./commandCatalog');

const DASH = path.join(__dirname, '..', 'dashboard');
const ICONS = { umum: '🧭', ai: '✨', ekonomi: '💰', game: '🎲', statistik: '📊', grup: '👥', downloader: '📥', utilitas: '🧰', moderasi: '🛡️', pengaturan: '⚙️', owner: '👑' };

// Gambar kartu: foto profil bot dari dashboard kalau ada, kalau tidak pakai gambar bawaan
function cardImage(botConfig) {
    const pp = botConfig.bot?.pp;
    const custom = pp ? path.join(DASH, 'uploads', path.basename(pp)) : null;
    const file = [custom, path.join(DASH, 'public', 'assets', 'columbina.jpg')].find((f) => f && fs.existsSync(f));
    return file ? fs.readFileSync(file) : null;
}

// Pengelompokan di menu khusus; perintah baru di kategori yang sama otomatis masuk "Lainnya"
const SECTIONS = {
    ekonomi: [
        ['💳 Dompet & Bank', ['saldo', 'daily', 'work', 'transfer', 'lb', 'bank', 'deposit', 'tarik', 'pinjam', 'bayar', 'pinjaman', 'rob', 'robbank', 'quest']],
        ['⛏️ Cari Koin', ['mancing', 'nanem', 'tambang']],
        ['🎒 Tas & Pasar', ['inventory', 'jual', 'shop', 'beli', 'gacha', 'inflasi']],
        ['📈 Trading', ['trade', 'portofolio']],
        ['🔨 Lelang', ['lelang', 'bid', 'lelangaktif', 'batallelang']],
        ['🤝 Jual-Beli Antar Pemain', ['jualke', 'tukar', 'terima', 'tolak', 'batal', 'tawaran']],
    ],
    game: [
        ['🎰 Judi', ['slot', 'koin', 'dadu', 'suit', 'blackjack', 'hit', 'stand', 'tebakangka', 'angka', 'mines', 'buka', 'cashout', 'jackpot', 'rugi']],
        ['🧠 Tebak-tebakan', ['tebakanime', 'tebakgambar', 'hint', 'nyerah', 'addtebak', 'listtebak', 'deltebak', 'cerdas', 'tebakkata', 'addsoal', 'listsoal', 'delsoal']],
        ['⚔️ Petualangan', ['dungeon']],
        ['🐾 Peliharaan', ['pet', 'adopt', 'feed', 'train', 'petjual', 'pvp']],
    ],
};
const SPECIAL = Object.keys(SECTIONS); // kategori yang punya menu sendiri

const allowed = (commands, userRole) => (c) => {
    const cmd = commands.get(c.name);
    if (!cmd) return false;
    return cmd.ownerOnly ? userRole === roles.ROLES.PRIMARY : roles.hasPermission(userRole, cmd.permission);
};

function header(userRole, botConfig, title) {
    const prefix = botConfig.bot?.prefix || '.';
    const roleName = { primary: 'Owner', coowner: 'Co-Owner', supervisor: 'Supervisor', public: 'Member' }[userRole];
    return `╭───〔 *${title || botConfig.bot?.name || 'Bot WA'}* 〕\n`
        + `│ 👤 Status : ${roleName}\n`
        + `│ ⌨️ Prefix : ${prefix}\n`
        + `│ ⏱️ Aktif  : ${formatDuration(process.uptime() * 1000)}\n`
        + `╰──────────────\n`;
}

// Menu utama: semua kategori, kecuali ekonomi & game yang punya menu sendiri
function buildMenu(commands, userRole, botConfig) {
    const prefix = botConfig.bot?.prefix || '.';
    let txt = header(userRole, botConfig);
    for (const cat of CATEGORIES) {
        if (SPECIAL.includes(cat.id)) continue;
        const list = COMMANDS.filter((c) => c.category === cat.id && allowed(commands, userRole)(c));
        if (!list.length) continue;
        txt += `\n╭─〔 ${ICONS[cat.id] || '•'} *${cat.label}* 〕\n`;
        txt += list.map((c) => `│ • ${prefix}${c.name}`).join('\n');
        txt += `\n╰──────────\n`;
    }
    txt += `\n╭─〔 📚 *Menu Khusus* 〕\n│ 💰 ${prefix}menuekonomi\n│ 🎲 ${prefix}menugame\n╰──────────\n`;
    return txt;
}

// Menu khusus satu kategori (ekonomi / game), lengkap dengan penjelasan singkat tiap perintah
function buildCategoryMenu(categoryId, commands, userRole, botConfig) {
    const prefix = botConfig.bot?.prefix || '.';
    const cat = CATEGORIES.find((c) => c.id === categoryId);
    const ok = allowed(commands, userRole);
    const mine = COMMANDS.filter((c) => c.category === categoryId && ok(c));
    const byName = new Map(mine.map((c) => [c.name, c]));
    const used = new Set();
    const short = (d) => (d.length > 70 ? `${d.slice(0, 67)}...` : d);
    let txt = header(userRole, botConfig, `${ICONS[categoryId] || ''} MENU ${cat.label.toUpperCase()}`);
    const block = (title, names) => {
        const items = names.map((n) => byName.get(n)).filter(Boolean);
        if (!items.length) return;
        items.forEach((c) => used.add(c.name));
        txt += `\n╭─〔 ${title} 〕\n` + items.map((c) => `│ • *${prefix}${c.usage}*\n│   ${short(c.desc)}`).join('\n') + `\n╰──────────\n`;
    };
    for (const [title, names] of SECTIONS[categoryId] || []) block(title, names);
    block('✨ Lainnya', mine.filter((c) => !used.has(c.name)).map((c) => c.name));
    txt += `\n↩️ Menu utama: *${prefix}menu*`;
    return txt;
}

async function sendText(sock, msg, text, botConfig, withImage) {
    const from = msg.key.remoteJid;
    const image = withImage ? cardImage(botConfig) : null;
    if (image) {
        try { return await sock.sendMessage(from, { image, caption: text }); } catch {}
    }
    await sock.sendMessage(from, { text });
}

async function sendMenu(sock, msg, commands, ctx, botConfig) {
    const text = buildMenu(commands, roles.getRole(ctx.senderNorm, botConfig), botConfig);
    await sendText(sock, msg, text, botConfig, true);
}

const sendCategoryMenu = (categoryId) => async (sock, msg, commands, ctx, botConfig) => {
    const text = buildCategoryMenu(categoryId, commands, roles.getRole(ctx.senderNorm, botConfig), botConfig);
    await sendText(sock, msg, text, botConfig, false);
};

module.exports = { buildMenu, buildCategoryMenu, sendMenu, sendCategoryMenu, cardImage, SECTIONS };
