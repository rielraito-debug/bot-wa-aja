const { db } = require('./lib/db');

const t = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
console.log('✅ Total Tabel:', t.length);
t.forEach(x => console.log(' -', x.name));