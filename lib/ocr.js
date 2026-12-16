// OCR: baca teks dari gambar. Memakai tesseract (pkg install tesseract) bila ada; kalau tidak, layanan OCR.space.
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const logger = require('./logger');

const exec = promisify(execFile);
const MAX_BYTES = 8 * 1024 * 1024;

async function viaTesseract(buffer) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocr-'));
    try {
        const file = path.join(dir, 'in.img');
        fs.writeFileSync(file, buffer);
        let lang = 'ind+eng';
        try { await exec('tesseract', ['--list-langs'], { timeout: 10_000 }).then((r) => { if (!/ind/.test(r.stdout)) lang = 'eng'; }); } catch (e) { if (e.code === 'ENOENT') throw e; }
        const { stdout } = await exec('tesseract', [file, 'stdout', '-l', lang], { timeout: 60_000, maxBuffer: 5 * 1024 * 1024 });
        return stdout;
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
}

async function viaOcrSpace(buffer) {
    const form = new FormData();
    form.append('apikey', 'helloworld'); // kunci demo publik OCR.space (terbatas)
    form.append('language', 'eng');
    form.append('OCREngine', '2');
    form.append('file', new Blob([buffer]), 'image.jpg');
    const res = await fetch('https://api.ocr.space/parse/image', { method: 'POST', body: form, signal: AbortSignal.timeout(40_000) });
    const json = await res.json();
    if (json.IsErroredOnProcessing) throw new Error(String(json.ErrorMessage || 'OCR gagal'));
    return (json.ParsedResults || []).map((r) => r.ParsedText).join('\n');
}

async function cmdOcr(sock, msg) {
    const from = msg.key.remoteJid;
    const info = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = info?.quotedMessage;
    const hasImage = quoted?.imageMessage || msg.message?.imageMessage;
    if (!hasImage) return sock.sendMessage(from, { text: '❌ Kirim gambar dengan caption *.ocr* atau reply gambar dengan *.ocr*' });
    try {
        await sock.sendMessage(from, { text: '🔍 Membaca teks...' });
        const buffer = quoted
            ? await sock.downloadMediaMessage({ message: quoted, key: { remoteJid: from, id: info.stanzaId, participant: info.participant } })
            : await sock.downloadMediaMessage(msg);
        if (buffer.length > MAX_BYTES) throw new Error('Gambar terlalu besar (maks 8MB).');
        let text;
        try { text = await viaTesseract(buffer); }
        catch (e) { if (e.code !== 'ENOENT') logger.warn({ err: e.message }, 'tesseract gagal'); text = await viaOcrSpace(buffer); }
        text = String(text || '').trim();
        await sock.sendMessage(from, { text: text ? `📝 *Hasil OCR*\n\n${text.slice(0, 3500)}` : '🤷 Tidak ada teks yang terbaca di gambar itu.' }, { quoted: msg });
    } catch (e) {
        logger.error({ err: String(e.message).slice(0, 200) }, 'ocr gagal');
        await sock.sendMessage(from, { text: `❌ Gagal membaca gambar: ${String(e.message).slice(0, 100)}` });
    }
}

module.exports = { cmdOcr };
