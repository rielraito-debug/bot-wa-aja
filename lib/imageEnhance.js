const sharp = require('sharp');
const { downloadMedia } = require('./helpers');
const logger = require('./logger');

sharp.cache(false);
sharp.concurrency(1);

async function enhanceLocal(inputBuffer) {
    if (!inputBuffer || inputBuffer.length === 0) throw new Error('Buffer kosong.');
    try {
        return await sharp(inputBuffer)
            .rotate()
            .normalize()
            .sharpen({ sigma: 1.2 })
            .modulate({ brightness: 1.05, saturation: 1.1 })
            .jpeg({ quality: 92, mozjpeg: true })
            .toBuffer();
    } catch (e) {
        throw new Error(`Gagal enhance lokal: ${e.message}`);
    }
}

async function enhanceReplicate(inputBuffer, token) {
    if (!token) throw new Error('REPLICATE_API_TOKEN kosong.');
    const base64 = inputBuffer.toString('base64');
    const dataUri = `data:image/jpeg;base64,${base64}`;

    const createRes = await fetch('https://api.replicate.com/v1/predictions', {
        method: 'POST',
        headers: { 'Authorization': `Token ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
            version: 'f121d640bd286e1fdc67f9799164c1d5be36ff74576ee11c803ae5b665dd46aa',
            input: { image: dataUri, scale: 2, face_enhance: true },
        }),
    });

    if (!createRes.ok) {
        const errTxt = await createRes.text();
        throw new Error(`Replicate create gagal: ${createRes.status} ${errTxt}`);
    }

    const prediction = await createRes.json();
    let result = prediction;
    const start = Date.now();
    
    while (result.status !== 'succeeded' && result.status !== 'failed') {
        if (Date.now() - start > 60_000) throw new Error('Replicate timeout.');
        await new Promise((r) => setTimeout(r, 2000));
        const pollRes = await fetch(`https://api.replicate.com/v1/predictions/${result.id}`, { headers: { 'Authorization': `Token ${token}` } });
        result = await pollRes.json();
    }

    if (result.status === 'failed') throw new Error(`Replicate gagal: ${result.error || 'unknown'}`);

    const outputUrl = Array.isArray(result.output) ? result.output[0] : result.output;
    const imgRes = await fetch(outputUrl);
    if (!imgRes.ok) throw new Error('Download hasil enhance gagal.');
    return Buffer.from(await imgRes.arrayBuffer());
}

async function cmdEnhance(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const ctxInfo = msg.message?.extendedTextMessage?.contextInfo;
    const quoted = ctxInfo?.quotedMessage;
    const imageMessage = quoted?.imageMessage || msg.message?.imageMessage;

    if (!imageMessage) return sock.sendMessage(from, { text: '❌ Reply gambar dengan *.hd* atau kirim gambar dengan caption *.hd*' });

    try {
        await sock.sendMessage(from, { text: '✨ Sedang menjernihkan foto...' });
        const buffer = quoted
            ? await downloadMedia(sock, { message: quoted, key: { remoteJid: from, id: ctxInfo.stanzaId, participant: ctxInfo.participant } })
            : await downloadMedia(sock, msg);

        let result;
        const token = process.env.REPLICATE_API_TOKEN;
        
        if (token) {
            try { result = await enhanceReplicate(buffer, token); }
            catch (e) {
                logger.warn({ err: e.message }, 'Replicate gagal, fallback ke local');
                result = await enhanceLocal(buffer);
            }
        } else {
            result = await enhanceLocal(buffer);
        }

        await sock.sendMessage(from, { image: result, caption: '✅ Foto telah dijernihkan.' });
    } catch (e) {
        logger.error({ err: e.message }, 'Enhance error');
        await sock.sendMessage(from, { text: `❌ Gagal menjernihkan foto: ${e.message}` });
    }
}

module.exports = { enhanceLocal, enhanceReplicate, cmdEnhance };