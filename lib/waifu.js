// .waifu <nama> : info karakter anime dari AniList (gratis, tanpa API key)
const { askAI } = require('./ai');
const logger = require('./logger');

const QUERY = `query ($s: String) {
  Page(perPage: 1) {
    characters(search: $s, sort: SEARCH_MATCH) {
      name { full native }
      gender
      age
      description(asHtml: false)
      image { large }
      siteUrl
      media(sort: POPULARITY_DESC, perPage: 8) {
        nodes { title { romaji english } type format startDate { year } genres isAdult }
      }
    }
  }
}`;

async function searchCharacter(name) {
    const res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ query: QUERY, variables: { s: name } }),
        signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`AniList ${res.status}`);
    return (await res.json()).data?.Page?.characters?.[0] || null;
}

// Buang spoiler dan format markdown bawaan AniList
function cleanText(text) {
    return String(text || '')
        .replace(/~![\s\S]*?!~/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/__|\*\*/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

async function toIndonesian(text, botConfig) {
    if (!text || botConfig.features?.ai === false || !botConfig.ai?.apiKey) return text;
    try {
        return await askAI(`Terjemahkan deskripsi karakter anime berikut ke bahasa Indonesia, ringkas maksimal 120 kata. Balas hanya terjemahannya.\n\n"""${text.slice(0, 2500)}"""`, botConfig.ai);
    } catch (e) {
        logger.warn({ err: e.message }, 'Terjemahan waifu gagal');
        return text;
    }
}

function formatCharacter(c, media, description) {
    const title = (m) => m.title.english || m.title.romaji;
    const main = media.find((m) => m.type === 'ANIME') || media[0];
    const others = [...new Set(media.filter((m) => m !== main).map(title))].filter((t) => t !== title(main)).slice(0, 4);
    const gender = { Female: 'Perempuan', Male: 'Laki-laki' }[c.gender] || c.gender;

    let txt = `💖 *${c.name.full}*${c.name.native ? ` (${c.name.native})` : ''}\n\n`;
    if (gender) txt += `👤 Gender : ${gender}\n`;
    if (c.age) txt += `🎂 Umur : ${c.age}\n`;
    txt += `📺 Asal : *${title(main)}*${main.startDate?.year ? ` (${main.startDate.year})` : ''}\n`;
    if (main.genres?.length) txt += `🏷️ Genre : ${main.genres.slice(0, 4).join(', ')}\n`;
    if (others.length) txt += `🎬 Muncul juga di : ${others.join(', ')}\n`;
    const desc = description.length > 900 ? description.slice(0, 900) + '...' : description;
    if (desc) txt += `\n📝 ${desc}\n`;
    return txt + `\n🔗 ${c.siteUrl}`;
}

async function cmdWaifu(sock, msg, args, ctx, botConfig) {
    const from = msg.key.remoteJid;
    const name = args.join(' ').trim().slice(0, 60);
    if (!name) return sock.sendMessage(from, { text: '❌ Format: *.waifu nama karakter*\nContoh: .waifu rem' });

    try {
        const c = await searchCharacter(name);
        const media = (c?.media?.nodes || []).filter((m) => !m.isAdult);
        if (!media.length) return sock.sendMessage(from, { text: `🔍 Karakter *${name}* tidak ditemukan. Coba nama lengkapnya.` });

        const text = formatCharacter(c, media, await toIndonesian(cleanText(c.description), botConfig));
        if (c.image?.large) {
            try { return await sock.sendMessage(from, { image: { url: c.image.large }, caption: text }); } catch {}
        }
        await sock.sendMessage(from, { text });
    } catch (e) {
        logger.error({ err: e.message }, 'Waifu error');
        await sock.sendMessage(from, { text: '❌ Gagal mengambil data karakter. Coba lagi sebentar.' });
    }
}

module.exports = { cmdWaifu, searchCharacter, cleanText };
