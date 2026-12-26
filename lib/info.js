// .lapor (lapor ke admin), .gempa (data BMKG), .libur (hari libur nasional)
const { jidToNumber } = require('./helpers');
const logger = require('./logger');

const JEDA_LAPOR = 2 * 60_000;
const lastLapor = new Map();

async function cmdLapor(sock, msg, args) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || from;
    const reply = (text, mentions = []) => sock.sendMessage(from, { text, mentions }, { quoted: msg });
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const alasan = args.join(' ').trim().slice(0, 300);
    if (!info?.participant && !alasan) return reply('❌ Reply pesan yang bermasalah dengan *.lapor [alasan]*');

    const key = `${from}:${sender}`;
    if (Date.now() - (lastLapor.get(key) || 0) < JEDA_LAPOR) return reply('⏳ Tunggu 2 menit sebelum melapor lagi.');
    let admins = [];
    try { admins = (await sock.groupMetadata(from)).participants.filter((p) => p.admin).map((p) => p.id); } catch (e) { logger.warn({ err: e.message }, 'lapor'); }
    if (!admins.length) return reply('❌ Daftar admin tidak bisa dibaca. Coba lagi sebentar.');
    lastLapor.set(key, Date.now());

    const terlapor = info?.participant;
    await reply(`🚨 *LAPORAN UNTUK ADMIN*\n\nPelapor: @${jidToNumber(sender)}${terlapor ? `\nTerlapor: @${jidToNumber(terlapor)}` : ''}\nAlasan: ${alasan || '-'}\n\n${admins.map((a) => `@${jidToNumber(a)}`).join(' ')}`,
        [sender, ...(terlapor ? [terlapor] : []), ...admins]);
}

const URL_GEMPA = 'https://data.bmkg.go.id/DataMKG/TEWS/autogempa.json';
let cache = { at: 0, data: null };

async function cmdGempa(sock, msg, args, ctx, botConfig, opts = {}) {
    const from = msg.key.remoteJid;
    const reply = (text) => sock.sendMessage(from, { text }, { quoted: msg });
    try {
        if (Date.now() - cache.at > 60_000) {
            const res = await (opts.fetch || fetch)(URL_GEMPA, { signal: AbortSignal.timeout(10_000) });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = (await res.json())?.Infogempa?.gempa;
            if (!data?.Magnitude) throw new Error('format data tidak dikenal');
            cache = { at: Date.now(), data };
        }
    } catch (e) {
        logger.warn({ err: e.message }, 'gempa');
        return reply('❌ Data gempa BMKG tidak bisa diambil saat ini.');
    }
    const g = cache.data;
    await reply(`🌏 *GEMPA TERKINI*\n\n🕒 ${g.Tanggal} ${g.Jam}\n📏 Magnitudo: ${g.Magnitude}\n⬇️ Kedalaman: ${g.Kedalaman}\n📍 ${g.Wilayah}\n⚠️ ${g.Potensi || '-'}${g.Dirasakan ? `\n🫨 Dirasakan: ${g.Dirasakan}` : ''}\n\nSumber: BMKG`);
}

// SKB 3 Menteri 2027 (setneg.go.id). Tambahkan daftar tahun berikutnya di sini.
const LIBUR = [
    ['2027-01-01', 'Tahun Baru Masehi'], ['2027-01-05', 'Isra Mikraj'],
    ['2027-02-05', 'Cuti bersama Imlek'], ['2027-02-06', 'Tahun Baru Imlek'],
    ['2027-03-08', 'Nyepi'], ['2027-03-09', 'Cuti bersama Idulfitri'], ['2027-03-10', 'Idulfitri'], ['2027-03-11', 'Idulfitri'],
    ['2027-03-12', 'Cuti bersama Idulfitri'], ['2027-03-15', 'Cuti bersama Idulfitri'],
    ['2027-03-25', 'Cuti bersama Wafat Yesus Kristus'], ['2027-03-26', 'Wafat Yesus Kristus'], ['2027-03-28', 'Paskah'],
    ['2027-05-01', 'Hari Buruh'], ['2027-05-06', 'Kenaikan Yesus Kristus'], ['2027-05-17', 'Iduladha'],
    ['2027-05-18', 'Cuti bersama Iduladha'], ['2027-05-19', 'Cuti bersama Waisak'], ['2027-05-20', 'Waisak'],
    ['2027-06-01', 'Hari Lahir Pancasila'], ['2027-06-06', 'Tahun Baru Islam 1449 H'],
    ['2027-08-15', 'Maulid Nabi'], ['2027-08-17', 'Kemerdekaan RI'],
    ['2027-12-24', 'Cuti bersama Natal'], ['2027-12-25', 'Natal'], ['2027-12-26', 'Isra Mikraj'],
];
const HARI = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

function teksLibur(now = Date.now()) {
    const today = new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
    const next = LIBUR.filter(([d]) => d >= today).slice(0, 6);
    if (!next.length) return '📅 Daftar libur belum diperbarui untuk tahun ini.';
    return '📅 *LIBUR TERDEKAT*\n\n' + next.map(([d, n]) => {
        const selisih = Math.round((Date.parse(d) - Date.parse(today)) / 86400_000);
        return `• ${HARI[new Date(d).getUTCDay()]} ${d.split('-').reverse().join('-')} — ${n} (${selisih ? `${selisih} hari lagi` : 'hari ini'})`;
    }).join('\n') + '\n\nSumber: SKB 3 Menteri';
}

const cmdLibur = (sock, msg) => sock.sendMessage(msg.key.remoteJid, { text: teksLibur() }, { quoted: msg });

module.exports = { cmdLapor, cmdGempa, cmdLibur, teksLibur };
