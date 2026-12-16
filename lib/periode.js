// Kunci hari dan minggu (zona waktu bot, bawaan WITA = UTC+8; ubah lewat BOT_TZ_OFFSET_HOURS)
const TZ_H = Number.isFinite(Number(process.env.BOT_TZ_OFFSET_HOURS)) && process.env.BOT_TZ_OFFSET_HOURS !== undefined && process.env.BOT_TZ_OFFSET_HOURS !== '' ? Number(process.env.BOT_TZ_OFFSET_HOURS) : 8;
const shifted = (ts) => new Date(ts + TZ_H * 3600_000);
const iso = (d) => d.toISOString().slice(0, 10);

const dayKey = (ts = Date.now()) => iso(shifted(ts));
// Minggu dimulai hari Senin; kuncinya adalah tanggal Senin tersebut
function weekKey(ts = Date.now()) {
    const d = shifted(ts);
    const back = (d.getUTCDay() + 6) % 7;
    return iso(new Date(d.getTime() - back * 86400_000));
}
// Semua kunci hari dalam satu minggu (Senin..Minggu)
function daysOfWeek(week) {
    const start = Date.parse(`${week}T00:00:00Z`);
    return Array.from({ length: 7 }, (_, i) => iso(new Date(start + i * 86400_000)));
}

// Kunci minggu untuk sebuah kunci hari ("YYYY-MM-DD")
const weekOfDay = (day) => weekKey(Date.parse(`${day}T12:00:00Z`) - TZ_H * 3600_000);

module.exports = { dayKey, weekKey, weekOfDay, daysOfWeek };
