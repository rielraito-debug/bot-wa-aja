const fs = require('fs');
const path = require('path');
const roles = require('./roles');
const { formatDuration } = require('./helpers');
const { CATEGORIES, COMMANDS } = require('./commandCatalog');

const DASH = path.join(__dirname, '..', 'dashboard');
const ICONS = { umum: '🧭', ai: '✨', ekonomi: '🎮', statistik: '📊', grup: '👥', downloader: '📥', utilitas: '🧰', moderasi: '🛡️', pengaturan: '⚙️', owner: '👑' };

// Gambar kartu: foto profil bot dari dashboard kalau ada, kalau tidak pakai gambar bawaan
function cardImage(botConfig) {
    const pp = botConfig.bot?.pp;
    const custom = pp ? path.join(DASH, 'uploads', path.basename(pp)) : null;
    const file = [custom, path.join(DASH, 'public', 'assets', 'columbina.jpg')].find((f) => f && fs.existsSync(f));
    return file ? fs.readFileSync(file) : null;
}

function buildMenu(commands, userRole, botConfig) {
    const prefix = botConfig.bot?.prefix || '.';
    const roleName = { primary: 'Owner', coowner: 'Co-Owner', supervisor: 'Supervisor', public: 'Member' }[userRole];
    let txt = `╭───〔 *${botConfig.bot?.name || 'Bot WA'}* 〕\n`
        + `│ 👤 Status : ${roleName}\n`
        + `│ ⌨️ Prefix : ${prefix}\n`
        + `│ ⏱️ Aktif  : ${formatDuration(process.uptime() * 1000)}\n`
        + `╰──────────────\n`;

    for (const cat of CATEGORIES) {
        const list = COMMANDS.filter((c) => {
            const cmd = commands.get(c.name);
            if (c.category !== cat.id || !cmd) return false;
            return cmd.ownerOnly ? roles.canUseOwnerCommand(userRole, cmd.permission) : roles.hasPermission(userRole, cmd.permission);
        });
        if (!list.length) continue;
        txt += `\n╭─〔 ${ICONS[cat.id] || '•'} *${cat.label}* 〕\n`;
        txt += list.map((c) => `│ • ${prefix}${c.name}`).join('\n');
        txt += `\n╰──────────\n`;
    }
    return txt;
}

async function sendMenu(sock, msg, commands, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const text = buildMenu(commands, roles.getRole(ctx.senderNorm, botConfig), botConfig);
    const image = cardImage(botConfig);
    if (image) {
        try { return await sock.sendMessage(from, { image, caption: text }); } catch {}
    }
    await sock.sendMessage(from, { text });
}

module.exports = { buildMenu, sendMenu, cardImage };
