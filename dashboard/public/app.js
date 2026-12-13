const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);

// --- NAVIGATION ---
$$('.nav').forEach(nav => nav.addEventListener('click', e => {
    e.preventDefault();
    $$('.nav').forEach(n => n.classList.remove('active'));
    $$('.tab').forEach(t => t.classList.remove('active'));
    nav.classList.add('active');
    
    const tabId = nav.dataset.tab;
    $(`#tab-${tabId}`).classList.add('active');
    
    // Update Header Title
    const titles = {
        dashboard: 'Dashboard',
        config: 'Konfigurasi Bot',
        features: 'Fitur & Modul',
        roles: 'Pengguna (Roles)',
        groups: 'Pengaturan Grup'
    };
    $('header h1').textContent = titles[tabId] || 'Dashboard';
    $('header p').textContent = `Atur pengaturan ${titles[tabId].toLowerCase()} bot Anda`;

    // Load data based on tab
    if (tabId === 'roles') loadRoles();
    if (tabId === 'groups') loadGroups();
}));

// --- LOAD CONFIG ---
async function loadConfig() {
    const cfg = await (await fetch('/api/config')).json();
    $('#botName').value = cfg.bot?.name || '';
    $('#ownerNumber').value = cfg.owner?.number || '';
    $('#botPrefix').value = cfg.bot?.prefix || '.';
    $('#welcomeText').value = cfg.welcome?.text || '';
    
    if (cfg.bot?.pp) {
        $('#sidebarPP').src = cfg.bot.pp;
        $('#previewPP').src = cfg.bot.pp;
    }
    if (cfg.welcome?.banner) {
        $('#bannerWelcomePreview').src = cfg.welcome.banner;
        $('#bannerWelcomePreview').style.display = 'block';
    }
    
    $('#previewName').textContent = cfg.bot?.name || 'Bot WA';

    // Features
    const featList = $('#featuresList');
    const feats = [
        { id: 'ai', label: 'AI Chat' },
        { id: 'moderation', label: 'Moderasi' },
        { id: 'antilink', label: 'Anti Link' },
        { id: 'antispam', label: 'Anti Spam' },
        { id: 'welcome', label: 'Welcome & Goodbye' },
        { id: 'sticker', label: 'Auto Sticker' },
        { id: 'afk', label: 'Fitur AFK' },
        { id: 'economy', label: 'Game & Fun (Ekonomi)' }
    ];
    
    featList.innerHTML = feats.map(f => `
        <div class="toggle-row">
            <span>${f.label}</span>
            <input type="checkbox" id="feat-${f.id}" class="toggle" ${cfg.features?.[f.id] ? 'checked' : ''}>
        </div>
    `).join('');
}

// --- SAVE CONFIG ---
$('#saveBtn').addEventListener('click', async () => {
    const features = {};
    ['ai', 'moderation', 'antilink', 'antispam', 'welcome', 'sticker', 'afk', 'economy'].forEach(f => {
        features[f] = $(`#feat-${f}`).checked;
    });

    const payload = {
        owner: { number: $('#ownerNumber').value.trim() },
        bot: { name: $('#botName').value.trim(), prefix: $('#botPrefix').value.trim() },
        welcome: { text: $('#welcomeText').value },
        features: features
    };
    
    await fetch('/api/config', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    $('#saveBtn').innerHTML = '✅ Tersimpan!';
    setTimeout(() => $('#saveBtn').innerHTML = '<span class="icon">🔄</span> Simpan Perubahan', 2000);
    loadConfig();
});

// --- UPLOAD LOGIC ---
async function setupUpload(inputId, type, previewId, isSidebar = false) {
    $(inputId).addEventListener('change', async (e) => {
        if(!e.target.files[0]) return;
        const fd = new FormData(); fd.append('image', e.target.files[0]);
        const res = await fetch(`/api/upload/${type}`, { method: 'POST', body: fd });
        const d = await res.json();
        if (d.path) {
            if(previewId) { $(previewId).src = `${d.path}?t=${Date.now()}`; $(previewId).style.display = 'block'; }
            if(isSidebar) {
                $('#sidebarPP').src = `${d.path}?t=${Date.now()}`;
                $('#previewPP').src = `${d.path}?t=${Date.now()}`;
            }
        }
    });
}
setupUpload('#ppInput', 'pp', null, true);
setupUpload('#bannerWelcomeInput', 'banner-welcome', '#bannerWelcomePreview');

// --- ROLES LOGIC ---
async function loadRoles() {
    const data = await (await fetch('/api/roles')).json();
    const list = $('#coownerList');
    if (!data.coowners || data.coowners.length === 0) {
        list.innerHTML = '<p style="color:var(--text-muted); font-size:14px;">Belum ada Co-Owner.</p>';
        return;
    }
    list.innerHTML = data.coowners.map(c => `
        <div class="toggle-row" style="margin-bottom:8px;">
            <span>📱 ${c.number}</span>
        </div>
    `).join('');
}
$('#promoteBtn').addEventListener('click', async () => {
    const number = $('#newCoownerNumber').value.replace(/\D/g, '');
    if(!number) return;
    await fetch('/api/roles/promote', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ number }) });
    $('#newCoownerNumber').value = ''; 
    loadRoles();
});

// --- GROUPS LOGIC ---
async function loadGroups() {
    const data = await (await fetch('/api/groups')).json();
    $('#lockAction').value = data.lockAction;
    const list = $('#groupList');
    if (!data.groups || data.groups.length === 0) {
        list.innerHTML = '<p style="color:var(--text-muted); font-size:14px;">Belum ada grup di-whitelist.</p>';
        return;
    }
    list.innerHTML = data.groups.map(g => `
        <div class="toggle-row" style="margin-bottom:8px;">
            <span>📛 ${g.name || g.group_jid}</span>
        </div>
    `).join('');
}
$('#saveLockBtn').addEventListener('click', async () => {
    await fetch('/api/groups/lock-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: $('#lockAction').value }) });
    alert('✅ Mode Lock Disimpan');
});
$('#addGroupBtn').addEventListener('click', async () => {
    const jid = $('#newGroupJid').value.trim();
    if (!jid.endsWith('@g.us')) return alert('JID harus diakhiri @g.us');
    await fetch('/api/groups/add', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jid, name: 'Grup Baru' }) });
    $('#newGroupJid').value = ''; 
    loadGroups();
});

// --- POLLING STATUS & STATS ---
async function pollStatus() {
    try {
        const s = await (await fetch('/api/status')).json();
        const dot = $('#statusDot');
        const txt = $('#statusText');
        const up = $('#uptimeText');
        const statUp = $('#statUptime');
        
        if (s.connected) {
            dot.className = 'status-dot online';
            txt.textContent = 'Online';
            const uStr = `${Math.floor(s.uptime/3600)}:${String(Math.floor((s.uptime%3600)/60)).padStart(2,'0')}:${String(s.uptime%60).padStart(2,'0')}`;
            up.textContent = `Uptime: ${uStr}`;
            statUp.textContent = uStr;
        } else {
            dot.className = 'status-dot';
            txt.textContent = 'Offline';
            up.textContent = 'Uptime: 0s';
            statUp.textContent = '00:00:00';
        }

        // Stats
        const st = await (await fetch('/api/stats')).json();
        $('#statMessages').textContent = (st.totalMessages || 0).toLocaleString();
        $('#statGroups').textContent = st.totalGroups || 0;
    } catch (e) {}
}

loadConfig();
pollStatus();
setInterval(pollStatus, 5000);