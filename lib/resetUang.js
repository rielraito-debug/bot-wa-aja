// .resetuang: mengulang ekonomi dari awal untuk semua anggota grup (khusus owner, dengan konfirmasi)
const { db, stmts } = require('./db');
const roles = require('./roles');
const kartu = require('./kartu');
require('./rugi'); // memastikan tabel judi_daily ada
const { normalizeJid, jidToNumber, formatNumber } = require('./helpers');

const delDaily = db.prepare('DELETE FROM judi_daily WHERE user_jid=?');
const CONFIRM_MS = 60_000;
const pending = new Map(); // "grup:pemilik" -> waktu kedaluwarsa konfirmasi
setInterval(() => { const now = Date.now(); for (const [k, t] of pending) if (t < now) pending.delete(k); }, 60_000).unref();

// Semua kunci database milik anggota grup. Satu orang bisa tersimpan sebagai nomor HP atau LID, jadi ambil semuanya.
function memberKeys(meta) {
    const keys = new Set();
    for (const p of meta?.participants || []) {
        for (const j of [p.id, p.jid, p.phoneNumber, p.lid]) {
            if (!j) continue;
            const id = jidToNumber(j);
            if (!id) continue;
            keys.add(`${id}@s.whatsapp.net`);
            for (const a of roles.aliasesOf(id)) keys.add(`${a}@s.whatsapp.net`);
        }
    }
    return keys;
}

// Reset uang semua kunci: saldo, bank, streak daily, cooldown work, total earned/spent, dan statistik judi.
// Lelang aktif di grup dibatalkan dulu (item balik ke penjual, penawar di luar daftar dapat uangnya kembali)
// supaya tidak ada uang yang "tertahan" lalu muncul lagi setelah reset. Inventory, pet, dan level tidak disentuh.
const resetTx = db.transaction((keys, groupJid) => {
    let auctions = 0;
    for (const a of stmts.listActiveAuctionsInGroup.all(groupJid)) {
        stmts.addItem.run(a.seller_jid, a.item_id, a.quantity);
        if (a.current_bidder && !keys.has(normalizeJid(a.current_bidder))) {
            stmts.createEconomy.run(normalizeJid(a.current_bidder));
            stmts.addBalance.run(a.current_bid, a.current_bid, normalizeJid(a.current_bidder));
        }
        stmts.closeAuction.run('cancelled', a.id);
        auctions++;
    }
    let players = 0;
    for (const k of keys) {
        players += stmts.resetEconomy.run(k).changes;
        stmts.delJudiStats.run(k);
        delDaily.run(k);
        stmts.delCooldown.run(k, 'work');
    }
    return { players, auctions };
});

function resetKeys(keys, groupJid) {
    const res = resetTx(keys, groupJid);
    res.games = kartu.clearGames(keys);
    return res;
}

async function cmdResetUang(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = normalizeJid(msg.key.participant || msg.key.remoteJid);
    const key = `${from}:${sender}`;
    const yes = ['ya', 'yes', 'confirm', 'lanjut'].includes((args[0] || '').toLowerCase());

    let meta;
    try { meta = await sock.groupMetadata(from); } catch { return sock.sendMessage(from, { text: '❌ Gagal mengambil daftar anggota grup. Coba lagi sebentar.' }); }
    const keys = memberKeys(meta);

    if (!yes) {
        pending.set(key, Date.now() + CONFIRM_MS);
        let withData = 0;
        for (const k of keys) if (stmts.getEconomy.get(k)) withData++;
        return sock.sendMessage(from, {
            text: `⚠️ *RESET UANG GRUP*\n\nIni akan menghapus *saldo, bank, streak daily, dan statistik judi* semua anggota grup ini (${formatNumber(withData)} anggota punya data). Semua mulai lagi dari 0.\n`
                + `Inventory, pet, dan level tidak ikut dihapus. Lelang aktif di grup ini dibatalkan.\n\n`
                + `*Tidak bisa dibatalkan.* Ketik *.resetuang ya* dalam ${CONFIRM_MS / 1000} detik untuk melanjutkan.`,
        });
    }

    const until = pending.get(key);
    if (!until || until < Date.now()) {
        pending.delete(key);
        return sock.sendMessage(from, { text: '❌ Belum ada permintaan reset yang aktif. Ketik *.resetuang* dulu, lalu konfirmasi dengan *.resetuang ya*.' });
    }
    pending.delete(key);

    const { players, auctions, games } = resetKeys(keys, from);
    await sock.sendMessage(from, {
        text: `✅ *UANG GRUP DIRESET*\n\n👥 Data uang *${formatNumber(players)}* anggota dihapus, semua mulai dari 0.\n`
            + (auctions ? `🔨 ${auctions} lelang aktif dibatalkan.\n` : '')
            + (games ? `🃏 ${games} permainan judi yang sedang berjalan dibatalkan.\n` : '')
            + `\nSilakan mulai lagi dengan *.daily* dan *.work*.`,
    });
}

module.exports = { memberKeys, resetKeys, cmdResetUang, CONFIRM_MS };
