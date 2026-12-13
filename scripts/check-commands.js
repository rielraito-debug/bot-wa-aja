// Memastikan katalog perintah dashboard (lib/commandCatalog.js) sinkron dengan register(...) di index.js
// Jalankan: npm run check:commands
const fs = require('fs');
const path = require('path');
const { COMMANDS, CATEGORIES } = require('../lib/commandCatalog');

const src = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf-8');
const registered = new Set([...src.matchAll(/^register\('([a-z0-9_]+)'/gm)].map((m) => m[1]));
const catalog = new Set(COMMANDS.flatMap((c) => [c.name, ...(c.aliases || [])]));
const cats = new Set(CATEGORIES.map((c) => c.id));

const problems = [];
for (const n of registered) if (!catalog.has(n)) problems.push(`Perintah ".${n}" terdaftar di index.js tetapi belum ada di lib/commandCatalog.js`);
for (const n of catalog) if (!registered.has(n)) problems.push(`Perintah ".${n}" ada di katalog tetapi tidak terdaftar di index.js`);
for (const c of COMMANDS) if (!cats.has(c.category)) problems.push(`Perintah ".${c.name}" memakai kategori tidak dikenal: ${c.category}`);
const dup = COMMANDS.map((c) => c.name).filter((n, i, a) => a.indexOf(n) !== i);
for (const n of dup) problems.push(`Nama ganda di katalog: ${n}`);

if (problems.length) { console.error('❌ Katalog tidak sinkron:\n - ' + problems.join('\n - ')); process.exit(1); }
console.log(`✅ Katalog sinkron: ${registered.size} perintah terdaftar, ${COMMANDS.length} entri, ${CATEGORIES.length} kategori.`);
