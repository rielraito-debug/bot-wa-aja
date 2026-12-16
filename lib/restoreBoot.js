// Menerapkan restore database yang sudah divalidasi (.restore). Dipanggil lib/db.js SEBELUM database dibuka,
// jadi file bot.db tidak sedang dipakai. Hanya bergantung pada fs/path.
const fs = require('fs');
const path = require('path');

function applyPendingRestore(dataDir) {
    const pending = path.join(dataDir, 'restore.pending');
    if (!fs.existsSync(pending)) return null;
    const dbFile = path.join(dataDir, 'bot.db');
    const backups = path.join(dataDir, 'backups');
    try {
        fs.mkdirSync(backups, { recursive: true });
        let kept = null;
        if (fs.existsSync(dbFile)) {
            kept = path.join(backups, `pre-restore-${Date.now()}.db`);
            fs.renameSync(dbFile, kept); // data lama disimpan, tidak dihapus
        }
        for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(dbFile + ext); } catch {} }
        fs.renameSync(pending, dbFile);
        console.log(`♻️ Restore database diterapkan.${kept ? ` Data lama disimpan di ${kept}` : ''}`);
        return { kept };
    } catch (e) {
        console.error('❌ Restore gagal diterapkan:', e.message);
        try { fs.unlinkSync(pending); } catch {} // jangan mengulang terus tiap restart
        return { error: e.message };
    }
}

module.exports = { applyPendingRestore };
