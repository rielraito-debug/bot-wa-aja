const fs = require('fs');
const path = require('path');
const roles = require('./roles');
const { formatDuration } = require('./helpers');
const { CATEGORIES, COMMANDS } = require('./commandCatalog');

const DASH = path.join(__dirname, '..', 'dashboard');
const ICONS = { umum: '🧭', ai: '✨', statistik: '📊', grup: '👥', downloader: '📥', utilitas: '🧰', media: '🖼️', info: '📰', moderasi: '🛡️', pengaturan: '⚙️', owner: '👑' };

// Gambar kartu: foto profil bot dari dashboard kalau ada, kalau tidak pakai gambar bawaan
function cardImage(botConfig) {
    const pp = botConfig.bot?.pp;
    const custom = pp ? path.join(DASH, 'uploads', path.basename(pp)) : null;
    const file = [custom, path.join(DASH, 'public', 'assets', 'columbina.jpg')].find((f) => f && fs.existsSync(f));
    return file ? fs.readFileSync(file) : null;
}

const allowed = (commands, userRole) => (c) => {
    const cmd = commands.get(c.name);
    if (!cmd) return false;
    return cmd.ownerOnly ? userRole === roles.ROLES.PRIMARY : roles.hasPermission(userRole, cmd.permission);
};

function header(userRole, botConfig, title) {
    const prefix = botConfig.bot?.prefix || '.';
    const roleName = { primary: 'Owner', coowner: 'Co-Owner', supervisor: 'Supervisor', public: 'Member' }[userRole];
    return `╭───〔 *${title || botConfig.bot?.name || 'Bot WA'}* 〕\n`
        + `│ 👤 ${roleName}  •  ⌨️ Prefix ${prefix}\n`
        + `│ ⏱️ Aktif ${formatDuration(process.uptime() * 1000)}\n`
        + `╰──────────────\n`;
}

// Kategori yang punya minimal satu perintah untuk role ini; urutannya menjadi nomor menu
function visible(commands, userRole) {
    const ok = allowed(commands, userRole);
    return CATEGORIES.map((cat) => ({ cat, list: COMMANDS.filter((c) => c.category === cat.id && ok(c)) })).filter((x) => x.list.length);
}

// Menu utama: hanya daftar kategori supaya pendek
function buildMenu(commands, userRole, botConfig) {
    const p = botConfig.bot?.prefix || '.';
    const cats = visible(commands, userRole);
    return header(userRole, botConfig)
        + '\n' + cats.map((x, i) => `*${i + 1}.* ${ICONS[x.cat.id] || '•'} ${x.cat.label} _(${x.list.length})_`).join('\n')
        + `\n\n📂 Buka kategori: *${p}menu 1*\n🔎 Cara pakai: *${p}menu sticker*\n📜 Semua perintah: *${p}menu semua*\n🏓 Cek bot: *${p}ping*`;
}

const block = (cat, lines) => `╭─〔 ${ICONS[cat.id] || '•'} *${cat.label}* 〕\n${lines}\n╰──────────`;

// Isi satu kategori: nama perintah dan penjelasan singkat
function buildCategoryMenu(categoryId, commands, userRole, botConfig) {
    const p = botConfig.bot?.prefix || '.';
    const found = visible(commands, userRole).find((x) => x.cat.id === categoryId);
    if (!found) return null;
    const short = (d) => { const t = d.split(/[.;:(]/)[0].trim(); return t.length > 40 ? `${t.slice(0, 39)}…` : t; };
    return block(found.cat, found.list.map((c) => `│ *${p}${c.name}* – ${short(c.desc)}`).join('\n'))
        + `\n\n🔎 Cara pakai: *${p}menu ${found.list[0].name}*\n↩️ Kembali: *${p}menu*`;
}

// Dua kolom sejajar (huruf monospace), maksimal 30 karakter per baris supaya tidak terpotong di HP.
// Nama yang terlalu panjang mendapat baris sendiri.
function columns(names, width = 15) {
    const lines = [];
    let left = null;
    for (const n of names) {
        if (n.length >= width) lines.push(n);
        else if (left === null) left = n;
        else { lines.push(left.padEnd(width) + n); left = null; }
    }
    if (left !== null) lines.push(left);
    return lines.join('\n');
}

// Semua perintah per kategori
function buildAllMenu(commands, userRole, botConfig) {
    const p = botConfig.bot?.prefix || '.';
    return visible(commands, userRole)
        .map((x) => `${ICONS[x.cat.id] || '•'} *${x.cat.label}*\n\`\`\`${columns(x.list.map((c) => p + c.name))}\`\`\``)
        .join('\n\n') + `\n\n↩️ Kembali: *${p}menu*`;
}

// .menu [nomor | kategori | nama perintah | semua]
function answer(args, commands, userRole, botConfig) {
    const p = botConfig.bot?.prefix || '.';
    const q = args.join(' ').toLowerCase().trim().replace(p, '');
    if (!q) return null;
    if (q === 'semua' || q === 'all') return buildAllMenu(commands, userRole, botConfig);
    const cats = visible(commands, userRole);
    const cat = /^\d+$/.test(q) ? cats[Number(q) - 1] : cats.find((x) => x.cat.id === q || x.cat.label.toLowerCase() === q);
    if (cat) return buildCategoryMenu(cat.cat.id, commands, userRole, botConfig);
    const c = COMMANDS.find((x) => x.name === q || x.aliases?.includes(q));
    if (c && allowed(commands, userRole)(c)) return `📌 *${p}${c.name}*\n${c.desc}\n\nPakai: *${p}${c.usage}*`;
    return `❌ Tidak ada menu *${q.slice(0, 30)}*. Ketik *${p}menu* untuk daftar kategori.`;
}

async function sendText(sock, msg, text, botConfig, withImage) {
    const from = msg.key.remoteJid;
    const image = withImage ? cardImage(botConfig) : null;
    if (image) {
        try { return await sock.sendMessage(from, { image, caption: text }); } catch {}
    }
    await sock.sendMessage(from, { text });
}

async function sendMenu(sock, msg, commands, ctx, botConfig, args = []) {
    const userRole = roles.getRole(ctx.senderNorm, botConfig);
    const detail = answer(args, commands, userRole, botConfig);
    if (detail) return sendText(sock, msg, detail, botConfig, false);
    await sendText(sock, msg, buildMenu(commands, userRole, botConfig), botConfig, true);
}

module.exports = { buildMenu, buildCategoryMenu, buildAllMenu, answer, sendMenu, cardImage };
