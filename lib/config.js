// Satu-satunya tempat baca/tulis dashboard/config.json (dipakai bot & dashboard).
const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'dashboard', 'config.json');

function defaultConfig() {
    return {
        owner: { number: process.env.OWNER_NUMBER || '', name: 'Owner', multi: [] },
        bot: { name: 'Bot WA', prefix: '.', pp: '', description: 'Bot WhatsApp profesional dengan fitur lengkap!' },
        features: { ai: true, moderation: true, welcome: true, goodbye: true, sticker: true, antilink: true, antispam: true, afk: true, spotify: false, economy: true },
        moderation: { maxWarnings: 3, antilink: true, antispam: true },
        welcome: { text: 'Selamat datang @user di *@group*! 🎉', banner: '' },
        goodbye: { text: 'Sampai jumpa @user 👋', banner: '' },
        ai: { provider: 'gemini', apiKey: '', model: '' },
        security: { lockAction: process.env.LOCK_ACTION || 'ignore' },
    };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function deepMerge(base, extra) {
    const out = { ...base };
    for (const [key, value] of Object.entries(extra || {})) {
        if (['__proto__', 'constructor', 'prototype'].includes(key)) continue;
        out[key] = isObject(value) && isObject(out[key]) ? deepMerge(out[key], value) : value;
    }
    return out;
}

function writeConfig(cfg) {
    const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
    fs.renameSync(tmp, CONFIG_PATH);
}

function readConfig() {
    if (!fs.existsSync(CONFIG_PATH)) writeConfig(defaultConfig());
    let raw;
    try { raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')); }
    catch (e) { throw new Error(`Gagal baca config: ${e.message}`); }

    const cfg = deepMerge(defaultConfig(), raw);
    if (!cfg.owner.number) cfg.owner.number = process.env.OWNER_NUMBER || '';
    // moderation.* adalah sumber kebenaran untuk anti-link & anti-spam
    cfg.features.antilink = !!cfg.moderation.antilink;
    cfg.features.antispam = !!cfg.moderation.antispam;
    return cfg;
}

module.exports = { CONFIG_PATH, defaultConfig, deepMerge, readConfig, writeConfig };
