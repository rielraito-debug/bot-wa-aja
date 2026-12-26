const fs = require('fs');
const path = require('path');
const roles = require('./roles');
const { formatDuration } = require('./helpers');
const { CATEGORIES, COMMANDS } = require('./commandCatalog');

const DASH = path.join(__dirname, '..', 'dashboard');
const ICONS = { umum: '🧭', ai: '✨', statistik: '📊', grup: '👥', downloader: '📥', utilitas: '🧰', moderasi: '🛡️', pengaturan: '⚙️', owner: '👑' };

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
        + `│ 👤 Status : ${roleName}\n`
        + `│ ⌨️ Prefix : ${prefix}\n`
        + `│ ⏱️ Aktif  : ${formatDuration(process.uptime() * 1000)}\n`
        + `╰──────────────\n`;
}

// Nama perintah pembuka tiap kategori: .moderasi, .grup, dst.
const CATEGORY_COMMANDS = Object.fromEntries(COMMANDS.filter((c) => c.opens).map((c) => [c.opens, c.name]));

const commandsIn = (categoryId, commands, userRole) => COMMANDS.filter((c) => c.category === categoryId && !c.opens && allowed(commands, userRole)(c));

// Menu utama: cukup daftar kategori yang boleh dipakai orang itu
function buildMenu(commands, userRole, botConfig) {
    const prefix = botConfig.bot?.prefix || '.';
    let txt = header(userRole, botConfig) + '\n';
    for (const cat of CATEGORIES) {
        if (!commandsIn(cat.id, commands, userRole).length) continue;
        txt += `${ICONS[cat.id] || '•'} *${prefix}${CATEGORY_COMMANDS[cat.id]}* — ${cat.label}\n`;
    }
    return `${txt}\nKetik salah satu untuk melihat perintahnya.`;
}

// Isi satu kategori
function buildCategoryMenu(categoryId, commands, userRole, botConfig) {
    const prefix = botConfig.bot?.prefix || '.';
    const cat = CATEGORIES.find((c) => c.id === categoryId);
    const list = commandsIn(categoryId, commands, userRole);
    if (!list.length) return `⛔ Tidak ada perintah ${cat.label} yang bisa kamu pakai.`;
    return `${ICONS[categoryId] || '•'} *${cat.label.toUpperCase()}*\n\n`
        + list.map((c) => `• ${prefix}${c.usage}`).join('\n')
        + `\n\n↩️ Menu utama: *${prefix}menu*`;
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

module.exports = { buildMenu, buildCategoryMenu, sendMenu, sendCategoryMenu, cardImage };
