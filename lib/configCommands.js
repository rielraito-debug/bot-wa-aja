const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'dashboard', 'config.json');
const UPLOAD_DIR = path.join(__dirname, '..', 'dashboard', 'uploads');

if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function readConfig() {
    try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); } 
    catch (e) { throw new Error(`Gagal baca config: ${e.message}`); }
}

function writeConfig(cfg) {
    const tmp = `${CONFIG_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, CONFIG_PATH);
}

async function cmdConfig(sock, msg) {
    const from = msg.key.remoteJid;
    try {
        const cfg = readConfig();
        const features = Object.entries(cfg.features || {}).map(([k, v]) => `${v ? '✅' : '❌'} ${k}`).join('\n');
        const txt = `⚙️ *KONFIGURASI BOT*\n\n👤 *Owner:* ${cfg.owner?.number || '-'}\n🤖 *Nama:* ${cfg.bot?.name || '-'}\n🔤 *Prefix:* ${cfg.bot?.prefix || '.'}\n\n📦 *FITUR:*\n${features}\n\n🛡️ *Max warning:* ${cfg.moderation?.maxWarnings || 3}\n🚫 *Anti-link:* ${cfg.moderation?.antilink ? 'ON' : 'OFF'}\n🚫 *Anti-spam:* ${cfg.moderation?.antispam ? 'ON' : 'OFF'}`;
        await sock.sendMessage(from, { text: txt });
    } catch (e) { await sock.sendMessage(from, { text: `❌ ${e.message}` }); }
}

async function cmdSetWelcome(sock, msg, args, ctx) {
    const from = msg.key.remoteJid;
    // Ambil dari pesan asli supaya baris baru tidak hilang
    const text = ctx.text.slice(ctx.prefix.length).trim().replace(/^\S+/, '').trim();
    if (!text) return sock.sendMessage(from, { text: `❌ Format: *.setwelcome [teks]*\nGunakan @user dan @group.` });
    try {
        const cfg = readConfig();
        if (!cfg.welcome) cfg.welcome = {};
        cfg.welcome.text = text;
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ *Welcome text diperbarui:*\n\n${text}` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdSetGoodbye(sock, msg, args, ctx) {
    const from = msg.key.remoteJid;
    // Ambil dari pesan asli supaya baris baru tidak hilang
    const text = ctx.text.slice(ctx.prefix.length).trim().replace(/^\S+/, '').trim();
    if (!text) return sock.sendMessage(from, { text: `❌ Format: *.setgoodbye [teks]*` });
    try {
        const cfg = readConfig();
        if (!cfg.goodbye) cfg.goodbye = {};
        cfg.goodbye.text = text;
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ *Goodbye text diperbarui:*\n\n${text}` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdSetBanner(sock, msg, args) {
    const from = msg.key.remoteJid;
    const type = (args[0] || '').toLowerCase();
    if (!['welcome', 'goodbye'].includes(type)) return sock.sendMessage(from, { text: `❌ Format: *.setbanner welcome* atau *.setbanner goodbye*` });

    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = ctxInfo?.quotedMessage;
    if (!quoted?.imageMessage) return sock.sendMessage(from, { text: `❌ Reply sebuah gambar dengan caption *.setbanner ${type}*` });

    try {
        await sock.sendMessage(from, { text: '📥 Mengunduh gambar...' });
        const buffer = await sock.downloadMediaMessage({ message: quoted, key: { remoteJid: from, id: ctxInfo.stanzaId, participant: ctxInfo.participant } });
        const filename = `banner-${type}-${Date.now()}.jpg`;
        fs.writeFileSync(path.join(UPLOAD_DIR, filename), buffer);

        const cfg = readConfig();
        const relPath = `/uploads/${filename}`;
        if (type === 'welcome') { if (!cfg.welcome) cfg.welcome = {}; cfg.welcome.banner = relPath; } 
        else { if (!cfg.goodbye) cfg.goodbye = {}; cfg.goodbye.banner = relPath; }
        writeConfig(cfg);

        await sock.sendMessage(from, { image: buffer, caption: `✅ *Banner ${type} berhasil diperbarui!*` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdToggle(sock, msg, args) {
    const from = msg.key.remoteJid;
    const feature = (args[0] || '').toLowerCase();
    const TOGGLEABLE = ['ai', 'welcome', 'goodbye', 'sticker', 'video', 'afk', 'moderation', 'antilink', 'antispam', 'spotify', 'economy'];

    if (!feature || !TOGGLEABLE.includes(feature)) return sock.sendMessage(from, { text: `❌ Fitur tidak dikenal. Pilihan: ${TOGGLEABLE.join(', ')}` });

    try {
        const cfg = readConfig();
        if (!cfg.features) cfg.features = {};
        // Fitur yang belum tercatat di config dianggap aktif (kecuali spotify), sama seperti perilaku bot
        const current = feature in cfg.features ? !!cfg.features[feature] : feature !== 'spotify';
        cfg.features[feature] = !current;
        // Moderasi membaca moderation.antilink / moderation.antispam, jadi harus ikut disinkronkan
        if (feature === 'antilink' || feature === 'antispam') {
            if (!cfg.moderation) cfg.moderation = {};
            cfg.moderation[feature] = cfg.features[feature];
        }
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ Fitur *${feature}* sekarang: *${cfg.features[feature] ? 'ON ✅' : 'OFF ❌'}*` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdSetMaxWarn(sock, msg, args) {
    const from = msg.key.remoteJid;
    const n = parseInt(args[0], 10);
    if (!Number.isInteger(n) || n < 1 || n > 20) return sock.sendMessage(from, { text: '❌ Format: *.setmaxwarn [1-20]*' });
    try {
        const cfg = readConfig();
        if (!cfg.moderation) cfg.moderation = {};
        cfg.moderation.maxWarnings = n;
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ Batas peringatan: *${n}*` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdSetAntilink(sock, msg, args) {
    const from = msg.key.remoteJid;
    const opt = (args[0] || '').toLowerCase();
    if (!['on', 'off'].includes(opt)) return sock.sendMessage(from, { text: '❌ Format: *.setantilink on/off*' });
    try {
        const cfg = readConfig();
        if (!cfg.moderation) cfg.moderation = {};
        cfg.moderation.antilink = opt === 'on';
        if (!cfg.features) cfg.features = {};
        cfg.features.antilink = opt === 'on';
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ Anti-link: *${opt.toUpperCase()}*` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

async function cmdSetAntispam(sock, msg, args) {
    const from = msg.key.remoteJid;
    const opt = (args[0] || '').toLowerCase();
    if (!['on', 'off'].includes(opt)) return sock.sendMessage(from, { text: '❌ Format: *.setantispam on/off*' });
    try {
        const cfg = readConfig();
        if (!cfg.moderation) cfg.moderation = {};
        cfg.moderation.antispam = opt === 'on';
        if (!cfg.features) cfg.features = {};
        cfg.features.antispam = opt === 'on';
        writeConfig(cfg);
        await sock.sendMessage(from, { text: `✅ Anti-spam: *${opt.toUpperCase()}*` });
    } catch (e) { await sock.sendMessage(from, { text: `❌ Gagal: ${e.message}` }); }
}

module.exports = {
    cmdConfig, cmdSetWelcome, cmdSetGoodbye, cmdSetBanner, cmdToggle, cmdSetMaxWarn, cmdSetAntilink, cmdSetAntispam
};