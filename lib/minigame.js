const { db, stmts } = require('./db');
const { normalizeJid, jidToNumber, formatDuration, formatNumber } = require('./helpers');
const logger = require('./logger');
const { parseAmount } = require('./economy');
const items = require('./items');
const quest = require('./quest');
const tax = require('./tax');

const GAMES = {
    mancing: {
        cooldownMs: 15 * 60 * 1000,
        minReward: 50, maxReward: 200,
        items: [
            { id: 'ikan_lele', name: '🐟 Ikan Lele', weight: 40, value: 1250 },
            { id: 'ikan_nila', name: '🐠 Ikan Nila', weight: 30, value: 1500 },
            { id: 'ikan_kakap', name: '🐟 Kakap Merah', weight: 15, value: 1750 },
            { id: 'ikan_hiu', name: '🦈 Hiu Kecil', weight: 10, value: 3000 },
            { id: 'ikan_legendaris', name: '🐉 Ikan Legendaris', weight: 5, value: 7000 },
        ],
        verbs: ['mendapat', 'menangkap', 'mengail'],
    },
    nanem: {
        cooldownMs: 30 * 60 * 1000,
        minReward: 80, maxReward: 250,
        items: [
            { id: 'padi', name: '🌾 Padi', weight: 40, value: 2500 },
            { id: 'jagung', name: '🌽 Jagung', weight: 30, value: 3000 },
            { id: 'cabai', name: '🌶️ Cabai', weight: 20, value: 3500 },
            { id: 'semangka', name: '🍉 Semangka', weight: 8, value: 5500 },
            { id: 'bunga_emas', name: '🌻 Bunga Emas', weight: 2, value: 9000 },
        ],
        verbs: ['memanen', 'mendapat', 'menghasilkan'],
    },
    tambang: {
        cooldownMs: 45 * 60 * 1000,
        minReward: 100, maxReward: 300,
        items: [
            { id: 'batu', name: '🪨 Batu', weight: 40, value: 1000 },
            { id: 'tembaga', name: '🟤 Tembaga', weight: 30, value: 5500 },
            { id: 'perak', name: '⚪ Perak', weight: 15, value: 7000 },
            { id: 'emas', name: '🟡 Emas', weight: 10, value: 9500 },
            { id: 'berlian', name: '💎 Berlian', weight: 5, value: 12000 },
        ],
        verbs: ['menambang', 'menemukan', 'menggali'],
    },
};

function pickItem(items) {
    const totalWeight = items.reduce((s, i) => s + i.weight, 0);
    let r = Math.random() * totalWeight;
    for (const item of items) {
        r -= item.weight;
        if (r <= 0) return item;
    }
    return items[0];
}

async function runGame(sock, msg, gameKey) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const game = GAMES[gameKey];
    if (!game) return;

    stmts.createEconomy.run(jid);
    const now = Date.now();
    const cd = stmts.getCooldown.get(jid, gameKey);
    
    if (cd && cd.expires_at > now) {
        return sock.sendMessage(from, { text: `⏳ Kamu sudah lelah ${gameKey}. Tunggu *${formatDuration(cd.expires_at - now)}* lagi.` });
    }

    const item = pickItem(game.items);
    const baseReward = Math.floor(game.minReward + Math.random() * (game.maxReward - game.minReward));
    const totalReward = baseReward + item.value;

    stmts.addBalance.run(totalReward, totalReward, jid);
    stmts.addItem.run(jid, item.id, 1);
    stmts.setCooldown.run(jid, gameKey, now + game.cooldownMs);

    const verb = game.verbs[Math.floor(Math.random() * game.verbs.length)];
    const e = stmts.getEconomy.get(jid);
    const emoji = { mancing: '🎣', nanem: '🌱', tambang: '⛏️' }[gameKey];

    await sock.sendMessage(from, {
        text: `${emoji} *${gameKey.toUpperCase()}*\n\nKamu ${verb} *${item.name}*!\n\n💰 Nilai item: *${item.value}* koin\n🎁 Bonus: *${baseReward}* koin\n━━━━━━━━━━━━━━━━━━\n✅ Total: *${totalReward}* koin\n💳 Saldo: *${formatNumber(e?.balance || 0)}* koin\n⏳ Cooldown: ${formatDuration(game.cooldownMs)}`,
        mentions: [sender],
    });
    await quest.track(sock, msg, gameKey);
}


async function cmdHasil(sock, msg) {
    const from = msg.key.remoteJid;
    const groups = [
        ['🎣 MANCING', 'mancing'],
        ['🌱 NANEM', 'nanem'],
        ['⛏️ NAMBANG', 'tambang'],
    ];
    let txt = '📚 *KATALOG ITEM HASIL AKTIVITAS*\n';
    txt += 'Daftar item, kelas, nilai, dan peluang mendapatkannya.\n';
    for (const [title, key] of groups) {
        const game = GAMES[key];
        const totalWeight = game.items.reduce((sum, item) => sum + item.weight, 0);
        txt += `\n━━━━━━━━━━━━━━━━━━\n*${title}*\n━━━━━━━━━━━━━━━━━━\n`;
        for (const item of game.items) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            const chance = (item.weight / totalWeight * 100).toFixed(1).replace('.', ',');
            txt += `${tier.emoji} *${item.name}*\n`;
            txt += `   Kelas: ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin\n`;
            txt += `   Peluang: ${chance}%\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }
    }
    const dungeon = require('./dungeon');
    txt += '\n━━━━━━━━━━━━━━━━━━\n🏰 *HASIL DUNGEON*\n━━━━━━━━━━━━━━━━━━\n';
    for (const [index, zone] of dungeon.ZONES.entries()) {
        txt += `\n${zone.emoji} *${index + 1}. ${zone.name}* (Lv ${zone.lvl}+)\n`;

        // Gabungkan drop monster biasa berdasarkan ID item agar setiap item hanya tampil sekali.
        const normalDrops = new Map();
        for (const monster of zone.monsters) {
            for (const drop of monster.drops) {
                const item = dungeon.DROP_ITEMS.find((x) => x.id === drop.id);
                if (!item) continue;
                if (!normalDrops.has(drop.id)) {
                    normalDrops.set(drop.id, { item, sources: [] });
                }
                normalDrops.get(drop.id).sources.push({
                    monster: monster.name,
                    chance: (drop.chance * 100).toFixed(1).replace('.', ','),
                });
            }
        }

        txt += '*📦 ITEM MONSTER BIASA*\n';
        for (const { item, sources } of normalDrops.values()) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            txt += `${tier.emoji} *${item.name}* — ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin\n`;
            txt += `   Sumber: ${sources.map((s) => s.monster).join(', ')}\n`;
            txt += `   Drop: ${sources.map((s) => `${s.chance}%`).join(' / ')}\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }

        txt += `☠️ *ITEM BOSS — ${zone.boss.name}*\n`;
        // Boss ditampilkan terpisah; peluang tetap per drop dan tidak dijumlahkan.
        const bossDrops = new Map();
        for (const drop of zone.boss.drops) {
            const item = dungeon.DROP_ITEMS.find((x) => x.id === drop.id);
            if (item && !bossDrops.has(drop.id)) bossDrops.set(drop.id, { item, chance: drop.chance });
        }
        for (const { item, chance } of bossDrops.values()) {
            const tier = items.TIERS[items.tierForValue(item.value)];
            const chanceText = (chance * 100).toFixed(1).replace('.', ',');
            txt += `${tier.emoji} *${item.name}* — ${tier.label}\n`;
            txt += `   Nilai: ${formatNumber(item.value)} koin | Drop: ${chanceText}%\n`;
            txt += `   ID: \`${item.id}\`\n\n`;
        }
    }
    txt += '━━━━━━━━━━━━━━━━━━\nGunakan *.inventory* untuk melihat item milikmu.';
    await sock.sendMessage(from, { text: txt });
}
const cmdMancing = (sock, msg) => runGame(sock, msg, 'mancing');
const cmdNanem = (sock, msg) => runGame(sock, msg, 'nanem');
const cmdTambang = (sock, msg) => runGame(sock, msg, 'tambang');

// ---- Filter tingkat (tier) & nama untuk .inventory dan .jual all ----
const TIER_WORDS = {
    umum: 'common', common: 'common', lumayan: 'uncommon', uncommon: 'uncommon', langka: 'rare', rare: 'rare',
    epik: 'epic', epic: 'epic', legendaris: 'legendary', legendary: 'legendary', mitos: 'mythic', mythic: 'mythic',
};
const TIER_IDS = Object.keys(items.TIERS).sort((a, b) => items.TIERS[a].order - items.TIERS[b].order);

// Token: "epik", "<=langka" (tingkat itu dan di bawahnya), ">=epik" (tingkat itu dan di atasnya), selain itu = filter nama/ID
function parseFilter(tokens) {
    const tiers = new Set(); const words = [];
    for (const raw of tokens) {
        const t = String(raw).toLowerCase();
        const m = t.match(/^(<=|>=|<|>)?([a-z]+)$/);
        const id = m && TIER_WORDS[m[2]];
        if (id) {
            const ord = TIER_IDS.indexOf(id);
            const op = m[1] || '';
            for (const k of TIER_IDS) {
                const o = TIER_IDS.indexOf(k);
                if ((!op && o === ord) || (op === '<=' && o <= ord) || (op === '<' && o < ord) || (op === '>=' && o >= ord) || (op === '>' && o > ord)) tiers.add(k);
            }
        } else if (t) words.push(t);
    }
    return { tiers, words };
}
const matchFilter = (meta, f) => (!f.tiers.size || f.tiers.has(meta.tier))
    && f.words.every((w) => meta.id.toLowerCase().includes(w) || meta.name.toLowerCase().includes(w));

function loadInventory(jid) {
    return stmts.listInventory.all(jid).map((r) => ({ ...r, meta: items.getItemMeta(r.item_id) })).filter((r) => r.meta)
        .sort((a, b) => items.TIERS[b.meta.tier].order - items.TIERS[a.meta.tier].order || b.meta.value - a.meta.value);
}
// Tren harga 24 jam untuk satu item (▲/▼), supaya pemain tahu kapan enak menjual
function trendOf(meta) {
    const pasar = require('./pasar');
    const sh = items.getShopItem(meta.id);
    return pasar.arrow(sh ? pasar.change(sh) : pasar.marketChange(meta.id, meta.base));
}
// Total koin yang dipegang (dompet + bank); batas saldo berlaku untuk jumlah ini
const holdings = (jid) => { const e = stmts.getEconomy.get(jid); return (e?.balance || 0) + (e?.bank || 0); };
const unitSellPrice = (meta) => { const sh = items.getShopItem(meta.id); return sh ? require('./pasar').sellPrice(sh) : meta.value; };

async function cmdInventory(sock, msg, args = []) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const all = loadInventory(jid);

    if (all.length === 0) return sock.sendMessage(from, { text: '🎒 Inventory kosong.\nCoba *.mancing*, *.nanem*, *.tambang*, *.dungeon*, atau beli di *.shop*.' });

    const filter = parseFilter(args);
    const enriched = all.filter((r) => matchFilter(r.meta, filter));
    if (!enriched.length) return sock.sendMessage(from, { text: '🎒 Tidak ada item yang cocok dengan filter itu.\nTingkat: umum, lumayan, langka, epik, legendaris, mitos.' });

    // ringkasan jumlah per tingkat (dari seluruh inventory)
    const count = {}; for (const r of all) count[r.meta.tier] = (count[r.meta.tier] || 0) + r.quantity;
    const summary = [...TIER_IDS].reverse().filter((k) => count[k]).map((k) => `${items.TIERS[k].emoji} ${items.TIERS[k].label} ${count[k]}`).join(' • ');

    let txt = `🎒 *INVENTORY @${jidToNumber(sender)}*\n${summary}\n`;
    let totalValue = 0; let lastTier = null;
    for (const row of enriched) {
      const tier = row.meta.tier;
      if (tier !== lastTier) {
        const group = enriched.filter((r) => r.meta.tier === tier);
        const gv = group.reduce((a, r) => a + r.meta.value * r.quantity, 0);
        txt += `\n${items.TIERS[tier].emoji} *${items.TIERS[tier].label.toUpperCase()}* — ${group.length} jenis • ${formatNumber(gv)} koin\n`;
        lastTier = tier;
      }
      const value = row.meta.value * row.quantity;
      totalValue += value;
      txt += `  ${row.meta.name} (\`${row.meta.id}\`) × ${row.quantity} = *${formatNumber(value)}* koin ${trendOf(row.meta)}\n`;
    }

    const priciest = enriched[0];
    const cheapest = enriched[enriched.length - 1];
    txt += `\n━━━━━━━━━━━━━━━━━━\n💎 Total nilai${args.length ? ' (terfilter)' : ''}: *${formatNumber(totalValue)}* koin`;
    if (priciest) txt += `\n🏆 Termahal/langka: ${priciest.meta.name} (${items.TIERS[priciest.meta.tier].label})`;
    if (cheapest && cheapest.meta.id !== priciest?.meta.id) txt += `\n🔹 Termurah: ${cheapest.meta.name}`;
    txt += `\n📈 Panah = tren harga 24 jam. Harga ikut inflasi (*.inflasi*) dan turun kalau banyak pemain menyimpan/menjual item yang sama — jual saat ▲.\n\n🔎 Filter: *.inv epik* • *.inv ikan* • *.inv <=langka*\nJual: *.jual [item_id] [jumlah]* • Jual massal: *.jual all [filter]*\nLelang: *.lelang [item_id] [jumlah] [harga_awal] [menit]*`;

    await sock.sendMessage(from, { text: txt, mentions: [sender] });
}

// .jual all [filter...] [ya]  — pratinjau dulu, jual setelah konfirmasi "ya"
async function sellBulk(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const tokens = args.slice(1);
    const confirmed = tokens.some((t) => ['ya', 'yes', 'ok', 'konfirmasi'].includes(String(t).toLowerCase()));
    const filter = parseFilter(tokens.filter((t) => !['ya', 'yes', 'ok', 'konfirmasi'].includes(String(t).toLowerCase())));
    const rows = loadInventory(jid).filter((r) => matchFilter(r.meta, filter)).map((r) => {
        const unit = unitSellPrice(r.meta);
        return { ...r, unit, total: unit * r.quantity, shop: !!items.getShopItem(r.meta.id) };
    });
    const cmdText = ['.jual all', ...tokens.filter((t) => !['ya', 'yes', 'ok', 'konfirmasi'].includes(String(t).toLowerCase()))].join(' ');
    if (!rows.length) return sock.sendMessage(from, { text: '❌ Tidak ada item yang cocok untuk dijual.\nTingkat: umum, lumayan, langka, epik, legendaris, mitos. Contoh: *.jual all umum*' });

    const gross = rows.reduce((a, r) => a + r.total, 0);
    const taxAmount = Math.floor(gross * tax.RATE);
    const total = gross - taxAmount;
    const qty = rows.reduce((a, r) => a + r.quantity, 0);
    const { MAX_BALANCE } = require('./db');
    const wallet = holdings(jid); // dompet + bank (batas saldo menghitung keduanya)

    if (!confirmed) {
        const per = {};
        for (const r of rows) { const g = per[r.meta.tier] ||= { n: 0, kinds: 0, total: 0 }; g.n += r.quantity; g.kinds++; g.total += r.total; }
        let txt = `🧾 *PRATINJAU JUAL MASSAL*\n\n`;
        for (const k of [...TIER_IDS].reverse()) if (per[k]) txt += `${items.TIERS[k].emoji} ${items.TIERS[k].label}: ${per[k].kinds} jenis • ${per[k].n} buah → *${formatNumber(per[k].total)}* koin\n`;
        txt += `\n📦 Total ${rows.length} jenis, ${qty} buah\n💰 Nilai penjualan: ${formatNumber(gross)}\n🧾 Pajak 6%: ${formatNumber(taxAmount)}\n💰 Kamu akan menerima: *${formatNumber(total)}* koin`;
        if (rows.some((r) => r.shop)) txt += `\n_Item shop dijual ${require('./pasar').SELL_RATIO * 100}% harga pasar saat ini; item lain sesuai harga pasar saat ini._`;
        if (rows.some((r) => items.TIERS[r.meta.tier].order >= 5)) txt += `\n⚠️ _Termasuk item Legendaris/Mitos!_`;
        if (wallet + total > MAX_BALANCE) txt += `\n❌ Saldo dompet akan melebihi batas ${formatNumber(MAX_BALANCE)}. Kurangi dengan filter.`;
        txt += `\n\nKonfirmasi: *${cmdText} ya*`;
        return sock.sendMessage(from, { text: txt, mentions: [sender] });
    }

    if (wallet + total > MAX_BALANCE) return sock.sendMessage(from, { text: `❌ Hasil penjualan (${formatNumber(total)}) membuat saldo melebihi batas ${formatNumber(MAX_BALANCE)}. Jual sebagian dengan filter, mis. *.jual all umum ya*.` });

    const pasar = require('./pasar');
    const done = db.transaction(() => {
        for (const r of rows) {
            const cur = stmts.getItem.get(jid, r.item_id)?.quantity || 0;
            if (cur < r.quantity) return false; // inventory berubah di tengah jalan
        }
        for (const r of rows) {
            stmts.removeItem.run(r.quantity, jid, r.item_id);
            pasar.recordSell(r.item_id, r.quantity); // jual banyak → harga item itu turun
        }
        tax.collect(gross);
        stmts.addBalance.run(total, total, jid);
        return true;
    })();
    pasar.refreshSupply();
    if (!done) return sock.sendMessage(from, { text: '❌ Inventory berubah saat diproses. Coba lagi.' });
    await sock.sendMessage(from, { text: `💸 *JUAL MASSAL BERHASIL*\n\n📦 ${rows.length} jenis • ${qty} buah terjual\n🧾 Pajak 6%: ${formatNumber(taxAmount)}\n💰 Diterima: *${formatNumber(total)}* koin`, mentions: [sender] });
}

async function cmdSell(sock, msg, args) {
    if (['all', 'semua'].includes(String(args[0] || '').toLowerCase())) return sellBulk(sock, msg, args);
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const jid = normalizeJid(sender);
    const itemId = (args[0] || '').toLowerCase();
    const qty = args[1] === undefined ? 1 : parseAmount(args[1]);

    if (!itemId || !qty) return sock.sendMessage(from, { text: '❌ Format: *.jual [item_id] [jumlah]*\nJual massal: *.jual all [filter]* (mis. *.jual all umum*, *.jual all <=langka*, *.jual all ikan*)\nLihat item di *.inventory*.' });

    const inv = stmts.getItem.get(jid, itemId);
    if (!inv || inv.quantity < qty) return sock.sendMessage(from, { text: `❌ Kamu tidak punya *${itemId}* sebanyak ${qty}.` });

    const meta = items.getItemMeta(itemId);
    if (!meta) return sock.sendMessage(from, { text: `❌ Item *${itemId}* tidak dikenal.` });

    // Item shop dijual ke pasar: harga pasar saat ini × 80% (ada selisih beli-jual); item hasil game tetap sesuai nilainya
    const shopItem = items.getShopItem(itemId);
    const unit = shopItem ? require('./pasar').sellPrice(shopItem) : meta.value;
    const gross = unit * qty;
    const taxAmount = Math.floor(gross * tax.RATE);
    const total = gross - taxAmount;
    const { MAX_BALANCE: MAXB } = require('./db');
    if (holdings(jid) + total > MAXB) return sock.sendMessage(from, { text: `❌ Hasil penjualan (${formatNumber(total)}) membuat saldo (dompet + bank) melebihi batas ${formatNumber(MAXB)}. Tarik/pakai uangmu dulu atau jual sebagian.` });
    stmts.removeItem.run(qty, jid, itemId);
    require('./pasar').recordSell(itemId, qty); // jual banyak → harga item itu turun
    require('./pasar').refreshSupply();
    tax.collect(gross);
    stmts.addBalance.run(total, total, jid);

    await sock.sendMessage(from, { text: `💸 *JUAL BERHASIL*\n\n${meta.name} × ${qty}\n📉 Harga jual pasar: ${formatNumber(unit)}/buah ${trendOf(meta)}\n🧾 Pajak 6%: ${formatNumber(taxAmount)}\n💰 Diterima: *${formatNumber(total)}* koin`, mentions: [sender] });
}

module.exports = { GAMES, cmdMancing, cmdNanem, cmdTambang, cmdInventory, cmdSell, cmdHasil };