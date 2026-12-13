require('dotenv').config();
const fs = require('fs');
const path = require('path');
const pino = require('pino');

// Library WhatsApp ini ESM dengan top-level await: tidak bisa di-require(), harus import().
let baileys;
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
const { CONFIG_PATH, defaultConfig, readConfig } = require('./lib/config');
const { prepareMessage, resolvePn } = require('./lib/identity');

// ==========================================
// CONFIG LOADER
// ==========================================
let BOT_CONFIG = defaultConfig();

function loadConfig() {
    try {
        BOT_CONFIG = readConfig();
        auth.reloadOwners(BOT_CONFIG);
        logger.info({ owner: BOT_CONFIG.owner?.number }, 'Config dimuat');
    } catch (e) {
        logger.error({ err: e.message }, 'Gagal baca config');
    }
}
loadConfig();
// watchFile tetap bekerja walau file diganti lewat rename (cara dashboard menyimpan).
fs.watchFile(CONFIG_PATH, { interval: 1000 }, loadConfig);

// ==========================================
// STATUS UNTUK DASHBOARD
// ==========================================
const STATUS_PATH = path.join(__dirname, 'bot-status.json');
let connectedAt = null;

function writeStatus() {
    const mem = autoMaintenance.getMemoryMB();
    try {
        fs.writeFileSync(STATUS_PATH, JSON.stringify({
            connected: connectedAt !== null, connectedAt, updatedAt: Date.now(),
            memory: { rss: mem.rss, heap: mem.heapUsed },
        }));
    } catch (e) {
        logger.warn({ err: e.message }, 'Gagal tulis status');
    }
}
setInterval(writeStatus, 10_000).unref();
process.on('exit', () => { connectedAt = null; writeStatus(); });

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
        feature: opts.feature || null,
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
    const isAdmin = ctx.isGroup && await auth.isGroupAdmin(sock, from, ctx.senderNorm);
    const prefix = botConfig.bot?.prefix || '.';
    let txt = `📖 *DAFTAR PERINTAH*\n\n`;
    for (const [name, cmd] of commands.entries()) {
        const allowed = cmd.ownerOnly ? userRole === roles.ROLES.PRIMARY : roles.hasPermission(userRole, cmd.permission) || (cmd.adminOnly && isAdmin);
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
register('ai', ai.cmdAI, { feature: 'ai' });
register('resetai', ai.cmdResetAI);

// Stiker & HD
register('sticker', sticker.cmdSticker);
register('stiker', sticker.cmdSticker);
register('s', sticker.cmdSticker);
register('hd', imageEnhance.cmdEnhance);
register('enhance', imageEnhance.cmdEnhance);
register('video', videoSearch.cmdVideoSearch);
register('spotify', spotify.cmdSpotify, { feature: 'spotify' });

// Ekonomi
register('daily', economy.cmdDaily, { feature: 'economy' });
register('work', economy.cmdWork, { feature: 'economy' });
register('transfer', economy.cmdTransfer, { feature: 'economy' });
register('saldo', economy.cmdBalance, { feature: 'economy' });
register('balance', economy.cmdBalance, { feature: 'economy' });
register('lb', economy.cmdLeaderboard, { feature: 'economy' });
register('leaderboard', economy.cmdLeaderboard, { feature: 'economy' });

// Minigame
register('mancing', minigame.cmdMancing, { feature: 'economy' });
register('nanem', minigame.cmdNanem, { feature: 'economy' });
register('tambang', minigame.cmdTambang, { feature: 'economy' });
register('inventory', minigame.cmdInventory, { feature: 'economy' });
register('inv', minigame.cmdInventory, { feature: 'economy' });
register('jual', minigame.cmdSell, { feature: 'economy' });

// Stats
register('profil', stats.cmdProfile);
register('profile', stats.cmdProfile);
register('stats', stats.cmdProfile);
register('topmember', stats.cmdTopMember, { groupOnly: true });
register('oldmember', stats.cmdOldMember, { groupOnly: true });

// Group Roles
register('addrole', groupRoles.cmdAddRole, { groupOnly: true, adminOnly: true });
register('delrole', groupRoles.cmdDelRole, { groupOnly: true, adminOnly: true });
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
register('setwelcome', configCommands.cmdSetWelcome, { permission: 'config:welcome' });
register('setgoodbye', configCommands.cmdSetGoodbye, { permission: 'config:goodbye' });
register('setbanner', configCommands.cmdSetBanner, { permission: 'config:banner' });
register('toggle', configCommands.cmdToggle, { permission: 'config:features' });
register('setmaxwarn', configCommands.cmdSetMaxWarn, { permission: 'config:moderation' });
register('setantilink', configCommands.cmdSetAntilink, { permission: 'config:moderation' });
register('setantispam', configCommands.cmdSetAntispam, { permission: 'config:moderation' });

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
async function handleMessage(sock, rawMsg) {
    if (!rawMsg.message || rawMsg.key.fromMe) return;
    const from = rawMsg.key.remoteJid;
    if (!from || from === 'status@broadcast') return;

    // Buka pembungkus pesan sementara/sekali lihat dan terjemahkan LID.
    const msg = await prepareMessage(sock, rawMsg, baileys?.normalizeMessageContent);
    const sender = msg.senderJid;
    if (!sender) return;
    const senderNorm = sender;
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
    if (command.groupOnly && !from.endsWith('@g.us')) return;
    let allowed = command.ownerOnly ? userRole === roles.ROLES.PRIMARY : roles.hasPermission(userRole, command.permission);
    if (!allowed && command.adminOnly && from.endsWith('@g.us')) allowed = await auth.isGroupAdmin(sock, from, senderNorm);
    if (!allowed) return;
    if (command.feature && BOT_CONFIG.features?.[command.feature] === false) {
        await sock.sendMessage(from, { text: '⚠️ Fitur ini sedang dinonaktifkan.' });
        return;
    }
    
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
    baileys ??= await import('@kaze012/ichigo-baileys');
    const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore } = baileys;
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
            connectedAt = null;
            writeStatus();
            const statusCode = (lastDisconnect?.error instanceof Boom) ? lastDisconnect.error.output?.statusCode : null;
            if (statusCode !== DisconnectReason.loggedOut) setTimeout(startBot, 5000);
            else process.exit(1);
        } else if (connection === 'open') {
            logger.info(`✅ Bot terhubung sebagai ${sock.user?.id}`);
            connectedAt = Date.now();
            writeStatus();
            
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
        
        const ids = (p) => (typeof p === 'string' ? [p] : [p.id, p.phoneNumber, p.lid]).filter(Boolean).map(helpers.normalizeJid);
        const botIds = [sock.user?.id, sock.user?.lid].filter(Boolean).map(helpers.normalizeJid);
        if (action === 'add' && participants.some((p) => ids(p).some((id) => botIds.includes(id)))) {
            await groupLock.handleLockedGroup(sock, groupJid, '(Grup Baru)', BOT_CONFIG, 'bot-added');
            return;
        }
        if (!groupLock.isWhitelisted(groupJid)) return;

        // Library ini mengirim peserta sebagai objek { id, phoneNumber, lid }.
        for (const p of participants) {
            const nativeJid = typeof p === 'string' ? p : p.id;
            const userJid = helpers.normalizeJid(p.phoneNumber || await resolvePn(sock, nativeJid));
            if (action === 'add') {
                stats.trackJoin(groupJid, userJid);
                await welcome.sendWelcome(sock, groupJid, nativeJid, BOT_CONFIG);
            } else if (action === 'remove') {
                await welcome.sendGoodbye(sock, groupJid, nativeJid, BOT_CONFIG);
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