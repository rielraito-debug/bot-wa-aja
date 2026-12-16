const OpenAI = require('openai');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const logger = require('./logger');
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

async function askAI(prompt, config, userJid = null) {
    if (!config?.apiKey) throw new Error('API key AI belum dikonfigurasi. Buka dashboard → tab AI.');
    if (!prompt || prompt.trim().length === 0) throw new Error('Prompt kosong.');

    const provider = (config.provider || 'gemini').toLowerCase();

    if (provider === 'openai') {
        const openai = new OpenAI({ apiKey: config.apiKey });
        const messages = [];
        if (userJid) messages.push(...getContext(userJid));
        messages.push({ role: 'user', content: prompt });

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
        const model = genAI.getGenerativeModel({ model: config.model || 'gemini-3.8-flash' });

        const history = userJid ? getContext(userJid) : [];
        const chat = model.startChat({
            history: history.map((m) => ({
                role: m.role === 'assistant' ? 'model' : 'user',
                parts: [{ text: m.content }],
            })),
        });

        const result = await chat.sendMessage(prompt);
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


// Baca gambar dengan AI (dipakai .ocr). image = Buffer, mime mis. "image/jpeg".
async function askVision(image, mime, prompt, config) {
    if (!config?.apiKey) throw new Error('API key AI belum dikonfigurasi. Buka dashboard → tab AI.');
    const provider = (config.provider || 'gemini').toLowerCase();
    const b64 = image.toString('base64');

    if (provider === 'openai') {
        const openai = new OpenAI({ apiKey: config.apiKey });
        const res = await openai.chat.completions.create({
            model: config.model || 'gpt-4o-mini',
            messages: [{ role: 'user', content: [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] }],
            max_tokens: 1000,
        });
        const answer = res.choices?.[0]?.message?.content?.trim();
        if (!answer) throw new Error('OpenAI tidak mengembalikan jawaban.');
        return answer;
    }
    if (provider === 'gemini') {
        const model = new GoogleGenerativeAI(config.apiKey).getGenerativeModel({ model: config.model || 'gemini-3.8-flash' });
        const result = await model.generateContent([{ inlineData: { data: b64, mimeType: mime } }, prompt]);
        const answer = result.response.text().trim();
        if (!answer) throw new Error('Gemini tidak mengembalikan jawaban.');
        return answer;
    }
    throw new Error(`Provider AI tidak dikenal: ${provider}`);
}

async function cmdAI(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const sender = msg.key.participant || msg.key.remoteJid;
    const prompt = args.join(' ').trim();

    if (!prompt) return sock.sendMessage(from, { text: `❌ Format: .ai [pertanyaan]\nContoh: .ai apa itu fotosintesis?` });

    await sock.sendMessage(from, { text: '🤔 Sedang berpikir...' });

    try {
        const answer = await askAI(prompt, botConfig.ai, sender);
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

module.exports = { askAI, askVision, cmdAI, cmdResetAI, clearContext };