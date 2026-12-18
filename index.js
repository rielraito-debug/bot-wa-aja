require('dotenv').config();
require('./lib/quietSignal');
const fs = require('fs');
const path = require('path');
const pino = require('pino');

// Baileys berbentuk ESM dengan top-level await, jadi harus dimuat lewat import()
let makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, downloadMediaMessage;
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
const waifu = require('./lib/waifu');
const spotify = require('./lib/spotify');
const economy = require('./lib/economy');
const taruhan = require('./lib/taruhan');
const tebak = require('./lib/tebak');
const minigame = require('./lib/minigame');
const dungeon = require('./lib/dungeon');
const shop = require('./lib/shop');
const auction = require('./lib/auction');
const stats = require('./lib/stats');
const groupRoles = require('./lib/groupRoles');
const configCommands = require('./lib/configCommands');
const roleCommands = require('./lib/roleCommands');
const groupLock = require('./lib/groupLock');
const autoMaintenance = require('./lib/autoMaintenance');
const menu = require('./lib/menu');
const level = require('./lib/level');
const pet = require('./lib/pet');
const downloader = require('./lib/downloader');
const utilitas = require('./lib/utilitas');
const ocr = require('./lib/ocr');
const akses = require('./lib/akses');
const pelanggaran = require('./lib/pelanggaran');
const harian = require('./lib/harian');
const jackpot = require('./lib/jackpot');
const kuis = require('./lib/kuis');
const remind = require('./lib/remind');
const filters = require('./lib/filters');
const kartu = require('./lib/kartu');
const quest = require('./lib/quest');
const bank = require('./lib/bank');
const robbank = require('./lib/robbank');
const inflasi = require('./lib/inflasi');
const trading = require('./lib/trading');
const pinjaman = require('./lib/pinjaman');
const trade = require('./lib/trade');
const gacha = require('./lib/gacha');
const backup = require('./lib/backup');
const restore = require('./lib/restore');
const ownerTools = require('./lib/ownerTools');
const guard = require('./lib/guard');
const groupAdmin = require('./lib/groupAdmin');
const rangkum = require('./lib/rangkum');
const tools = require('./lib/tools');
const notes = require('./lib/notes');
const polling = require('./lib/polling');
const rugi = require('./lib/rugi');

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
                bot: { name: 'Bot WA', prefix: '.', pp: '', mode: 'public', cooldown: 3 },
                features: { ai: true, moderation: true, welcome: true, goodbye: true, sticker: true, video: true, antilink: true, antispam: true, afk: true, spotify: false, economy: true },
                moderation: { maxWarnings: 3, antilink: true, antispam: true },
                welcome: { text: 'Selamat datang @user di *@group*! 🎉', banner: '' },
                goodbye: { text: 'Sampai jumpa @user 👋', banner: '' },
                ai: { provider: 'gemini', apiKey: '' },
                security: { lockAction: process.env.LOCK_ACTION || 'ignore' }
            };
            // Simpan ke file, kalau tidak .toggle / .setwelcome dkk gagal selama dashboard belum pernah dibuka
            fs.writeFileSync(CONFIG_PATH, JSON.stringify(BOT_CONFIG, null, 2), { flag: 'wx' });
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

// Pantau FOLDER (bukan file). Dashboard menulis config secara atomik (tmp + rename),
// dan fs.watch pada satu file berhenti bekerja setelah file itu diganti lewat rename.
try {
    let reloadTimer = null;
    fs.watch(path.dirname(CONFIG_PATH), (event, filename) => {
        if (filename && filename !== path.basename(CONFIG_PATH)) return;
        clearTimeout(reloadTimer);
        reloadTimer = setTimeout(loadConfig, 200);
    });
} catch (e) {}

// ==========================================
// STATUS HEARTBEAT (dibaca oleh dashboard)
// ==========================================
const STATUS_PATH = path.join(__dirname, 'bot-status.json');
const BOT_VERSION = (() => { try { return require('./package.json').version; } catch { return '1.0.0'; } })();
let botConnected = false;
let botNumber = '';

function writeStatus() {
    try {
        const m = process.memoryUsage();
        const data = {
            connected: botConnected,
            botNumber,
            botName: BOT_CONFIG.bot?.name || 'Bot WA',
            version: BOT_VERSION,
            pid: process.pid,
            startedAt: Date.now() - Math.round(process.uptime() * 1000),
            uptime: Math.round(process.uptime()),
            rss: Math.round(m.rss / 1048576),
            heapUsed: Math.round(m.heapUsed / 1048576),
            heapTotal: Math.round(m.heapTotal / 1048576),
            external: Math.round(m.external / 1048576),
            updatedAt: Date.now(),
        };
        const tmp = `${STATUS_PATH}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(data));
        fs.renameSync(tmp, STATUS_PATH);
    } catch (e) {}
}
setInterval(writeStatus, 5000).unref();
writeStatus();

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
const helpHandler = (sock, msg, args, ctx, botConfig) => menu.sendMenu(sock, msg, commands, ctx, botConfig);
register('help', helpHandler);
register('menu', helpHandler, { permission: 'cmd:help' });
register('menuekonomi', (sock, msg, args, ctx, botConfig) => menu.sendCategoryMenu('ekonomi')(sock, msg, commands, ctx, botConfig), { permission: 'cmd:help' });
register('menugame', (sock, msg, args, ctx, botConfig) => menu.sendCategoryMenu('game')(sock, msg, commands, ctx, botConfig), { permission: 'cmd:help' });

// AFK
register('afk', afk.cmdAfk);
register('back', afk.cmdBack);
register('afklist', afk.cmdAfkList);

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
register('toimg', sticker.cmdToImg);
register('stext', sticker.cmdStext);
register('hd', imageEnhance.cmdEnhance);
register('enhance', imageEnhance.cmdEnhance);
register('video', videoSearch.cmdVideoSearch);
register('waifu', waifu.cmdWaifu);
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
register('tebakanime', tebak.cmdTebakAnime);
register('tebakgambar', tebak.cmdTebakGambar);
// .hint/.nyerah: kuis (cerdas cermat / tebak kata) lebih dulu, kalau tidak ada baru tebak gambar
register('hint', async (...a) => { if (!(await kuis.cmdHint(...a))) return tebak.cmdHint(...a); });
register('nyerah', async (...a) => { if (!(await kuis.cmdNyerah(...a))) return tebak.cmdNyerah(...a); });
register('cerdas', kuis.cmdCerdas, { groupOnly: true });
register('tebakkata', kuis.cmdTebakKata, { groupOnly: true });
register('addsoal', kuis.cmdAddSoal);
register('listsoal', kuis.cmdListSoal);
register('delsoal', kuis.cmdDelSoal);
register('pvp', pet.cmdPvp, { groupOnly: true });
register('harian', harian.cmdHarian, { groupOnly: true });
register('mingguan', harian.cmdMingguan);
register('jackpot', jackpot.cmdJackpot);
register('ban', akses.cmdBan);
register('unban', akses.cmdUnban);
register('banlist', akses.cmdBanList);
register('maintenance', akses.cmdMaintenance);
register('logpelanggaran', pelanggaran.cmdLog, { groupOnly: true });
register('antipromo', filters.cmdAntiPromo, { groupOnly: true });
register('ytmp3', downloader.cmdYtmp3);
register('tts', utilitas.cmdTts);
register('ocr', ocr.cmdOcr);
register('jadwalsholat', utilitas.cmdJadwalSholat);
register('quotes', utilitas.cmdQuotes);
register('addtebak', tebak.cmdAddTebak);
register('listtebak', tebak.cmdListTebak);
register('deltebak', tebak.cmdDelTebak);
register('slot', taruhan.slot);
register('koin', taruhan.koin);
register('dadu', taruhan.dadu);
register('suit', taruhan.suit);
register('blackjack', kartu.cmdBlackjack);
register('hit', kartu.cmdHit);
register('stand', kartu.cmdStand);
register('tebakangka', kartu.cmdTebakAngka);
register('angka', kartu.cmdAngka);
register('mines', kartu.cmdMines);
register('buka', kartu.cmdBuka);
register('cashout', kartu.cmdCashout);
register('quest', quest.cmdQuest);
register('misi', quest.cmdQuest);
register('bank', bank.cmdBank);
register('deposit', bank.cmdDeposit);
register('tarik', bank.cmdTarik);
register('rob', bank.cmdRob, { groupOnly: true });
register('robbank', robbank.cmdRobBank, { groupOnly: true });
register('inflasi', inflasi.cmdInflasi);
register('trade', trading.cmdTrade);
register('settrade', trading.cmdSetTradePrice, { ownerOnly: true });
register('portofolio', trading.cmdPortfolio);
register('jualke', trade.cmdJualKe, { groupOnly: true });
register('tukar', trade.cmdTukar, { groupOnly: true });
register('terima', trade.cmdTerima, { groupOnly: true });
register('tolak', trade.cmdTolak, { groupOnly: true });
register('batal', trade.cmdBatal, { groupOnly: true });
register('tawaran', trade.cmdTawaran, { groupOnly: true });
register('pinjam', pinjaman.cmdPinjam);
register('bayar', pinjaman.cmdBayar);
register('pinjaman', pinjaman.cmdPinjaman);
register('gacha', gacha.cmdGacha);
register('rugi', rugi.cmdRugi);
register('pet', pet.cmdPet);
register('adopt', pet.cmdAdopt);
register('feed', pet.cmdFeed);
register('train', pet.cmdTrain);
register('petjual', pet.cmdPetSell);
register('rank', level.cmdRank, { groupOnly: true });
register('level', level.cmdRank, { groupOnly: true });
register('toplevel', level.cmdTopLevel, { groupOnly: true });

// --- Downloader & Utilitas ---
register('tiktok', downloader.cmdTiktok);
register('ig', downloader.cmdInstagram);
register('yt', downloader.cmdYoutube);
register('translate', utilitas.cmdTranslate);
register('terjemah', utilitas.cmdTranslate);
register('cuaca', utilitas.cmdCuaca);
register('kurs', utilitas.cmdKurs);
register('remind', remind.cmdRemind);

// --- Moderasi tambahan (admin grup) ---
register('antitoxic', filters.cmdAntiToxic, { groupOnly: true });
register('antivirtex', filters.cmdAntiVirtex, { groupOnly: true });
register('antisw', filters.cmdAntiSw, { groupOnly: true });
register('autoreply', filters.cmdAutoReply, { groupOnly: true });
register('mancing', minigame.cmdMancing);
register('nanem', minigame.cmdNanem);
register('tambang', minigame.cmdTambang);
register('hasil', minigame.cmdHasil);
register('inventory', minigame.cmdInventory);
register('inv', minigame.cmdInventory);
register('jual', minigame.cmdSell);
register('dungeon', dungeon.cmdDungeon);
register('latihan', dungeon.cmdLatihan);
register('berburu', dungeon.cmdDungeon, { permission: 'cmd:dungeon' });

// Shop
register('shop', shop.cmdShop);
register('toko', shop.cmdShop, { permission: 'cmd:shop' });
register('beli', shop.cmdBuy);

// Lelang
register('lelang', auction.cmdLelang, { groupOnly: true });
register('bid', auction.cmdBid, { groupOnly: true });
register('lelangaktif', auction.cmdLelangAktif, { groupOnly: true });
register('batallelang', auction.cmdBatalLelang, { groupOnly: true });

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
register('resetuang', economy.cmdResetUang, { ownerOnly: true, groupOnly: true });
register('resetinv', economy.cmdResetInv, { ownerOnly: true, groupOnly: true });
register('resetinventory', economy.cmdResetInv, { ownerOnly: true, groupOnly: true, permission: 'cmd:resetinv' });
register('addcoowner', roleCommands.cmdAddCoowner, { ownerOnly: true });
register('removecoowner', roleCommands.cmdRemoveCoowner, { ownerOnly: true });
register('listcoowner', roleCommands.cmdListCoowner);
register('addsupervisor', roleCommands.cmdAddSupervisor);
register('removesupervisor', roleCommands.cmdRemoveSupervisor);
register('listsupervisor', roleCommands.cmdListSupervisor);
register('role', roleCommands.cmdRole);

// Lock Commands
register('addgroup', groupLock.cmdAddGroup);
register('removegroup', groupLock.cmdRemoveGroup);
register('listgroups', groupLock.cmdListGroups);
register('lockstatus', groupLock.cmdLockStatus);
register('setlockaction', groupLock.cmdSetLockAction, { ownerOnly: true });

// Owner
register('backup', backup.cmdBackup, { ownerOnly: true });
register('restore', restore.cmdRestore, { ownerOnly: true });
register('broadcast', ownerTools.cmdBroadcast, { ownerOnly: true });

// Penjaga & manajemen grup
register('verifikasi', guard.cmdVerifikasi, { groupOnly: true, adminOnly: true });
register('antidelete', guard.cmdAntiDelete, { groupOnly: true, adminOnly: true });
register('mute', guard.cmdMute, { groupOnly: true, adminOnly: true });
register('unmute', guard.cmdUnmute, { groupOnly: true, adminOnly: true });
register('rules', groupAdmin.cmdRules, { groupOnly: true });
register('setrules', groupAdmin.cmdSetRules, { groupOnly: true, adminOnly: true });
register('kickinactive', groupAdmin.cmdKickInactive, { groupOnly: true, adminOnly: true });
register('jadwalgrup', groupAdmin.cmdJadwalGrup, { groupOnly: true, adminOnly: true });

// AI & utilitas tambahan
register('rangkum', rangkum.cmdRangkum, { groupOnly: true });
register('qr', tools.cmdQr);
register('note', notes.cmdNote, { groupOnly: true });
register('todo', notes.cmdTodo, { groupOnly: true });
register('polling', polling.cmdPolling, { groupOnly: true });
register('vote', polling.cmdVote, { groupOnly: true });
register('absen', polling.cmdAbsen, { groupOnly: true });
register('hadir', polling.cmdHadir, { groupOnly: true });
register('restart', async (sock, msg) => {
    await sock.sendMessage(msg.key.remoteJid, { text: '🔄 Restarting bot...' });
    setTimeout(() => process.exit(0), 1000);
}, { ownerOnly: true });
register('botstats', async (sock, msg) => {
    const mem = autoMaintenance.getMemoryMB();
    await sock.sendMessage(msg.key.remoteJid, { text: `📊 *BOT STATS*\n⏱️ Uptime: ${helpers.formatDuration(process.uptime() * 1000)}\n💾 RAM: ${mem.rss} MB` });
});

// ==========================================
// FEATURE GATE (toggle di dashboard → Fitur & Modul)
// ==========================================
// Perintah yang dikunci oleh satu fitur. Fitur dianggap aktif kecuali bernilai persis `false`.
// (.sticker/.stiker/.s/.toimg/.stext sudah dicek sendiri di lib/sticker.js)
const FEATURE_GATES = {
    ai: 'ai', resetai: 'ai',
    hd: 'sticker', enhance: 'sticker',
    video: 'video',
    spotify: 'spotify',
    daily: 'economy', work: 'economy', transfer: 'economy', saldo: 'economy', balance: 'economy', lb: 'economy', leaderboard: 'economy',
    tebakanime: 'economy', tebakgambar: 'economy', slot: 'economy', koin: 'economy', dadu: 'economy', suit: 'economy', mancing: 'economy', nanem: 'economy', tambang: 'economy', hasil: 'economy', inventory: 'economy', inv: 'economy', jual: 'economy', dungeon: 'economy', berburu: 'economy',
    shop: 'economy', toko: 'economy', beli: 'economy',
    lelang: 'economy', bid: 'economy', lelangaktif: 'economy', batallelang: 'economy',
    blackjack: 'economy', hit: 'economy', stand: 'economy', tebakangka: 'economy', angka: 'economy', rugi: 'economy',
    pet: 'economy', adopt: 'economy', feed: 'economy', train: 'economy', petjual: 'economy',
    rank: 'economy', level: 'economy', toplevel: 'economy',
    rangkum: 'ai',
    mines: 'economy', buka: 'economy', cashout: 'economy', quest: 'economy', misi: 'economy', bank: 'economy', deposit: 'economy', tarik: 'economy', rob: 'economy', robbank: 'economy', inflasi: 'economy', trade: 'economy', portofolio: 'economy', gacha: 'economy', pinjam: 'economy', bayar: 'economy', jualke: 'economy', tukar: 'economy', terima: 'economy', tolak: 'economy', batal: 'economy', tawaran: 'economy', pinjaman: 'economy',
    pvp: 'economy', harian: 'economy', mingguan: 'economy', jackpot: 'economy', cerdas: 'economy', tebakkata: 'economy',
    tiktok: 'video', ig: 'video', yt: 'video', ytmp3: 'video',
    afk: 'afk', back: 'afk', afklist: 'afk',
};
const FEATURE_LABELS = { ai: 'AI Chat', sticker: 'Stiker & HD', video: 'Cari Video', spotify: 'Spotify', economy: 'Game & Fun', afk: 'AFK' };

// ==========================================
// MESSAGE HANDLER
// ==========================================
async function handleMessage(sock, msg) {
    if (!msg.message || msg.key.fromMe) return;
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    if (!from || !sender || from.endsWith('@broadcast') || from.endsWith('@newsletter')) return;

    msg.isAlbumItem = !!msg.message.associatedChildMessage || msg.message.messageContextInfo?.messageAssociation?.associationType === 1;
    msg.message = helpers.unwrapMessage(msg.message);
    if (!helpers.isChatMessage(msg.message)) return;

    roles.rememberLid(sender, msg.key.participant ? msg.key.participantAlt : msg.key.remoteJidAlt);
    const info = Object.values(msg.message).find((v) => v?.contextInfo)?.contextInfo;
    for (const j of [...(info?.mentionedJid || []), info?.participant]) roles.rememberLid(j);
    const senderNorm = helpers.normalizeJid(sender);
    const text = helpers.extractText(msg);
    const prefix = BOT_CONFIG.bot?.prefix || '.';
    const roleDebug = roles.getRole(senderNorm, BOT_CONFIG);
    const parsedCommand = text.startsWith(prefix) ? (text.slice(prefix.length).trim().split(/\s+/)[0] || '').toLowerCase() : '-';
    logger.debug({
        chat: from,
        sender: sender,
        senderNorm,
        role: roleDebug,
        fromMe: !!msg.key.fromMe,
        messageKeys: Object.keys(msg.message || {}),
        hasText: !!text,
        command: parsedCommand,
        prefix
    }, '[MESSAGE-IN] pesan diterima handler');

    // 0. Pengguna yang di-ban diabaikan total (owner & co-owner kebal)
    if (akses.isBanned(senderNorm) && roles.getRole(senderNorm, BOT_CONFIG) === roles.ROLES.PUBLIC) return;

    // 1. Group Lock
    if (from.endsWith('@g.us') && !groupLock.isWhitelisted(from)) {
        if (!auth.isOwner(senderNorm, BOT_CONFIG)) return;
    }

    // 1b. Pengguna yang diblokir (.ban) diabaikan total; yang di-mute pesannya dihapus
    if (!auth.isOwner(senderNorm, BOT_CONFIG)) {
        if (from.endsWith('@g.us') && guard.isMuted(from, senderNorm)) {
            await sock.sendMessage(from, { delete: msg.key }).catch(() => {});
            return;
        }
    }
    if (from.endsWith('@g.us')) {
        guard.remember(msg, text); // untuk anti-delete (hanya bila aktif di grup ini)
        if (text) {
            await guard.checkVerify(sock, msg, text).catch((e) => logger.error({ err: e.message }, 'verify'));
            if (!text.startsWith(prefix)) rangkum.record(msg, text);
        }
    }

    // 2. Track Stats
    try {
        const now = Date.now();
        stmts.bumpUser.run(senderNorm, now, now);
        stmts.bumpHourMessage.run(Math.floor(now / 3600000));
    } catch {}
    stats.trackMessage(msg);
    if (from.endsWith('@g.us')) { try { harian.onMessage(msg); } catch {} }

    // 3. AFK
    await afk.checkWelcomeBack(sock, msg, BOT_CONFIG);
    await afk.checkMentionsForAfk(sock, msg, BOT_CONFIG);

    // 4. Auto Moderate (anti-virtex & kata kasar lebih dulu, lalu antilink/antispam)
    if (await filters.checkMessage(sock, msg, BOT_CONFIG)) return;
    if (await moderation.autoModerate(sock, msg, BOT_CONFIG)) return;

    // 5. Command Parsing
    if (!text) return;
    if (!text.startsWith(prefix)) {
        // Jawaban tebak gambar diketik tanpa titik
        if (BOT_CONFIG.bot?.mode !== 'self' || roles.getRole(senderNorm, BOT_CONFIG) !== roles.ROLES.PUBLIC) {
            await tebak.checkAnswer(sock, msg, text);
            await kuis.checkAnswer(sock, msg, text).catch((e) => logger.error({ err: e.message }, 'kuis'));
            if (BOT_CONFIG.features?.economy !== false) await level.onMessage(sock, msg, text).catch((e) => logger.error({ err: e.message }, 'level'));
            await filters.autoReply(sock, msg, text).catch((e) => logger.error({ err: e.message }, 'autoreply'));
        }
        return;
    }
    const args = text.slice(prefix.length).trim().split(/\s+/);
    const cmd = (args.shift() || '').toLowerCase();
    const command = commands.get(cmd);
    if (!command) return;

    // 6. Permission Check
    const userRole = roles.getRole(senderNorm, BOT_CONFIG);
    // Mode "Self" (dashboard): hanya Owner & Co-Owner yang boleh memakai bot
    if (BOT_CONFIG.bot?.mode === 'self' && userRole === roles.ROLES.PUBLIC) return;
    if (command.ownerOnly && userRole !== roles.ROLES.PRIMARY) return;
    if (!command.ownerOnly && !roles.hasPermission(userRole, command.permission)) return;
    if (command.groupOnly && !from.endsWith('@g.us')) return;

    // 6b. Mode maintenance: hanya owner & co-owner
    if (userRole === roles.ROLES.PUBLIC && akses.maintenance().on) {
        const note = akses.maintenanceNotice(from);
        if (note) await sock.sendMessage(from, { text: note }).catch(() => {});
        return;
    }

    // 7. Rate Limit (jeda command diatur dari dashboard, dalam detik)
    const cooldownSec = Number(BOT_CONFIG.bot?.cooldown);
    const defaultCooldownMs = Number.isFinite(cooldownSec) && cooldownSec >= 0 ? cooldownSec * 1000 : undefined;
    // Satu jeda bersama untuk seluruh mini-game dan seluruh aksi/sesi judi agar tidak bisa spam dengan ganti command.
    const MINI_GAME_COMMANDS = new Set(['tebakanime', 'tebakgambar', 'hint', 'nyerah', 'cerdas', 'tebakkata', 'pvp', 'mancing', 'nanem', 'tambang', 'dungeon', 'berburu']);
    const JUDI_COMMANDS = new Set(['slot', 'koin', 'dadu', 'suit', 'blackjack', 'hit', 'stand', 'tebakangka', 'angka', 'mines', 'buka', 'cashout']);
    const isMiniGame = MINI_GAME_COMMANDS.has(cmd);
    const isJudi = JUDI_COMMANDS.has(cmd);
    // Blackjack dan Mines memiliki cooldown awal masing-masing. Aksi dalam
    // permainan aktif (hit/stand/buka/cashout) tidak terkena cooldown sesi.
    const isGatheringGame = ['mancing', 'nanem', 'tambang'].includes(cmd);
    const judiStartKey = cmd === 'blackjack' ? 'judi-session:blackjack'
        : cmd === 'mines' ? 'judi-session:mines' : null;
    const rateKey = judiStartKey || (isGatheringGame ? `minigame-session:${cmd}` : isMiniGame ? 'minigame-session' : cmd);
    const rateMs = judiStartKey ? 50_000 : isMiniGame ? 30_000 : defaultCooldownMs;
    const rateResult = judiStartKey ? rateLimit.check(senderNorm, rateKey, rateMs) : { allowed: true, remainingMs: 0 };
    if (!rateResult.allowed) {
        const sisaDetik = Math.max(1, Math.ceil(rateResult.remainingMs / 1000));
        const labelCooldown = isJudi ? 'sesi judi' : isMiniGame ? 'mini game' : 'command';
        await sock.sendMessage(from, {
            text: `⏳ *COOLDOWN AKTIF*\n\nKamu sedang dalam jeda ${labelCooldown}. Coba lagi dalam *${sisaDetik} detik*.`
        }).catch(() => {});
        return;
    }

    // 7b. Feature gate
    const gate = FEATURE_GATES[cmd];
    if (gate && BOT_CONFIG.features?.[gate] === false) {
        await sock.sendMessage(from, { text: `⚠️ Fitur *${FEATURE_LABELS[gate] || gate}* sedang dinonaktifkan oleh owner.` }).catch(() => {});
        return;
    }

    try {
        const now = Date.now();
        stmts.bumpCommand.run(cmd, now);
        stmts.bumpHourCommand.run(Math.floor(now / 3600000));
    } catch {}
    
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
let pairingRequested = false;
let reconnectTimer = null;
let pairingFailCount = 0;

async function startBot() {
    if (isShuttingDown) return;
    // Batas waktu untuk menghindari pemrosesan ulang pesan lama saat sinkronisasi append.
    const socketStartedAt = Math.floor(Date.now() / 1000);
    const { state, saveCreds } = await useMultiFileAuthState(process.env.SESSION_DIR || 'auth_info_baileys');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version, auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })) },
        logger: pino({ level: 'silent' }), printQRInTerminal: false, browser: ['Ubuntu', 'Chrome', '22.04.4']
    });
    roles.useRealJids(sock);
    currentSock = sock;
    // Dipakai stiker, HD, dan setbanner: unduh media dari pesan sebagai buffer
    sock.downloadMediaMessage = (m) => downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
    pairingRequested = false;
    let onlineNotificationSent = false;

    // requestPairingCode tidak menunggu balasan server, jadi penolakan (mis. 429 rate-overlimit) tidak kelihatan.
    // Pantau error iq: catat saat DEBUG_CONN, dan berhenti total kalau WhatsApp membatasi permintaan kode pairing.
    if (sock.ws && typeof sock.ws.on === 'function') {
        sock.ws.on('CB:iq,type:error', (node) => {
            if (process.env.DEBUG_CONN) logger.warn({ node: JSON.stringify(node, (k, v) => ((v && v.type === 'Buffer') || Buffer.isBuffer(v)) ? '<bin>' : v) }, 'server error iq');
            const err = Array.isArray(node && node.content) ? node.content.find((c) => c && c.tag === 'error') : null;
            if (err && err.attrs && String(err.attrs.code) === '429' && !sock.authState.creds.registered) {
                logger.error('WhatsApp membatasi permintaan kode pairing (429 rate-overlimit). Tunggu beberapa jam tanpa mencoba lagi, lalu jalankan SEKALI. Atau login QR dari perangkat lain (kosongkan BOT_NUMBER).');
                setTimeout(() => process.exit(78), 500); // 78 = supervisor jangan restart
            }
        });
    }

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            // Jika BOT_NUMBER diisi di .env: login pakai kode pairing (tanpa scan QR)
            const pairNum = String(process.env.BOT_NUMBER || '').replace(/\D/g, '');
            if (pairNum && !sock.authState.creds.registered) {
                if (!pairingRequested) {
                    pairingRequested = true;
                    try {
                        const code = await sock.requestPairingCode(pairNum);
                        console.log(`\n🔗 KODE PAIRING untuk ${pairNum}: ${String(code).match(/.{1,4}/g).join('-')}`);
                        console.log('   WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon\n');
                    } catch (e) { pairingRequested = false; logger.error({ err: e.message }, 'Gagal meminta kode pairing'); }
                }
            } else qrcode.generate(qr, { small: true });
        }

        if (connection === 'close') {
            botConnected = false;
            writeStatus();
            const statusCode = (lastDisconnect?.error instanceof Boom) ? lastDisconnect.error.output?.statusCode : null;
            if (process.env.DEBUG_CONN) logger.warn({ statusCode, registered: !!sock.authState.creds.registered }, 'connection close');
            const isLoggedOut = statusCode === DisconnectReason.loggedOut;
            const isPairing = !sock.authState.creds.registered;
            // Pairing belum selesai (kode kedaluwarsa/408, 401, dll). requestPairingCode menyimpan kredensial setengah jadi
            // (creds.me terisi), dan kalau dipakai lagi untuk reconnect, WhatsApp membalas 401. Jadi buang sesi itu dan
            // mulai bersih supaya keluar kode baru. 515 dikecualikan: itu restart normal tepat setelah pairing berhasil.
            const pairingAborted = isPairing && statusCode !== DisconnectReason.restartRequired;
            if (pairingAborted) pairingFailCount++;
            if (pairingAborted && pairingFailCount >= 3) {
                logger.error('Pairing gagal 3 kali berturut-turut. Cek BOT_NUMBER dan aplikasi WhatsApp yang dipakai, lalu jalankan ulang.');
                setTimeout(() => process.exit(78), 500); // 78 = supervisor jangan restart
            } else if (isLoggedOut && !isPairing) {
                logger.error('Sesi logout. Hapus folder auth_info_baileys lalu jalankan ulang untuk login lagi.');
                setTimeout(() => process.exit(78), 500);
            } else if (!reconnectTimer) {
                if (pairingAborted) {
                    try { fs.rmSync(process.env.SESSION_DIR || 'auth_info_baileys', { recursive: true, force: true }); } catch (e) { logger.error({ err: e.message }, 'Gagal membersihkan sesi pairing'); }
                }
                reconnectTimer = setTimeout(() => {
                    reconnectTimer = null;
                    startBot().catch((e) => logger.error({ err: e.message }, 'Gagal membuat ulang koneksi WhatsApp'));
                }, pairingAborted ? 3000 : 5000);
            }
        } else if (connection === 'open') {
            if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
            pairingFailCount = 0;
            logger.info(`✅ Bot terhubung sebagai ${sock.user?.id}`);
            botConnected = true;
            botNumber = String(sock.user?.id || '').split('@')[0].split(':')[0];
            writeStatus();

            // Satu notifikasi per socket; abaikan event open duplikat dari Baileys.
            const ownerRaw = BOT_CONFIG.owner?.number || process.env.OWNER_NUMBER || '';
            const ownerNumber = String(ownerRaw).replace(/\D/g, '');
            if (ownerNumber && !onlineNotificationSent) {
                onlineNotificationSent = true;
                try {
                    await sock.sendMessage(`${ownerNumber}@s.whatsapp.net`, {
                        text: `✅ *BOT SUDAH ONLINE*

Bot berhasil terhubung kembali setelah restart.
🤖 Nama: *${BOT_CONFIG.bot?.name || 'Bot WA'}*
📱 Nomor bot: *${botNumber || '-'}*
⏰ Waktu: *${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Makassar' })} WITA*`
                    });
                    logger.info({ ownerNumber }, 'Notifikasi bot online berhasil dikirim');
                } catch (e) {
                    logger.error({ err: e.message, ownerNumber }, 'Gagal mengirim notifikasi bot online');
                }
            } else {
                logger.warn('Notifikasi bot online dilewati: OWNER_NUMBER / owner.number belum diatur');
            }

            autoMaintenance.setNotifier(async (text) => {
                if (BOT_CONFIG.owner?.number && currentSock) await currentSock.sendMessage(`${BOT_CONFIG.owner.number}@s.whatsapp.net`, { text });
            });
            auction.init(sock);
            setTimeout(() => groupLock.scanOnConnect(sock, BOT_CONFIG), 5000);
        }
    });

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        logger.debug({
            type,
            count: Array.isArray(messages) ? messages.length : 0,
            items: (messages || []).slice(0, 10).map((msg) => ({
                chat: msg?.key?.remoteJid,
                sender: msg?.key?.participant || msg?.key?.remoteJid,
                fromMe: !!msg?.key?.fromMe,
                messageKeys: Object.keys(msg?.message || {})
            }))
        }, '[UPSERT] event pesan WhatsApp diterima');
        // Pada koneksi ini, pesan baru dapat datang sebagai "append" (terutama JID @lid).
        // Terima notify dan append, tetapi abaikan append lama hasil sinkronisasi riwayat.
        if (type !== 'notify' && type !== 'append') {
            logger.debug({ type }, '[UPSERT] event diabaikan: tipe tidak didukung');
            return;
        }
        for (const msg of messages || []) {
            if (type === 'append') {
                const rawTimestamp = msg?.messageTimestamp;
                const messageTimestamp = Number(rawTimestamp?.toNumber?.() ?? rawTimestamp);
                if (!Number.isFinite(messageTimestamp) || messageTimestamp < socketStartedAt - 5) {
                    logger.debug({
                        chat: msg?.key?.remoteJid,
                        timestamp: Number.isFinite(messageTimestamp) ? messageTimestamp : null
                    }, '[UPSERT] append lama dilewati');
                    continue;
                }
            }
            if (await guard.onRevoke(sock, msg).catch((e) => { logger.error({ err: e.message }, 'antidelete'); return true; })) {
                logger.debug({ chat: msg?.key?.remoteJid }, '[MESSAGE] dilewati oleh pemeriksaan antidelete');
                continue;
            }
            await handleMessage(sock, msg).catch(e => logger.error({
                err: e.message,
                stack: e.stack,
                chat: msg?.key?.remoteJid,
                sender: msg?.key?.participant || msg?.key?.remoteJid
            }, 'msg error'));
        }
    });

    sock.ev.on('group-participants.update', async (update) => {
        const { id: groupJid, participants, action } = update;
        if (!groupJid || !Array.isArray(participants)) return;
        
        // Baileys baru mengirim peserta sebagai objek { id, phoneNumber }, bukan teks
        const members = participants.map((p) => (typeof p === 'string' ? { id: p } : p)).filter((p) => p?.id);
        for (const p of members) roles.rememberLid(p.id, p.phoneNumber);
        const botNums = [sock.user?.id, sock.user?.lid].filter(Boolean).map((j) => j.split('@')[0].split(':')[0]);
        const isBot = (j) => !!j && botNums.includes(j.split('@')[0].split(':')[0]);
        if (action === 'add' && members.some((p) => isBot(p.id) || isBot(p.phoneNumber))) {
            await groupLock.handleLockedGroup(sock, groupJid, '(Grup Baru)', BOT_CONFIG, 'bot-added');
            return;
        }

        if (!groupLock.isWhitelisted(groupJid)) return; // grup terkunci: jangan kirim apa pun

        for (const { id: userJid, phoneNumber } of members) {
            if (isBot(userJid) || isBot(phoneNumber)) continue;
            if (action === 'add') {
                stats.trackJoin(groupJid, userJid);
                await welcome.sendWelcome(sock, groupJid, userJid, BOT_CONFIG);
                await groupAdmin.sendRules(sock, groupJid).catch(() => {});
                await guard.onJoin(sock, groupJid, userJid).catch((e) => logger.error({ err: e.message }, 'verify join'));
            } else if (action === 'remove') {
                guard.onLeave(groupJid, userJid);
                await welcome.sendGoodbye(sock, groupJid, userJid, BOT_CONFIG);
                try { stmts.resetWarn.run(groupJid, helpers.normalizeJid(userJid)); } catch {}
            }
        }
    });
    return sock;
}

autoMaintenance.start();
remind.start(() => (botConnected ? currentSock : null));
harian.start(() => (botConnected ? currentSock : null));
backup.start(() => (botConnected ? currentSock : null), () => BOT_CONFIG);
guard.start(() => (botConnected ? currentSock : null));
groupAdmin.startScheduler(() => (botConnected ? currentSock : null));
import('@kaze012/ichigo-baileys').then((baileys) => {
    ({ default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, makeCacheableSignalKeyStore, downloadMediaMessage } = baileys);
    return startBot();
}).catch(e => { logger.error({ err: e.message }, 'Fatal'); process.exit(1); });

const shutdown = (sig) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    botConnected = false;
    writeStatus();
    autoMaintenance.stop();
    try { db.close(); } catch {}
    setTimeout(() => process.exit(0), 2000);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));