const fs = require('fs');
const path = require('path');
const logger = require('./logger');
const { jidToNumber } = require('./helpers');

const PROJECT_ROOT = path.join(__dirname, '..');

function resolveBanner(bannerPath) {
    if (!bannerPath) return null;
    const clean = bannerPath.replace(/^\/+/, '');
    const abs = path.join(PROJECT_ROOT, 'dashboard', clean);
    try { if (fs.existsSync(abs)) return abs; } catch {}
    return null;
}

function renderText(template, { userJid, groupName }) {
    const name = jidToNumber(userJid);
    return String(template || '').replace(/@user/g, `@${name}`).replace(/@group/g, groupName || 'grup ini').replace(/@name/g, name);
}

async function sendWelcome(sock, groupJid, userJid, botConfig) {
    if (!botConfig?.features?.welcome) return;
    const cfg = botConfig.welcome || {};
    let groupName = 'grup ini';
    try { const meta = await sock.groupMetadata(groupJid); groupName = meta?.subject || groupName; } catch {}

    const caption = renderText(cfg.text, { userJid, groupName });
    const bannerAbs = resolveBanner(cfg.banner);

    try {
        if (bannerAbs) {
            await sock.sendMessage(groupJid, { image: fs.readFileSync(bannerAbs), caption, mentions: [userJid] });
        } else {
            await sock.sendMessage(groupJid, { text: caption, mentions: [userJid] });
        }
    } catch (e) {
        logger.error({ err: e.message }, 'Gagal kirim welcome');
    }
}

async function sendGoodbye(sock, groupJid, userJid, botConfig) {
    if (!botConfig?.features?.goodbye) return;
    const cfg = botConfig.goodbye || {};
    let groupName = 'grup ini';
    try { const meta = await sock.groupMetadata(groupJid); groupName = meta?.subject || groupName; } catch {}

    const caption = renderText(cfg.text, { userJid, groupName });
    const bannerAbs = resolveBanner(cfg.banner);

    try {
        if (bannerAbs) {
            await sock.sendMessage(groupJid, { image: fs.readFileSync(bannerAbs), caption, mentions: [userJid] });
        } else {
            await sock.sendMessage(groupJid, { text: caption, mentions: [userJid] });
        }
    } catch (e) {
        logger.error({ err: e.message }, 'Gagal kirim goodbye');
    }
}

module.exports = { sendWelcome, sendGoodbye, resolveBanner, renderText };