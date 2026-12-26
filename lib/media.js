// Fitur media & dokumen: olah gambar, stiker, PDF, audio, QR, dan link
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const sharp = require('sharp');
const jsQR = require('jsqr');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { safeFetch, get } = require('./net');
const { mediaOf, bodyOf, quotedText, reply } = require('./pesan');
const logger = require('./logger');

const exec = promisify(execFile);
const send = (sock, msg, content) => sock.sendMessage(msg.key.remoteJid, content, { quoted: msg });
const pdfDoc = (sock, msg, bytes, fileName) => send(sock, msg, { document: Buffer.from(bytes), mimetype: 'application/pdf', fileName });

// Semua perintah media: pesan kesalahan seragam
const safe = (fn) => async (sock, msg, args, ctx, botConfig) => {
    try { await fn(sock, msg, args, ctx, botConfig); } catch (e) {
        logger.warn({ err: e.message }, 'media');
        await reply(sock, msg, `❌ Gagal: ${e.message.slice(0, 150)}`);
    }
};

async function need(sock, msg, kinds, usage) {
    const media = mediaOf(sock, msg, ...kinds);
    if (!media) await reply(sock, msg, `❌ ${usage}`);
    return media;
}

// ---------- Gambar ----------
const kompres = safe(async (sock, msg, args) => {
    const media = await need(sock, msg, ['image'], 'Kirim/reply gambar dengan *.kompres [kualitas 10-90]*');
    if (!media) return;
    const quality = Math.min(90, Math.max(10, Number(args[0]) || 50));
    const input = await media.download();
    const out = await sharp(input).rotate().jpeg({ quality, mozjpeg: true }).toBuffer();
    await send(sock, msg, { document: out, mimetype: 'image/jpeg', fileName: 'kompres.jpg', caption: `${Math.round(input.length / 1024)} KB → ${Math.round(out.length / 1024)} KB` });
});

const resize = safe(async (sock, msg, args) => {
    const m = /^(\d{1,4})(?:x(\d{1,4}))?$/i.exec(args[0] || '');
    const w = Number(m?.[1]), h = m?.[2] ? Number(m[2]) : undefined;
    if (!m || w < 16 || w > 4096 || (h !== undefined && (h < 16 || h > 4096))) return reply(sock, msg, '❌ Format: *.resize 800* atau *.resize 800x600* (16-4096)');
    const media = await need(sock, msg, ['image'], 'Kirim/reply gambar dengan *.resize 800x600*');
    if (!media) return;
    await send(sock, msg, { image: await sharp(await media.download()).rotate().resize(w, h, { fit: h ? 'fill' : 'inside' }).jpeg().toBuffer() });
});

const crop = safe(async (sock, msg, args) => {
    const m = /^(\d{1,2}):(\d{1,2})$/.exec(args[0] || '1:1');
    if (!m || !Number(m[1]) || !Number(m[2])) return reply(sock, msg, '❌ Format: *.crop 1:1* (atau 4:3, 16:9, 9:16)');
    const media = await need(sock, msg, ['image'], 'Kirim/reply gambar dengan *.crop 1:1*');
    if (!media) return;
    const { data, info } = await sharp(await media.download()).rotate().toBuffer({ resolveWithObject: true });
    const ratio = m[1] / m[2];
    const width = Math.round(Math.min(info.width, info.height * ratio));
    const height = Math.round(Math.min(info.height, info.width / ratio));
    await send(sock, msg, { image: await sharp(data).extract({ left: Math.floor((info.width - width) / 2), top: Math.floor((info.height - height) / 2), width, height }).jpeg().toBuffer() });
});

// ---------- Stiker ----------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function memeSticker(buffer, top, bottom) {
    const line = (t, y) => {
        if (!t) return '';
        const size = Math.min(72, Math.floor(820 / Math.max(t.length, 1)));
        return `<text x="256" y="${y}" font-size="${size}" text-anchor="middle">${esc(t.toUpperCase())}</text>`;
    };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><g font-family="Impact, Arial, sans-serif" font-weight="bold" fill="#fff" stroke="#000" stroke-width="7" stroke-linejoin="round" paint-order="stroke">${line(top, 80)}${line(bottom, 485)}</g></svg>`;
    const base = await sharp(buffer).rotate().resize(512, 512, { fit: 'cover' }).toBuffer();
    return sharp(base).composite([{ input: Buffer.from(svg) }]).webp({ quality: 85 }).toBuffer();
}

const smeme = safe(async (sock, msg) => {
    const [top = '', bottom = ''] = bodyOf(msg).split('|').map((s) => s.trim().slice(0, 40));
    const media = await need(sock, msg, ['image', 'sticker'], 'Kirim/reply gambar dengan *.smeme teks atas|teks bawah*');
    if (!media) return;
    if (!top && !bottom) return reply(sock, msg, '❌ Tulis teksnya: *.smeme atas|bawah*');
    await send(sock, msg, { sticker: await memeSticker(await media.download(), top, bottom) });
});

// Tanam nama pack & pembuat ke EXIF file WebP (dibaca WhatsApp sebagai info stiker)
async function addStickerInfo(webp, pack, author) {
    const json = Buffer.from(JSON.stringify({ 'sticker-pack-id': 'bot-wa', 'sticker-pack-name': pack, 'sticker-pack-publisher': author, emojis: ['✨'] }));
    const head = Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x41, 0x57, 7, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    head.writeUInt32LE(json.length, 14);
    const exif = Buffer.concat([head, json]);
    const meta = await sharp(webp).metadata();
    const chunks = [];
    for (let i = 12; i + 8 <= webp.length;) {
        const size = webp.readUInt32LE(i + 4);
        const end = i + 8 + size + (size % 2);
        const name = webp.toString('ascii', i, i + 4);
        if (name !== 'EXIF') chunks.push({ name, data: Buffer.from(webp.subarray(i, end)) });
        i = end;
    }
    let vp8x = chunks.find((c) => c.name === 'VP8X')?.data;
    if (!vp8x) {
        vp8x = Buffer.alloc(18);
        vp8x.write('VP8X');
        vp8x.writeUInt32LE(10, 4);
        if (meta.hasAlpha) vp8x[8] = 0x10;
        vp8x.writeUIntLE(meta.width - 1, 12, 3);
        vp8x.writeUIntLE((meta.pageHeight || meta.height) - 1, 15, 3);
        chunks.unshift({ name: 'VP8X', data: vp8x });
    }
    vp8x[8] |= 0x08; // penanda: ada EXIF
    const ex = Buffer.alloc(8);
    ex.write('EXIF');
    ex.writeUInt32LE(exif.length, 4);
    const body = Buffer.concat([Buffer.from('WEBP'), ...chunks.map((c) => c.data), ex, exif, Buffer.alloc(exif.length % 2)]);
    const riff = Buffer.alloc(8);
    riff.write('RIFF');
    riff.writeUInt32LE(body.length, 4);
    return Buffer.concat([riff, body]);
}

const wm = safe(async (sock, msg) => {
    const [pack = '', author = ''] = bodyOf(msg).split('|').map((s) => s.trim().slice(0, 60));
    const media = await need(sock, msg, ['sticker'], 'Reply stiker dengan *.wm nama pack|pembuat*');
    if (!media) return;
    if (!pack) return reply(sock, msg, '❌ Format: *.wm nama pack|pembuat*');
    await send(sock, msg, { sticker: await addStickerInfo(await media.download(), pack, author) });
});

// ---------- PDF ----------
// Font bawaan PDF hanya mendukung huruf Latin; karakter lain (emoji, dll.) diganti "?"
async function textToPdf(text) {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const clean = text.replace(/\t/g, ' ').replace(/[^\n\x20-\x7e\xa0-\xff]/g, '?');
    const lines = [];
    for (const para of clean.split('\n')) {
        let line = '';
        for (let word of para.split(' ')) {
            while (font.widthOfTextAtSize(word, 12) > 495) {
                let n = word.length;
                while (font.widthOfTextAtSize(word.slice(0, n), 12) > 495) n--;
                if (line) { lines.push(line); line = ''; }
                lines.push(word.slice(0, n));
                word = word.slice(n);
            }
            const next = line ? `${line} ${word}` : word;
            if (font.widthOfTextAtSize(next, 12) > 495) { lines.push(line); line = word; } else line = next;
        }
        lines.push(line);
    }
    let page;
    lines.forEach((l, i) => {
        if (i % 46 === 0) page = doc.addPage([595, 842]);
        page.drawText(l, { x: 50, y: 790 - (i % 46) * 16, size: 12, font });
    });
    return doc.save();
}

async function imageToPdf(buffer) {
    const jpg = await sharp(buffer).rotate().flatten({ background: '#fff' }).jpeg({ quality: 90 }).toBuffer();
    const doc = await PDFDocument.create();
    const img = await doc.embedJpg(jpg);
    doc.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    return doc.save();
}

const topdf = safe(async (sock, msg) => {
    const media = mediaOf(sock, msg, 'image');
    if (media) return pdfDoc(sock, msg, await imageToPdf(await media.download()), 'gambar.pdf');
    const text = bodyOf(msg);
    if (!text) return reply(sock, msg, '❌ Kirim/reply gambar dengan *.topdf*, atau *.topdf [teks]*. File Word belum didukung.');
    await pdfDoc(sock, msg, await textToPdf(text.slice(0, 20000)), 'dokumen.pdf');
});

const pending = new Map(); // chat:pengirim -> { files, at }
const slot = (msg) => `${msg.key.remoteJid}:${msg.key.participant || ''}`;
const isPdf = (media) => media?.mime === 'application/pdf';

async function addPages(out, bytes, indices) {
    const src = await PDFDocument.load(bytes);
    for (const p of await out.copyPages(src, indices || src.getPageIndices())) out.addPage(p);
}

const gabungpdf = safe(async (sock, msg, args) => {
    const key = slot(msg);
    for (const [k, v] of pending) if (Date.now() - v.at > 10 * 60_000) pending.delete(k);
    const sub = (args[0] || '').toLowerCase();
    if (sub === 'batal') { pending.delete(key); return reply(sock, msg, '🗑️ Daftar dikosongkan.'); }
    const entry = pending.get(key) || { files: [], at: Date.now() };
    const media = mediaOf(sock, msg, 'document');
    if (isPdf(media)) {
        const buf = await media.download();
        if (entry.files.length >= 10 || entry.files.reduce((a, b) => a + b.length, buf.length) > 25e6) return reply(sock, msg, '❌ Maksimal 10 file / 25 MB.');
        entry.files.push(buf);
        entry.at = Date.now();
        pending.set(key, entry);
        return reply(sock, msg, `📎 PDF ke-${entry.files.length} disimpan. Tambah lagi, atau ketik *.gabungpdf jadi*`);
    }
    if (sub !== 'jadi' || entry.files.length < 2) return reply(sock, msg, '❌ Reply tiap PDF dengan *.gabungpdf*, lalu *.gabungpdf jadi* (minimal 2 file).');
    const out = await PDFDocument.create();
    for (const f of entry.files) await addPages(out, f);
    pending.delete(key);
    await pdfDoc(sock, msg, await out.save(), 'gabungan.pdf');
});

// "2-4,7" → [1,2,3,6]
function pageList(spec, total) {
    const out = [];
    for (const part of String(spec).split(',')) {
        const m = /^(\d+)(?:-(\d+))?$/.exec(part);
        const a = Number(m?.[1]), b = Number(m?.[2] || m?.[1]);
        if (!m || a < 1 || b < a || b > total) return null;
        for (let i = a; i <= b; i++) out.push(i - 1);
    }
    return out;
}

const pisahpdf = safe(async (sock, msg, args) => {
    const media = mediaOf(sock, msg, 'document');
    if (!isPdf(media) || !args[0]) return reply(sock, msg, '❌ Reply PDF dengan *.pisahpdf 2-4* atau *.pisahpdf 1,3*');
    const bytes = await media.download();
    const total = (await PDFDocument.load(bytes)).getPageCount();
    const pages = pageList(args[0], total);
    if (!pages) return reply(sock, msg, `❌ Halaman tidak valid. PDF ini ${total} halaman.`);
    const out = await PDFDocument.create();
    await addPages(out, bytes, pages);
    await pdfDoc(sock, msg, await out.save(), 'halaman.pdf');
});

// ---------- Audio ----------
let busy = false;
async function toMp3(buffer, before = [], after = []) {
    if (busy) throw new Error('bot sedang memproses audio lain, coba sebentar lagi');
    busy = true;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-'));
    try {
        const input = path.join(dir, 'in'), output = path.join(dir, 'out.mp3');
        fs.writeFileSync(input, buffer);
        // Hanya baca file lokal: media kiriman tidak boleh menyuruh ffmpeg membuka alamat lain
        await exec('ffmpeg', ['-y', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe', ...before, '-i', input, ...after, '-vn', '-c:a', 'libmp3lame', '-q:a', '4', output], { timeout: 120_000 });
        return fs.readFileSync(output);
    } catch (e) {
        throw new Error(e.code === 'ENOENT' ? 'ffmpeg belum terpasang' : e.message.startsWith('Command failed') ? 'ffmpeg gagal memproses media' : e.message);
    } finally {
        busy = false;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
const audio = (sock, msg, buf) => send(sock, msg, { audio: buf, mimetype: 'audio/mpeg' });

const tomp3 = safe(async (sock, msg) => {
    const media = await need(sock, msg, ['video', 'audio'], 'Reply video/voice note dengan *.tomp3*');
    if (media) await audio(sock, msg, await toMp3(await media.download()));
});

// "90" atau "1:30" → detik
const seconds = (s) => (/^(\d+:)?\d+(\.\d+)?$/.test(s || '') ? s.split(':').reduce((a, b) => a * 60 + Number(b), 0) : null);

const potong = safe(async (sock, msg, args) => {
    const a = seconds(args[0]), b = seconds(args[1]);
    if (a === null || b === null || b <= a) return reply(sock, msg, '❌ Format: *.potong 0:10 0:30* (reply audio/video)');
    const media = await need(sock, msg, ['audio', 'video'], 'Reply audio/video dengan *.potong 0:10 0:30*');
    if (media) await audio(sock, msg, await toMp3(await media.download(), [], ['-ss', String(a), '-to', String(b)]));
});

const speed = (name, fallback) => safe(async (sock, msg, args) => {
    let x = Number(String(args[0] || fallback).replace(',', '.'));
    if (!(x >= 0.5 && x <= 2)) return reply(sock, msg, `❌ Format: *.${name} ${fallback}* (0.5 sampai 2)`);
    const media = await need(sock, msg, ['audio', 'video'], `Reply audio/video dengan *.${name}*`);
    if (media) await audio(sock, msg, await toMp3(await media.download(), [], ['-filter:a', `atempo=${x}`]));
});

// ---------- QR & link ----------
async function readQr(buffer) {
    const { data, info } = await sharp(buffer).rotate().resize(1200, 1200, { fit: 'inside', withoutEnlargement: true }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return jsQR(new Uint8ClampedArray(data), info.width, info.height)?.data || null;
}

const scanqr = safe(async (sock, msg) => {
    const media = await need(sock, msg, ['image', 'sticker'], 'Kirim/reply gambar QR dengan *.scanqr*');
    if (!media) return;
    const text = await readQr(await media.download());
    await reply(sock, msg, text ? `🔍 *Isi QR:*\n${text}` : '❌ QR tidak terbaca. Coba foto yang lebih jelas.');
});

const linkFrom = (msg, args) => (args[0] || quotedText(msg)).match(/https?:\/\/\S+/)?.[0];

const shortlink = safe(async (sock, msg, args) => {
    const url = linkFrom(msg, args);
    if (!url) return reply(sock, msg, '❌ Format: *.shortlink https://...*');
    const data = await get(`https://is.gd/create.php?format=json&url=${encodeURIComponent(url)}`);
    await reply(sock, msg, data.shorturl ? `🔗 ${data.shorturl}` : `❌ ${data.errormessage || 'gagal'}`);
});

const ceklink = safe(async (sock, msg, args) => {
    const url = linkFrom(msg, args);
    if (!url) return reply(sock, msg, '❌ Format: *.ceklink https://...*');
    const { res, url: final, chain } = await safeFetch(url);
    res.body?.cancel().catch(() => {});
    const u = new URL(final);
    const warn = [
        u.protocol !== 'https:' && 'tidak memakai HTTPS',
        u.hostname.includes('xn--') && 'nama domain memakai huruf tiruan (punycode)',
        /^[\d.]+$/.test(u.hostname) && 'memakai alamat IP, bukan nama domain',
        chain.length > 3 && 'dialihkan berkali-kali',
    ].filter(Boolean);
    await reply(sock, msg, `🔎 *CEK LINK*\nTujuan akhir: ${final}\nStatus: ${res.status}\nPengalihan: ${chain.length - 1}\n\n${warn.length ? `⚠️ ${warn.join('\n⚠️ ')}` : 'Tidak ada tanda mencurigakan dari pemeriksaan sederhana.'}\n_Ini bukan jaminan link aman._`);
});

module.exports = {
    cmdKompres: kompres, cmdResize: resize, cmdCrop: crop, cmdSmeme: smeme, cmdWm: wm,
    cmdTopdf: topdf, cmdGabungPdf: gabungpdf, cmdPisahPdf: pisahpdf,
    cmdTomp3: tomp3, cmdPotong: potong, cmdCepat: speed('cepat', 1.5), cmdLambat: speed('lambat', 0.75),
    cmdScanQr: scanqr, cmdShortlink: shortlink, cmdCekLink: ceklink,
    memeSticker, addStickerInfo, textToPdf, imageToPdf, pageList, readQr, toMp3, seconds,
};
