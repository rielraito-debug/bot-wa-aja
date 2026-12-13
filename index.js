require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pino = require('pino');

const makeWASocket = require('@kaze012/ichigo-baileys').default;
const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = require('@kaze012/ichigo-baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');

const logger = require('./lib/logger');
const { stmts, db } = require('./lib/db');
const helpers = require('./lib/helpers');
const auth = require('./lib/auth');
const roles = require('./lib/roles');
const rateLimit = require('./lib/rateLimit');
const moderation = require('./lib/moderation');
const afk = require('./lib/afk');
const ai = require('./lib/ai');
const sticker = require('./lib/sticker');
const imageEnhance = require('./lib/imageEnhance');
const welcome = require('./lib/welcome');
const groupUtils = require('./lib/groupUtils');
const videoSearch = require('./lib/videoSearch');
const spotify = require('./lib/spotify');
const economy = require('./lib/economy');
const minigame = require('./lib/minigame');
const stats = require('./lib/stats');
const groupRoles = require('./lib/groupRoles');
const configCommands = require('./lib/configCommands');
const roleCommands = require('./lib/roleCommands');
const groupLock = require('./lib/groupLock');
const autoMaintenance = require('./lib/autoMaintenance');

// ==========================================
// CONFIG LOADER
// ==========================================
const CONFIG_PATH = path.join(__dirname, 'dashboard', 'config.json');
let BOT_CONFIG = {};

function loadConfig() {
    try {
        if (!fs.existsSync(CONFIG_PATH)) {
            BOT_CONFIG = {
                owner: { number: process.env.OWNER_NUMBER || '', name: 'Owner', multi: [] },
                bot: { name: 'Bot WA', prefix: '.', pp: '' },
                features: { ai: true, moderation: true, welcome: true, goodbye: true, sticker: true, antilink: true, antispam: true, afk: true, spotify: false },
                moderation: { maxWarnings: 3, antilink: true, antispam: true },
                welcome: { text: 'Selamat datang @user di *@group*! 🎉', banner: '' },
                goodbye: { text: 'Sampai jumpa @user 👋', banner: '' },
                ai: { provider: 'gemini', apiKey: '' },
                security: { lockAction: process.env.LOCK_ACTION || 'ignore' }
            };
            return;
        }
        BOT_CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
        auth.reloadOwners(BOT_CONFIG);
        logger.info({ owner: BOT_CONFIG.owner?.number }, 'Config dimuat');
    } catch (e) {
        logger.error({ err: e.message }, 'Gagal baca config');
    }
}
loadConfig();

try {
    fs.watch(CONFIG_PATH, (event) => {
        if (event === 'change') setTimeout(loadConfig, 200);
    });
} catch (e) {}

// ==========================================
// COMMAND REGISTRY
// ==========================================
const commands = new Map();

function register(name, handler, opts = {}) {
    commands.set(name.toLowerCase(), {
        handler,
        permission: opts.permission || `cmd:${name.toLowerCase()}`,
        ownerOnly: !!opts.ownerOnly,
        groupOnly: !!opts.groupOnly,
        adminOnly: !!opts.adminOnly,
        description: opts.description || '',
    });
}

// --- Daftar Perintah ---
register('ping', async (sock, msg) => {
    const latency = Date.now() - (msg.messageTimestamp * 1000 || Date.now());
    await sock.sendMessage(msg.key.remoteJid, { text: `🏓 Pong!\n⏱️ Latency: ${Math.abs(latency)}ms` });
});
register('help', async (sock, msg, args, ctx, botConfig) => {
    const from = msg.key.remoteJid;
    const userRole = roles.getRole(ctx.senderNorm, botConfig);
    const prefix = botConfig.bot?.prefix || '.';
    let txt = `📖 *DAFTAR PERINTAH*\n\n`;
    for (const [name, cmd] of commands.entries()) {
        const allowed = cmd.ownerOnly ? userRole === roles.ROLES.PRIMARY : roles.hasPermission(userRole, cmd.permission);
        if (allowed) txt += `${prefix}${name}, `;
    }
    await sock.sendMessage(from, { text: txt });
});

// AFK
register('afk', afk.cmdAfk);
register('back', afk.cmdBack);
register('afklist', afk.cmdAfkList, { ownerOnly: true });

// Moderasi
register('warn', moderation.cmdWarn, { adminOnly: true, groupOnly: true });
register('resetwarn', moderation.cmdResetWarn, { adminOnly: true, groupOnly: true });
register('warnlist', moderation.cmdWarnList, { groupOnly: true });

// AI
register('ai', ai.cmdAI);
register('resetai', ai.cmdResetAI);

// Stiker & HD
register('sticker', sticker.cmdSticker);
register('stiker', sticker.cmdSticker);
register('s', sticker.cmdSticker);
register('hd', imageEnhance.cmdEnhance);
register('enhance', imageEnhance.cmdEnhance);
register('video', videoSearch.cmdVideoSearch);
register('spotify', spotify.cmdSpotify);

// Ekonomi
register('daily', economy.cmdDaily);
register('work', economy.cmdWork);
register('transfer', economy.cmdTransfer);
register('saldo', economy.cmdBalance);
register('balance', economy.cmdBalance);
register('lb', economy.cmdLeaderboard);
register('leaderboard', economy.cmdLeaderboard);

// Minigame
register('mancing', minigame.cmdMancing);
register('nanem', minigame.cmdNanem);
register('tambang', minigame.cmdTambang);
register('inventory', minigame.cmdInventory);
register('inv', minigame.cmdInventory);
register('jual', minigame.cmdSell);

// Stats
register('profil', stats.cmdProfile);
register('profile', stats.cmdProfile);
register('stats', stats.cmdProfile);
register('topmember', stats.cmdTopMember, { groupOnly: true });
register('oldmember', stats.cmdOldMember, { groupOnly: true });

// Group Roles
register('addrole', groupRoles.cmdAddRole, { groupOnly: true });
register('delrole', groupRoles.cmdDelRole, { groupOnly: true });
register('roles', groupRoles.cmdListRoles, { groupOnly: true });
register('myroles', groupRoles.cmdMyRoles, { groupOnly: true });

// Group Utils
register('tagall', groupUtils.cmdTagAll, { adminOnly: true, groupOnly: true });
register('infogrup', groupUtils.cmdInfoGroup, { groupOnly: true });
register('member', groupUtils.cmdMemberList, { groupOnly: true });
register('kick', groupUtils.cmdKick, { adminOnly: true, groupOnly: true });
register('promote', groupUtils.cmdPromote, { adminOnly: true, groupOnly: true });
register('demote', groupUtils.cmdDemote, { adminOnly: true, groupOnly: true });
register('linkgrup', groupUtils.cmdLinkGroup, { adminOnly: true, groupOnly: true });
register('open', groupUtils.cmdSetGroupOpen, { adminOnly: true, groupOnly: true });
register('close', groupUtils.cmdSetGroupClose, { adminOnly: true, groupOnly: true });

// Config Commands
register('config', configCommands.cmdConfig);
register('setwelcome', configCommands.cmdSetWelcome);
register('setgoodbye', configCommands.cmdSetGoodbye);
register('setbanner', configCommands.cmdSetBanner);
register('toggle', configCommands.cmdToggle);
register('setmaxwarn', configCommands.cmdSetMaxWarn);
register('setantilink', configCommands.cmdSetAntilink);
register('setantispam', configCommands.cmdSetAntispam);

// Role Commands
register('addcoowner', roleCommands.cmdAddCoowner, { ownerOnly: true });
register('removecoowner', roleCommands.cmdRemoveCoowner, { ownerOnly: true });
register('listcoowner', roleCommands.cmdListCoowner, { ownerOnly: true });
register('role', roleCommands.cmdRole);

// Lock Commands
register('addgroup', groupLock.cmdAddGroup, { ownerOnly: true });
register('removegroup', groupLock.cmdRemoveGroup, { ownerOnly: true });
register('listgroups', groupLock.cmdListGroups, { ownerOnly: true });
register('lockstatus', groupLock.cmdLockStatus);
register('setlockaction', groupLock.cmdSetLockAction, { ownerOnly: true });

// Owner
register('restart', async (sock, msg) => {
    await sock.sendMessage(msg.key.remoteJid, { text: '🔄 Restarting bot...' });
    setTimeout(() => process.exit(0), 1000);
}, { ownerOnly: true });
register('botstats', async (sock, msg) => {
    const mem = autoMaintenance.getMemoryMB();
    await sock.sendMessage(msg.key.remoteJid, { text: `📊 *BOT STATS*\n⏱️ Uptime: ${helpers.formatDuration(process.uptime() * 1000)}\n💾 RAM: ${mem.rss} MB` });
}, { ownerOnly: true });

// ==========================================
// MESSAGE HANDLER
// ==========================================
async function handleMessage(sock, msg) {
    if (!msg.message || msg.key.fromMe) return;
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!from || !sender || from === 'status@broadcast') return;

    const senderNorm = helpers.normalizeJid(sender);
    const text = helpers.extractText(msg);
    const prefix = BOT_CONFIG.bot?.prefix || '.';

    // 1. Group Lock
    if (from.endsWith('@g.us') && !groupLock.isWhitelisted(from)) {
        if (!auth.isOwner(senderNorm, BOT_CONFIG)) return;
    }

    // 2. Track Stats
    stats.trackMessage(msg);

    // 3. AFK
    await afk.checkWelcomeBack(sock, msg, BOT_CONFIG);
    await afk.checkMentionsForAfk(sock, msg, BOT_CONFIG);

    // 4. Auto Moderate
    if (await moderation.autoModerate(sock, msg, BOT_CONFIG)) return;

    // 5. Command Parsing
    if (!text || !text.startsWith(prefix)) return;
    const args = text.slice(prefix.length).trim().split(/\s+/);
    const cmd = (args.shift() || '').toLowerCase();
    const command = commands.get(cmd);
    if (!command) return;

    // 6. Permission Check
    const userRole = roles.getRole(senderNorm, BOT_CONFIG);
    if (command.ownerOnly && userRole !== roles.ROLES.PRIMARY) return;
    if (!command.ownerOnly && !roles.hasPermission(userRole, command.permission)) return;
    if (command.groupOnly && !from.endsWith('@g.us')) return;
    
    // 7. Rate Limit
    if (!rateLimit.check(senderNorm, cmd).allowed) return;

    try { stmts.bumpCommand.run(cmd, Date.now()); } catch {}
    
    // 8. Execute
    try {
        await command.handler(sock, msg, args, { from, sender, senderNorm, text, prefix, isGroup: from.endsWith('@g.us') }, BOT_CONFIG);
    } catch (e) {
        logger.error({ err: e.message, cmd }, `Error cmd .${cmd}`);
    }
}

// ==========================================
// BOT STARTUP
// ==========================================
let isShuttingDown = false;
let currentSock = null;

async function startBot() {
    if (isShuttingDown) return;
    const { state, saveCreds } = await useMultiFileAuthState(process.env.SESSION_DIR || 'auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version, auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
        logger: pino({ level: 'silent' }), printQRInTerminal: false, browser: ['Bot WA', 'Chrome', '1.0.0']
    });
    currentSock = sock;

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) qrcode.generate(qr, { small: true });
        
        if (connection === 'close') {
            const statusCode = (lastDisconnect?.error instanceof Boom) ? lastDisconnect.error.output?.statusCode : null;
            if (statusCode !== DisconnectReason.loggedOut) setTimeout(startBot, 5000);
            else process.exit(1);
        } else if (connection === 'open') {
            logger.info(`✅ Bot terhubung sebagai ${sock.user?.id}`);
            fs.writeFileSync(path.join(__dirname, 'bot-status.json'), JSON.stringify({ connected: true, uptime: process.uptime() }));
            
            autoMaintenance.setNotifier(async (text) => {
                if (BOT_CONFIG.owner?.number && currentSock) await currentSock.sendMessage(`${BOT_CONFIG.owner.number}@s.whatsapp.net`, { text });
            });
            setTimeout(() => groupLock.scanOnConnect(sock, BOT_CONFIG), 5000);
        }
    });

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) { await handleMessage(sock, msg).catch(e => logger.error({ err: e.message }, 'msg error')); }
    });

    sock.ev.on('group-participants.update', async (update) => {
        const { id: groupJid, participants, action } = update;
        if (!groupJid || !Array.isArray(participants)) return;
        
        const botNum = sock.user?.id?.split('@')[0].split(':')[0];
        if (botNum && participants.some(p => p.split('@')[0].split(':')[0] === botNum) && action === 'add') {
            await groupLock.handleLockedGroup(sock, groupJid, '(Grup Baru)', BOT_CONFIG, 'bot-added');
            return;
        }

        for (const userJid of participants) {
            if (action === 'add') {
                stats.trackJoin(groupJid, userJid);
                await welcome.sendWelcome(sock, groupJid, userJid, BOT_CONFIG);
            } else if (action === 'remove') {
                await welcome.sendGoodbye(sock, groupJid, userJid, BOT_CONFIG);
                try { stmts.resetWarn.run(groupJid, userJid); } catch {}
            }
        }
    });
    return sock;
}

autoMaintenance.start();
startBot().catch(e => { logger.error({ err: e.message }, 'Fatal'); process.exit(1); });

const shutdown = (sig) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    autoMaintenance.stop();
    try { db.close(); } catch {}
    setTimeout(() => process.exit(0), 2000);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));