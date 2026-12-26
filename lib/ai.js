const OpenAI = require('openai');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const logger = require('./logger');
const { mediaOf, quotedText } = require('./pesan');
// Karakter AI per chat (.karakter)
const persona = (chat) => require('./guard').getFlag(chat, 'karakter') || undefined;
const autoMaintenance = require('./autoMaintenance');

const contexts = new Map();
const MAX_CONTEXT = 5;
const CONTEXT_TTL_MS = 30 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [jid, entry] of contexts.entries()) {
        if (now - entry.updatedAt > CONTEXT_TTL_MS) contexts.delete(jid);
    }
}, 5 * 60 * 1000).unref();

function getContext(jid) {
    const entry = contexts.get(jid);
    if (!entry) return [];
    if (Date.now() - entry.updatedAt > CONTEXT_TTL_MS) {
        contexts.delete(jid);
        return [];
    }
    return entry.messages || [];
}

function pushContext(jid, role, content) {
    const messages = getContext(jid);
    messages.push({ role, content });
    while (messages.length > MAX_CONTEXT * 2) messages.shift();
    contexts.set(jid, { messages, updatedAt: Date.now() });
}

function clearContext(jid) { contexts.delete(jid); }

autoMaintenance.registerCleanup('ai-contexts', () => {
    contexts.clear();
});

// opts.media = [{ mime, data: Buffer }], opts.system = instruksi karakter
async function askAI(prompt, config, userJid = null, opts = {}) {
    if (!config?.apiKey) throw new Error('API key AI belum dikonfigurasi. Buka dashboard → tab AI.');
    if (!prompt || prompt.trim().length === 0) throw new Error('Prompt kosong.');

    const provider = (config.provider || 'gemini').toLowerCase();

    if (provider === 'openai') {
        const openai = new OpenAI({ apiKey: config.apiKey });
        const messages = [];
        if (opts.system) messages.push({ role: 'system', content: opts.system });
        if (userJid) messages.push(...getContext(userJid));
        const media = opts.media || [];
        if (media.some((m) => !m.mime.startsWith('image/'))) throw new Error('Jenis file ini hanya didukung dengan provider Gemini.');
        messages.push({ role: 'user', content: media.length ? [{ type: 'text', text: prompt }, ...media.map((m) => ({ type: 'image_url', image_url: { url: `data:${m.mime};base64,${m.data.toString('base64')}` } }))] : prompt });

        const res = await openai.chat.completions.create({
            model: config.model || 'gpt-4o-mini',
            messages,
            temperature: 0.7,
            max_tokens: 800,
        });

        const answer = res.choices?.[0]?.message?.content?.trim();
        if (!answer) throw new Error('OpenAI tidak mengembalikan jawaban.');

        if (userJid) {
            pushContext(userJid, 'user', prompt);
            pushContext(userJid, 'assistant', answer);
        }
        return answer;
    }

    if (provider === 'gemini') {
        const genAI = new GoogleGenerativeAI(config.apiKey);
        const model = genAI.getGenerativeModel({ model: config.model || 'gemini-3.8-flash', ...(opts.system ? { systemInstruction: opts.system } : {}) });

        const history = userJid ? getContext(userJid) : [];
        const chat = model.startChat({
            history: history.map((m) => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: m.content }],
            })),
        });

        const media = (opts.media || []).map((m) => ({ inlineData: { mimeType: m.mime, data: m.data.toString('base64') } }));
        const result = await chat.sendMessage(media.length ? [{ text: prompt }, ...media] : prompt);
        const answer = result.response.text().trim();
        if (!answer) throw new Error('Gemini tidak mengembalikan jawaban.');

        if (userJid) {
            pushContext(userJid, 'user', prompt);
            pushContext(userJid, 'assistant', answer);
        }
        return answer;
    }

    throw new Error(`Provider AI tidak dikenal: ${provider}`);
}


async function cmdAI(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const media = mediaOf(sock, msg, 'image');
    const quoted = quotedText(msg);
    let prompt = args.join(' ').trim();
    if (media && !prompt) prompt = 'Jelaskan atau jawab soal pada gambar ini dalam Bahasa Indonesia.';
    else if (quoted) prompt = prompt ? `${prompt}\n\nTeks yang dirujuk:\n${quoted}` : quoted;

    if (!prompt) return sock.sendMessage(from, { text: `❌ Format: .ai [pertanyaan]\nContoh: .ai apa itu fotosintesis?` });

    await sock.sendMessage(from, { text: '🤔 Sedang berpikir...' });

    try {
        const opts = { system: persona(from) };
        if (media) opts.media = [{ mime: media.mime || 'image/jpeg', data: await media.download() }];
        const answer = await askAI(prompt, botConfig.ai, sender, opts);
        const trimmed = answer.length > 4000 ? answer.slice(0, 4000) + '...' : answer;
        await sock.sendMessage(from, { text: `🤖 *AI:*\n\n${trimmed}` });
    } catch (e) {
        logger.error({ err: e.message }, 'AI error');
        await sock.sendMessage(from, { text: `❌ AI Error: ${e.message}` });
    }
}

async function cmdResetAI(sock, msg) {
    const sender = msg.key.participant || msg.key.remoteJid;
    clearContext(sender);
    await sock.sendMessage(msg.key.remoteJid, { text: '✅ Konteks AI kamu telah direset.' });
}

module.exports = { persona, askAI, cmdAI, cmdResetAI, clearContext };