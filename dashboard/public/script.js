const $ = (id) => document.getElementById(id);
// Data dari WhatsApp/pengguna wajib di-escape sebelum masuk innerHTML.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function postJSON(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Gagal (${res.status})`);
    return res.json();
}

// --- 1. NAVIGASI HALAMAN (SPA ROUTING) ---
document.querySelectorAll(".nav-link").forEach(link => {
    link.addEventListener("click", (event) => {
        event.preventDefault();
        
        document.querySelectorAll(".nav-link").forEach(item => item.classList.remove("active"));
        link.classList.add("active");

        const page = link.dataset.page;
        
        document.querySelectorAll(".page-content").forEach(el => el.classList.remove("active"));
        
        const targetPage = $(`page-${page}`);
        if (targetPage) targetPage.classList.add("active");

        const titles = {
            dashboard: { title: "Overview", desc: "Pantau aktivitas dan performa bot Anda secara real-time." },
            config: { title: "Konfigurasi", desc: "Sesuaikan identitas dan pengaturan dasar bot." },
            features: { title: "Fitur & Modul", desc: "Aktifkan atau matikan modul yang berjalan di bot." },
            users: { title: "Pengguna & Akses", desc: "Kelola whitelist grup dan akses Co-Owner." },
            logs: { title: "Log Sistem", desc: "Riwayat eksekusi perintah oleh pengguna." },
            server: { title: "Status Server", desc: "Pantau penggunaan resource pada server bot." }
        };
        
        $("pageTitle").textContent = titles[page].title;
        $("pageDesc").textContent = titles[page].desc;

        // Sembunyikan tombol simpan di halaman tertentu
        if (page === 'config' || page === 'features') {
            $("saveBtn").style.display = "flex";
        } else {
            $("saveBtn").style.display = "none";
        }

        if (page === 'users') loadUsersAndGroups();
        if (page === 'logs') loadLogs();
        if (page === 'server') loadServer();

        if (window.innerWidth <= 768) $("sidebar").classList.remove("open");
    });
});

// --- 2. LOAD CONFIG ---
let botPrefix = ".";
async function loadConfig() {
    try {
        const res = await fetch('/api/config');
        const cfg = await res.json();
        botPrefix = cfg.bot?.prefix || ".";
        
        $("botName").value = cfg.bot?.name || "Bot WA";
        $("prefix").value = cfg.bot?.prefix || ".";
        $("botDescription").value = cfg.bot?.description || "";
        
        $("autoSticker").checked = cfg.features?.sticker || false;
        $("antiSpam").checked = cfg.features?.antispam || false;
        $("antiLink").checked = cfg.features?.antilink || false;
        $("welcome").checked = cfg.features?.welcome || false;
        $("aiChat").checked = cfg.features?.ai || false;
        $("game").checked = cfg.features?.economy || false;
        
        updatePreview();
    } catch (e) { console.error("Gagal load config:", e); }
}

// --- 3. SIMPAN CONFIG ---
$("saveBtn").addEventListener("click", async () => {
    const payload = {
        bot: { name: $("botName").value, prefix: $("prefix").value, description: $("botDescription").value },
        features: {
            sticker: $("autoSticker").checked,
            antispam: $("antiSpam").checked,
            antilink: $("antiLink").checked,
            welcome: $("welcome").checked,
            ai: $("aiChat").checked,
            economy: $("game").checked
        }
    };

    try {
        await postJSON('/api/config', payload);
        showToast("Konfigurasi berhasil disimpan!");
        updatePreview();
    } catch (e) { showToast(e.message, true); }
});

// --- 4. LOAD USERS & GROUPS ---
async function loadUsersAndGroups() {
    // 1. Load Co-owner
    try {
        const roles = await (await fetch('/api/roles')).json();
        const cl = $("coownerList");
        
        if (!roles.coowners || roles.coowners.length === 0) {
            cl.innerHTML = '<div style="color:var(--text-muted)">Belum ada Co-Owner.</div>';
        } else {
            cl.innerHTML = roles.coowners.map(c => `
                <div>
                    <span>📱 ${esc(c.number)}</span>
                    <button class="btn-delete" data-number="${esc(c.number)}" title="Hapus Akses">
                        <i class="fa-solid fa-trash-can"></i>
                    </button>
                </div>
            `).join('');
        }
    } catch (e) { console.error(e); }

    // 2. Load Whitelist Grup
    try {
        const groups = await (await fetch('/api/groups')).json();
        const gl = $("groupList");
        
        if (!groups.groups || groups.groups.length === 0) {
            gl.innerHTML = '<div style="color:var(--text-muted)">Belum ada grup di-whitelist.</div>';
        } else {
            gl.innerHTML = groups.groups.map(g => `
                <div>
                    <span>📛 ${esc(g.name || g.group_jid)}</span>
                </div>
            `).join('');
        }
    } catch (e) { console.error(e); }
}

// 3. Fungsi Hapus Co-Owner
$("coownerList").addEventListener("click", (event) => {
    const button = event.target.closest(".btn-delete");
    if (button) removeCoowner(button.dataset.number);
});

async function removeCoowner(number) {
    if (!confirm(`Yakin ingin menghapus akses Co-Owner untuk nomor ${number}?`)) return;
    
    try {
        await postJSON('/api/roles/demote', { number });
        showToast("Akses Co-Owner dihapus!");
        loadUsersAndGroups(); // Refresh tampilan
    } catch (e) { showToast(e.message, true); }
}

$("promoteBtn").addEventListener("click", async () => {
    const number = $("newCoownerNumber").value.replace(/\D/g, '');
    if (!number) return;
    try {
        await postJSON('/api/roles/promote', { number });
        $("newCoownerNumber").value = ''; loadUsersAndGroups(); showToast("Co-owner ditambahkan");
    } catch (e) { showToast(e.message, true); }
});

$("addGroupBtn").addEventListener("click", async () => {
    const jid = $("newGroupJid").value.trim();
    if (!jid.endsWith('@g.us')) return showToast('Format JID harus @g.us', true);
    try {
        await postJSON('/api/groups/add', { jid, name: 'Grup Baru' });
        $("newGroupJid").value = ''; loadUsersAndGroups(); showToast("Grup di-whitelist");
    } catch (e) { showToast(e.message, true); }
});

// --- 5. LOAD LOGS ---
async function loadLogs() {
    try {
        const logs = await (await fetch('/api/logs')).json();
        const tb = $("logsTable");
        if (logs.length === 0) tb.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted)">Belum ada aktivitas.</td></tr>';
        else tb.innerHTML = logs.map(l => `
            <tr>
                <td><span class="badge-cmd">${esc(botPrefix + l.command)}</span></td>
                <td>${esc(l.count)}x</td>
                <td style="color:var(--text-muted);">${esc(l.time)}</td>
            </tr>
        `).join('');
    } catch (e) {}
}

// --- 6. LOAD SERVER ---
async function loadServer() {
    try {
        const mem = await (await fetch('/api/health/memory')).json();
        $("ramBot").textContent = `${mem.rss} MB`;
        $("ramHeap").textContent = `${mem.heap} MB`;
        $("ramTotal").textContent = `${mem.system.total} MB`;
        $("ramFree").textContent = `${mem.system.free} MB`;
    } catch (e) {}
}

// --- 7. FUNGSI BANTUAN ---
let toastTimer;
function showToast(msg, isErr = false) {
    const t = $("toast");
    t.className = "toast show" + (isErr ? " error" : "");
    t.innerHTML = `<i class="fa-solid ${isErr ? 'fa-circle-xmark' : 'fa-check-circle'}"></i> ${esc(msg)}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 3000);
}

function updatePreview() {
    const name = $("botName").value || "Bot WA";
    const desc = $("botDescription").value;
    $("previewName").textContent = name; // label BOT sudah ada di index.html
    $("previewDescription").textContent = desc;
    $("infoName").textContent = name;
}

async function pollData() {
    try {
        const status = await (await fetch('/api/status')).json();
        if (status.connected) {
            $("statusDot").className = "dot online";
            $("statusText").textContent = "Online";
            $("infoStatus").textContent = "Online";
            $("infoStatus").className = "text-green";
            const h = Math.floor(status.uptime / 3600);
            const m = Math.floor((status.uptime % 3600) / 60);
            const s = status.uptime % 60;
            const timeStr = [h, m, s].map(v => String(v).padStart(2, "0")).join(":");
            $("uptime").textContent = timeStr;
            $("uptimeStat").textContent = timeStr;
        } else {
            $("statusDot").className = "dot";
            $("statusText").textContent = "Offline";
            $("infoStatus").textContent = "Offline";
            $("infoStatus").className = "text-gray";
            $("uptime").textContent = "00:00:00";
            $("uptimeStat").textContent = "00:00:00";
        }

        const stats = await (await fetch('/api/stats')).json();
        $("totalMessages").textContent = (stats.totalMessages || 0).toLocaleString('id-ID');
        $("totalGroups").textContent = (stats.totalGroups || 0).toLocaleString('id-ID');
    } catch (e) {}
}

$("menuBtn").addEventListener("click", () => $("sidebar").classList.toggle("open"));
$("botName").addEventListener("input", updatePreview);
$("botDescription").addEventListener("input", updatePreview);

// Inisialisasi
$("saveBtn").style.display = "none"; // tampil hanya di Konfigurasi & Fitur
loadConfig();
pollData();
setInterval(pollData, 5000);