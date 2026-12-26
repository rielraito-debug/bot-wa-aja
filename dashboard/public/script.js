/* WA Bot Panel — logika dashboard (vanilla JS, tanpa build step) */
(() => {
'use strict';

// ---------------------------------------------------------------- utilitas
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('id-ID');
const fmt = (n) => nf.format(Math.round(Number(n) || 0));
const pad = (n) => String(n).padStart(2, '0');
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

const fmtUptime = (sec) => {
    sec = Math.max(0, Math.floor(sec || 0));
    return [Math.floor(sec / 86400), Math.floor(sec % 86400 / 3600), Math.floor(sec % 3600 / 60), sec % 60].map(pad).join(':');
};
const fmtTime = (ts) => {
    if (!ts) return '-';
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? '-' : d.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }).replace(/\./g, ':');
};
const ago = (ts) => {
    if (!ts) return '-';
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 60) return `${s} detik lalu`;
    if (s < 3600) return `${Math.floor(s / 60)} menit lalu`;
    if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`;
    return `${Math.floor(s / 86400)} hari lalu`;
};

async function api(path, { method = 'GET', json, form } = {}) {
    const init = { method, cache: 'no-store' };
    if (json !== undefined) { init.headers = { 'Content-Type': 'application/json' }; init.body = JSON.stringify(json); }
    if (form) init.body = form;
    const res = await fetch(path, init);
    let data = null;
    try { data = await res.json(); } catch { /* bukan JSON */ }
    if (!res.ok) throw new Error(data?.error || `Permintaan gagal (${res.status})`);
    return data;
}

let toastTimer;
function toast(msg, type = 'ok') {
    const t = $('#toast');
    t.className = `toast show ${type === 'error' ? 'error' : ''}`;
    t.innerHTML = `<i class="fa-solid ${type === 'error' ? 'fa-circle-xmark' : 'fa-circle-check'}"></i><span>${esc(msg)}</span>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

// ---------------------------------------------------------------- state
const S = {
    cfg: null, snapshot: '', apiKeyDraft: '',
    status: null, stats: null, health: null, about: null, cmds: null,
    page: null, ramHist: [], msgHist: [], grpHist: [], baseMessages: null,
    upBase: { sec: 0, at: Date.now(), online: false },
    cmdFilter: { q: '', access: 'all', cat: 'all' },
    logTab: 'system', logLevel: 'all', logTimer: null, conn: true,
};

const FEATURES = [
    ['ai', 'AI Chat', 'fa-solid fa-robot'], ['sticker', 'Stiker & HD', 'fa-solid fa-note-sticky'],
    ['antispam', 'Anti Spam', 'fa-solid fa-ban'], ['antilink', 'Anti Link', 'fa-solid fa-link-slash'],
    ['video', 'Cari Video', 'fa-solid fa-download'], ['moderation', 'Moderasi', 'fa-solid fa-shield-halved'],
    ['welcome', 'Welcome', 'fa-solid fa-door-open'], ['goodbye', 'Goodbye', 'fa-solid fa-hand-peace'],
    ['economy', 'Level & Rank', 'fa-solid fa-ranking-star'], ['afk', 'AFK', 'fa-solid fa-bed'], ['spotify', 'Spotify', 'fa-brands fa-spotify'],
];
const LOCK_LABEL = { ignore: 'Diamkan', notify: 'Beritahu', leave: 'Keluar' };

// ---------------------------------------------------------------- konfigurasi & binding
const getPath = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
function setPath(o, p, v) {
    const ks = p.split('.'); const last = ks.pop(); let t = o;
    for (const k of ks) { if (typeof t[k] !== 'object' || t[k] === null) t[k] = {}; t = t[k]; }
    t[last] = v;
}
const readBound = (path) => (path === 'features.welcomeGoodbye' ? !!(S.cfg.features.welcome && S.cfg.features.goodbye) : getPath(S.cfg, path));
function writeBound(path, v) {
    if (path === 'features.welcomeGoodbye') { S.cfg.features.welcome = v; S.cfg.features.goodbye = v; } else setPath(S.cfg, path, v);
}

function paint(el) {
    const path = el.dataset.bind;
    if (path === 'ai.apiKey') { el.value = S.apiKeyDraft; return; }
    const v = readBound(path);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'radio') el.checked = el.value === v;
    else el.value = v ?? '';
}
const paintAll = (except) => $$('[data-bind]').forEach((el) => { if (el !== except) paint(el); });

function payload() {
    const c = S.cfg;
    const out = {
        bot: { name: c.bot.name, description: c.bot.description, prefix: c.bot.prefix, mode: c.bot.mode, cooldown: Number(c.bot.cooldown), language: c.bot.language },
        owner: { number: String(c.owner.number || '').replace(/\D/g, '') },
        features: { ...c.features },
        moderation: { maxWarnings: Number(c.moderation.maxWarnings) },
        welcome: { text: c.welcome.text }, goodbye: { text: c.goodbye.text },
        ai: { provider: c.ai.provider, model: c.ai.model },
        security: { lockAction: c.security.lockAction },
    };
    return out;
}
const snapshotOf = () => JSON.stringify(payload());
const isDirty = () => !!S.cfg && (snapshotOf() !== S.snapshot || !!S.apiKeyDraft);
function refreshDirty() { $('#saveBtn').classList.toggle('dirty', isDirty()); }

async function loadConfig({ silent = false } = {}) {
    try {
        const cfg = await api('/api/config');
        if (S.cfg && silent && isDirty()) return; // jangan timpa perubahan yang belum disimpan
        S.cfg = cfg; S.snapshot = snapshotOf(); S.apiKeyDraft = '';
        paintAll(); afterConfigPaint();
    } catch (e) { if (!silent) toast(e.message, 'error'); }
}

function afterConfigPaint() {
    updatePreview(); refreshDirty();
    const set = S.cfg.ai.apiKeySet;
    const st = $('#aiKeyState');
    st.className = `key-state ${set ? 'ok' : 'no'}`;
    st.textContent = set ? '● tersimpan' : '○ belum diisi';
    $('#mAiKey').placeholder = set ? 'Kosongkan untuk tetap memakai key tersimpan' : 'Tempel API key';
    $('#clearKeyBtn').hidden = !set;
    $('#umLock').textContent = S.cfg.bot.name || 'Dashboard bot WhatsApp';
    setBanner('#bannerWelcomePrev', S.cfg.welcome.banner);
    setBanner('#bannerGoodbyePrev', S.cfg.goodbye.banner);
    $$('.pfx').forEach((n) => { n.textContent = S.cfg.bot.prefix || '.'; });
    if (S.cfg.bot.pp) { $('#sidebarAvatar').src = S.cfg.bot.pp; $('#pvAvatar').src = S.cfg.bot.pp; }
    if (S.page === 'dashboard') renderDashboardStatic();
}
function setBanner(sel, path) {
    const box = $(sel);
    box.innerHTML = path ? `<img src="${esc(path)}" alt="Banner">` : '<i class="fa-regular fa-image"></i>';
}

function updatePreview() {
    $('#pvName').textContent = S.cfg.bot.name || 'Bot WA';
    $('#pvDesc').textContent = `✨ ${S.cfg.bot.description || ''}`.trim();
    $('#pvTime').textContent = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(':', '.');
}

document.addEventListener('input', (e) => {
    const el = e.target.closest('[data-bind]');
    if (!el || !S.cfg) return;
    const path = el.dataset.bind;
    if (path === 'ai.apiKey') S.apiKeyDraft = el.value.trim();
    else if (el.type === 'checkbox') writeBound(path, el.checked);
    else if (el.type === 'radio') { if (el.checked) writeBound(path, el.value); }
    else if (el.type === 'number') writeBound(path, el.value === '' ? '' : Number(el.value));
    else writeBound(path, el.value);
    paintAll(el);
    updatePreview(); refreshDirty();
    $$('.pfx').forEach((n) => { n.textContent = S.cfg.bot.prefix || '.'; });
});

async function saveConfig() {
    if (!S.cfg) return;
    const btn = $('#saveBtn');
    const body = payload();
    if (S.apiKeyDraft) body.ai.apiKey = S.apiKeyDraft;
    btn.disabled = true; btn.classList.add('spin'); $('#saveLabel').textContent = 'Menyimpan...';
    try {
        const res = await api('/api/config', { method: 'POST', json: body });
        S.cfg = res.config; S.snapshot = snapshotOf(); S.apiKeyDraft = '';
        paintAll(); afterConfigPaint();
        toast('Perubahan berhasil disimpan. Bot memuat ulang config otomatis.');
    } catch (e) { toast(e.message, 'error'); }
    finally { btn.disabled = false; btn.classList.remove('spin'); $('#saveLabel').textContent = 'Simpan Perubahan'; refreshDirty(); }
}

function bindUpload(inputSel, type, previewSel, key) {
    $(inputSel).addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const fd = new FormData(); fd.append('image', file);
        try {
            const d = await api(`/api/upload/${type}`, { method: 'POST', form: fd });
            setPath(S.cfg, key, d.path);
            setBanner(previewSel, `${d.path}?t=${Date.now()}`);
            toast('Banner berhasil diperbarui.');
        } catch (err) { toast(err.message, 'error'); }
    });
}

// ---------------------------------------------------------------- status, statistik, polling
function drawSpark(svg, values, { area = false, base = true } = {}) {
    const w = 70, h = area ? 26 : 22;
    let vals = values.length > 1 ? values : [0, 0];
    if (area && vals.length > 4) vals = vals.map((_, i) => { const a = vals.slice(Math.max(0, i - 2), i + 3); return a.reduce((x, y) => x + y, 0) / a.length; }); // haluskan
    const min = Math.min(...vals), max = Math.max(...vals);
    const flat = max === min;
    const pts = vals.map((v, i) => [(i / (vals.length - 1)) * w, flat ? h - 3 : h - 3 - ((v - min) / (max - min)) * (h - 8)]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.innerHTML = `${base ? `<line class="base" x1="0" y1="${h - 2}" x2="${w}" y2="${h - 2}"/>` : ''}${area ? `<path class="fl" d="${line} L${w} ${h} L0 ${h} Z"/>` : ''}<path class="ln" d="${line}"/>`;
}

function renderStatus() {
    const s = S.status || { state: 'offline', uptime: 0, version: '1.0.0' };
    const label = { online: 'Online', connecting: 'Menghubungkan', offline: 'Offline' }[s.state] || 'Offline';
    $('#statusCard').dataset.state = s.state;
    $('#statusText').textContent = label;
    $('#brandVersion').textContent = `v${s.version}`;
    $('#stVersion').textContent = `v${s.version}`;
    $('#aNumber').value = s.botNumber ? `+${s.botNumber}` : '';
    const sub = { online: 'Berjalan Normal', connecting: 'Menghubungkan ke WhatsApp', offline: 'Bot tidak aktif' }[s.state];
    $('#stUptimeSub').textContent = sub;
    const dot = $('#stDot');
    dot.style.background = { online: 'var(--green)', connecting: 'var(--amber)', offline: 'var(--red)' }[s.state];
    dot.style.boxShadow = `0 0 8px ${{ online: 'var(--green)', connecting: 'var(--amber)', offline: 'var(--red)' }[s.state]}`;
    $('#stUptimeSub').parentElement.style.color = { online: 'var(--green)', connecting: 'var(--amber)', offline: 'var(--red)' }[s.state];
    S.upBase = { sec: s.uptime, at: Date.now(), online: s.state !== 'offline' };
    tickClock();
}
function tickClock() {
    const sec = S.upBase.online ? S.upBase.sec + (Date.now() - S.upBase.at) / 1000 : 0;
    const t = fmtUptime(sec);
    $('#sbUptime').textContent = t; $('#stUptime').textContent = t;
}

function renderStatCards() {
    const st = S.stats; if (!st) return;
    $('#stMessages').textContent = fmt(st.totalMessages);
    $('#stGroups').textContent = fmt(st.totalGroups);
    if (S.baseMessages === null) S.baseMessages = st.totalMessages;
    const delta = Math.max(0, st.totalMessages - S.baseMessages);
    $('#stMessagesSub').textContent = `+${fmt(delta)} sejak dibuka`;
    S.msgHist.push(st.totalMessages); S.grpHist.push(st.totalGroups);
    S.msgHist = S.msgHist.slice(-24); S.grpHist = S.grpHist.slice(-24);
    drawSpark($('#sparkMsg'), S.msgHist);
    drawSpark($('#sparkGrp'), S.grpHist);
}

async function tick() {
    if (document.hidden) return;
    const [st, stats, health] = await Promise.allSettled([api('/api/status'), api('/api/stats'), api('/api/health')]);
    const reachable = [st, stats, health].some((r) => r.status === 'fulfilled');
    if (!reachable && S.conn) { S.conn = false; toast('Koneksi ke dashboard terputus. Mencoba lagi...', 'error'); }
    if (reachable && !S.conn) { S.conn = true; toast('Terhubung kembali ke dashboard.'); }
    if (st.status === 'fulfilled') { S.status = st.value; renderStatus(); }
    if (stats.status === 'fulfilled') { S.stats = stats.value; renderStatCards(); }
    if (health.status === 'fulfilled') {
        S.health = health.value;
        S.ramHist = (health.value.history || []).slice(-36);
        drawSpark($('#sparkUp'), S.ramHist.filter((v) => v !== null), { area: true, base: false });
    }
    if (S.page === 'dashboard') renderDashboardLive();
    if (S.page === 'server') renderServerLive();
}

// ---------------------------------------------------------------- komponen: meter & daftar peringkat
function meterHTML(key, { label, icon, max, zones = null, ticks = [], plain = false }) {
    const grad = zones ? `background:linear-gradient(90deg,var(--green) 0 ${zones[0]}%,var(--amber) ${zones[0]}% ${zones[1]}%,var(--orange) ${zones[1]}% 100%)` : '';
    const tickHTML = ticks.map((t) => `<span class="tick" style="left:${clamp(t.at / max * 100, 0, 100)}%"><span>${esc(t.label)}</span></span>`).join('');
    return `<div class="meter-blk" data-m="${key}">
        <div class="meter-top"><span class="lb"><i class="${icon}"></i>${esc(label)}</span><span class="val"></span></div>
        <div class="meter ${plain ? 'plain' : ''}"><div class="m-track"></div><div class="m-fill" style="${grad}"></div>${tickHTML}</div>
    </div>`;
}
// valHTML = isi label nilai (sudah aman / di-escape oleh pemanggil)
function setMeter(root, key, value, max, valHTML, level) {
    const blk = $(`[data-m="${key}"]`, root); if (!blk) return;
    $('.val', blk).innerHTML = valHTML;
    const meter = $('.meter', blk);
    $('.m-fill', blk).style.clipPath = `inset(0 ${100 - clamp(value / max * 100, 0, 100)}% 0 0)`;
    if (meter.classList.contains('plain')) { meter.classList.toggle('mid', level === 'mid'); meter.classList.toggle('hi', level === 'hi'); }
}
const pctLevel = (p) => (p >= 85 ? 'hi' : p >= 65 ? 'mid' : '');

function rankRows(rows, prefix = '') {
    if (!rows.length) return '<div class="empty"><i class="fa-solid fa-ranking-star"></i>Belum ada perintah yang dipakai.</div>';
    const top = Math.max(...rows.map((r) => r.count), 1);
    return rows.map((r, i) => `<div class="rank"><span class="no">${i + 1}</span><span class="nm">${esc(prefix)}${esc(r.command)}</span><span class="bar"><i style="width:${(r.count / top * 100).toFixed(1)}%"></i></span><span class="ct">${fmt(r.count)}</span></div>`).join('');
}
const kvRow = (k, v, cls = '') => `<div class="kv-row"><span>${esc(k)}</span><strong class="${cls}">${v}</strong></div>`;

// ---------------------------------------------------------------- halaman: dashboard
let dashBuilt = false;
async function loadDashboard() {
    dashBuilt = false;
    renderDashboardStatic();
    try {
        const d = await api('/api/stats/detail');
        $('#dashTopCmds').innerHTML = rankRows(d.topCommands.slice(0, 8), S.cfg?.bot.prefix || '.');
    } catch { $('#dashTopCmds').innerHTML = '<div class="empty">Gagal memuat data.</div>'; }
    renderDashboardLive();
}
function renderDashboardStatic() {
    if (!S.cfg) return;
    const c = S.cfg;
    $('#dashFeatures').innerHTML = FEATURES.map(([k, label, icon]) => {
        const on = !!c.features[k];
        return `<div class="fchip ${on ? 'on' : 'off'}"><i class="${icon}"></i>${esc(label)}<em>${on ? 'AKTIF' : 'MATI'}</em></div>`;
    }).join('');
    renderDashboardInfo();
}
function renderDashboardInfo() {
    if (!S.cfg) return;
    const c = S.cfg, s = S.status || {};
    const stateCls = { online: 'ok', connecting: 'warn', offline: 'bad' }[s.state] || 'bad';
    const stateTxt = { online: 'Online', connecting: 'Menghubungkan', offline: 'Offline' }[s.state] || 'Offline';
    $('#dashInfo').innerHTML = [
        kvRow('Nama Bot', esc(c.bot.name)),
        kvRow('Status Koneksi', stateTxt, stateCls),
        kvRow('Nomor Bot', s.botNumber ? `+${esc(s.botNumber)}` : '-'),
        kvRow('Mode Bot', c.bot.mode === 'self' ? 'Self (Owner &amp; Co-Owner)' : 'Public'),
        kvRow('Prefix', `<code class="cmd">${esc(c.bot.prefix)}</code>`),
        kvRow('Penyedia AI', c.ai.provider === 'openai' ? 'OpenAI' : 'Gemini'),
        kvRow('Grup Tak Dikenal', LOCK_LABEL[c.security.lockAction] || c.security.lockAction),
        kvRow('Platform', `Node.js ${esc(S.health?.node || '')} / Baileys`),
    ].join('');
}
function renderRamBlocks(root, h, full) {
    if (!root.dataset.built) {
        const t = h.thresholds, max = t.critical;
        root.innerHTML = meterHTML('botRss', { label: 'Bot RAM (RSS)', icon: 'fa-solid fa-robot', max, zones: [t.soft / max * 100, t.medium / max * 100],
            ticks: [{ at: t.soft, label: t.soft }, { at: t.medium, label: t.medium }] })
            + meterHTML('botHeap', { label: 'V8 Heap Terpakai', icon: 'fa-solid fa-layer-group', max: 1, plain: true })
            + (full ? meterHTML('dashRss', { label: 'RAM Dashboard', icon: 'fa-solid fa-display', max: 1, plain: true })
                + meterHTML('sysRam', { label: 'RAM Sistem', icon: 'fa-solid fa-memory', max: 1, plain: true }) : '');
        if (full) root.insertAdjacentHTML('beforeend', `<div class="ram-legend" id="ramLegend"></div>`);
        root.dataset.built = '1';
    }
    const t = h.thresholds, b = h.bot;
    const lg = $('#ramLegend', root);
    if (lg) lg.innerHTML = `<h5>Zona RAM bot</h5>
        <div class="lg-row"><i class="z n"></i><span>Normal</span><em>di bawah ${t.soft} MB</em></div>
        <div class="lg-row"><i class="z s"></i><span>Soft</span><em>${t.soft}–${t.medium} MB · bersihkan cache</em></div>
        <div class="lg-row"><i class="z m"></i><span>Medium</span><em>${t.medium}–${t.critical} MB · cleanup agresif</em></div>
        <div class="lg-row"><i class="z c"></i><span>Critical</span><em>di atas ${t.critical} MB · restart otomatis</em></div>
        <div class="lg-row ext"><span>Memori eksternal (Buffer)</span><em>${b.alive ? fmt(b.external) + ' MB' : '–'}</em></div>`;
    setMeter(root, 'botRss', b.rss, t.critical, b.alive ? `<b>${fmt(b.rss)}</b> / ${t.critical} MB` : '<b>–</b> / ' + t.critical + ' MB');
    const heapMax = Math.max(b.heapTotal, 1);
    setMeter(root, 'botHeap', b.heapUsed, heapMax, b.alive ? `<b>${fmt(b.heapUsed)}</b> / ${fmt(b.heapTotal)} MB` : '<b>–</b>');
    if (full) {
        const dp = h.dashboard.rss / h.system.total * 100;
        setMeter(root, 'dashRss', h.dashboard.rss, h.system.total, `<b>${fmt(h.dashboard.rss)}</b> MB · ${dp.toFixed(1)}% dari sistem`, pctLevel(dp));
        const sp = h.system.used / h.system.total * 100;
        setMeter(root, 'sysRam', h.system.used, h.system.total, `<b>${fmt(h.system.used)}</b> / ${fmt(h.system.total)} MB`, pctLevel(sp));
    }
}
function renderDashboardLive() {
    renderDashboardInfo();
    if (S.health) renderRamBlocks($('#dashRam'), S.health, false);
}

// ---------------------------------------------------------------- halaman: menu perintah
async function loadCommands() {
    try { S.cmds = await api('/api/commands'); } catch (e) { toast(e.message, 'error'); return; }
    renderCmdCats(); renderCmds();
}
function renderCmdCats() {
    const cats = S.cmds.categories;
    const count = (id) => S.cmds.commands.filter((c) => id === 'all' || c.category === id).length;
    $('#cmdCats').innerHTML = [{ id: 'all', label: 'Semua Kategori', icon: 'fa-layer-group' }, ...cats]
        .map((c) => `<button data-cat="${c.id}" class="${S.cmdFilter.cat === c.id ? 'on' : ''}"><i class="fa-solid ${c.icon}"></i>${esc(c.label)} <b>${count(c.id)}</b></button>`).join('');
}
function renderCmds() {
    if (!S.cmds) return;
    const f = S.cmdFilter, q = f.q.trim().toLowerCase(), p = S.cfg?.bot.prefix || S.cmds.prefix;
    const rows = S.cmds.commands.filter((c) =>
        (f.access === 'all' || c.access === f.access) && (f.cat === 'all' || c.category === f.cat)
        && (!q || [c.name, ...c.aliases, c.desc, c.usage].join(' ').toLowerCase().includes(q)));
    $('#cmdCount').textContent = `${rows.length} perintah`;
    const accLabel = { public: 'Semua', supervisor: 'Supervisor', coowner: 'Co-Owner', owner: 'Owner' };
    $('#cmdTable tbody').innerHTML = rows.length ? rows.map((c) => `<tr>
        <td><code class="cmd">${esc(p)}${esc(c.name)}</code>${c.aliases.map((a) => `<span class="alias">${esc(p)}${esc(a)}</span>`).join('')}</td>
        <td class="desc">${esc(c.desc)}<small>${esc(p)}${esc(c.usage)}</small></td>
        <td><span class="acc ${c.access}">${accLabel[c.access]}</span>${c.groupOnly ? '<span class="tag">Grup</span>' : ''}${c.needsGroupAdmin ? '<span class="tag">Admin grup</span>' : ''}</td>
        <td class="r">${fmt(c.uses)}×</td></tr>`).join('')
        : '<tr><td colspan="4"><div class="empty"><i class="fa-solid fa-magnifying-glass"></i>Tidak ada perintah yang cocok.</div></td></tr>';
}

// ---------------------------------------------------------------- halaman: pengguna grup
async function loadUsers() {
    try {
        const [roles, groups, cmds] = await Promise.all([api('/api/roles'), api('/api/groups'), api('/api/commands')]);
        S.cmds = cmds;
        const ownerNo = roles.primary.number;
        $('#ownerRow').innerHTML = `<span class="pic gold"><i class="fa-solid fa-crown"></i></span><div class="meta"><strong>${ownerNo ? `+${esc(ownerNo)}` : 'Belum diatur'}</strong><small>Owner utama</small></div><span class="acc owner">Owner</span>`;
        const people = [...roles.coowners.map((c) => ({ ...c, role: 'coowner' })), ...roles.supervisors.map((c) => ({ ...c, role: 'supervisor' }))];
        $('#coCount').textContent = people.length;
        $('#coownerList').innerHTML = people.map((c) => `<div class="person"><span class="pic"><i class="fa-solid fa-user-shield"></i></span><div class="meta"><strong>+${esc(c.number)}</strong><small>${c.role === 'coowner' ? 'Co-Owner' : 'Supervisor'} · sejak ${esc(fmtTime(c.grantedAt))}</small></div><button class="x" data-del-co="${esc(c.number)}" data-role="${c.role}" title="Cabut akses" aria-label="Cabut akses"><i class="fa-solid fa-trash-can"></i></button></div>`).join('');
        $('#grpCount').textContent = groups.total;
        $('#groupList').innerHTML = groups.groups.map((g) => `<div class="person"><span class="pic"><i class="fa-solid fa-people-group"></i></span><div class="meta"><strong>${esc(g.name || '(tanpa nama)')}</strong><small>${esc(g.jid)}</small></div><button class="x" data-del-grp="${esc(g.jid)}" title="Hapus dari whitelist" aria-label="Hapus dari whitelist"><i class="fa-solid fa-trash-can"></i></button></div>`).join('');
        $('#uLock').value = groups.lockAction;
        const cm = cmds.commands;
        const n = { public: cm.filter((c) => c.access === 'public').length, sup: cm.filter((c) => c.access === 'public' || c.access === 'supervisor').length, co: cm.filter((c) => c.access !== 'owner').length, all: cm.length };
        $('#roleCards').innerHTML = [
            ['fa-crown', 'Owner Utama', 'Akses penuh: semua perintah, restart bot, whitelist grup, dan kelola Co-Owner.', n.all],
            ['fa-user-shield', 'Co-Owner', 'Semua hak Supervisor + sebagian perintah owner (kelola Supervisor, whitelist grup, maintenance). Tidak bisa restart, backup, reset ekonomi, atau ubah owner.', n.co],
            ['fa-shield-halved', 'Supervisor', 'Moderasi, manajemen grup, dan fitur umum.', n.sup],
            ['fa-user', 'Publik', 'Fitur umum: AI, stiker, level, profil, dan statistik grup.', n.public],
        ].map(([ic, t, d, c]) => `<div class="role-card"><h5><i class="fa-solid ${ic}"></i>${t}</h5><p>${d}</p><div class="num">${c} <small>perintah</small></div></div>`).join('');
    } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- halaman: log aktivitas
const LOG_TABS = { system: loadSystemLog, commands: loadCmdLog, moderation: loadModLog };
function loadLogs() { setLogTab(S.logTab); }
function setLogTab(tab) {
    S.logTab = tab;
    $$('#logTabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    $$('.tab-pane').forEach((p) => p.classList.toggle('on', p.id === `tab-${tab}`));
    LOG_TABS[tab]();
    scheduleLogRefresh();
}
function scheduleLogRefresh() {
    clearInterval(S.logTimer);
    S.logTimer = setInterval(() => {
        if (S.page === 'logs' && S.logTab === 'system' && $('#logAuto').checked && !document.hidden) loadSystemLog();
    }, 5000);
}
async function loadSystemLog() {
    try {
        const qs = new URLSearchParams({ level: S.logLevel, q: $('#logSearch').value.trim(), limit: '200' });
        const { logs } = await api(`/api/logs/system?${qs}`);
        $('#logList').innerHTML = logs.length ? logs.map((l) => `<div class="log-row"><time>${esc(fmtTime(l.time))}</time><span class="lv ${esc(l.level)}">${esc(l.level)}</span><div class="log-msg">${esc(l.msg || '(tanpa pesan)')}${l.extra ? `<small>${esc(l.extra)}</small>` : ''}</div></div>`).join('')
            : '<div class="empty"><i class="fa-solid fa-terminal"></i>Belum ada log untuk filter ini.</div>';
    } catch (e) { $('#logList').innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
}
async function loadCmdLog() {
    try {
        const rows = await api('/api/logs/commands');
        const p = S.cfg?.bot.prefix || '.';
        $('#cmdLogTable tbody').innerHTML = rows.length ? rows.map((r) => `<tr><td><code class="cmd">${esc(p)}${esc(r.command)}</code></td><td class="r">${fmt(r.count)}×</td><td class="muted">${esc(fmtTime(r.lastUsed))} · ${esc(ago(r.lastUsed))}</td></tr>`).join('')
            : '<tr><td colspan="3"><div class="empty">Belum ada perintah yang dipakai.</div></td></tr>';
    } catch (e) { toast(e.message, 'error'); }
}
async function loadModLog() {
    try {
        const d = await api('/api/logs/moderation');
        $('#warnTable tbody').innerHTML = d.warnings.length ? d.warnings.map((r) => `<tr><td>+${esc(r.number)}</td><td class="muted">${esc(r.group)}</td><td class="r">${r.count}</td><td class="muted">${esc(ago(r.at))}</td></tr>`).join('')
            : '<tr><td colspan="4"><div class="empty">Tidak ada peringatan aktif.</div></td></tr>';
        $('#kickTable tbody').innerHTML = d.kicks.length ? d.kicks.map((r) => `<tr><td>+${esc(r.number)}</td><td class="muted">${esc(r.group)}</td><td>${esc(r.reason)}</td><td class="muted">${esc(ago(r.at))}</td></tr>`).join('')
            : '<tr><td colspan="4"><div class="empty">Belum ada member yang di-kick.</div></td></tr>';
    } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- halaman: statistik
function hourChart(hours) {
    const W = 640, H = 230, L = 34, R = 6, T = 10, B = 26;
    const max = Math.max(5, ...hours.map((h) => Math.max(h.messages, h.commands)));
    const nice = Math.ceil(max / 4) * 4;
    const iw = W - L - R, ih = H - T - B, slot = iw / hours.length, bw = Math.max(2, (slot - 5) / 2);
    const y = (v) => T + ih - (v / nice) * ih;
    let g = '';
    for (let i = 0; i <= 4; i++) { const v = nice / 4 * i, yy = y(v); g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text x="${L - 8}" y="${yy + 3.5}" text-anchor="end">${fmt(v)}</text>`; }
    const bars = hours.map((h, i) => {
        const x = L + i * slot + 2.5, d = new Date(h.hour_ts * 3600000), label = `${pad(d.getHours())}:00`;
        return `<g><title>${label} — ${fmt(h.messages)} pesan, ${fmt(h.commands)} perintah</title>
            <rect class="bar-a" x="${x}" y="${y(h.messages)}" width="${bw}" height="${T + ih - y(h.messages)}" rx="2"/>
            <rect class="bar-b" x="${x + bw + 1}" y="${y(h.commands)}" width="${bw}" height="${T + ih - y(h.commands)}" rx="2"/>
            ${i % 4 === 0 ? `<text x="${x + bw}" y="${H - 8}" text-anchor="middle">${pad(d.getHours())}</text>` : ''}</g>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Aktivitas per jam"><defs><linearGradient id="gradA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a784ff"/><stop offset="1" stop-color="#6a3df0"/></linearGradient></defs>${g}${bars}</svg>`;
}
async function loadStats() {
    try {
        const [st, d] = await Promise.all([api('/api/stats'), api('/api/stats/detail')]);
        const cards = [['fa-users', 'Pengguna', st.totalUsers], ['fa-bolt', 'Perintah dijalankan', st.totalCommands], ['fa-triangle-exclamation', 'Peringatan aktif', st.activeWarnings],
            ['fa-door-open', 'Total kick', st.totalKicks], ['fa-bed', 'Sedang AFK', st.afkNow]];
        $('#miniStats').innerHTML = cards.map(([ic, l, v]) => `<div class="mini"><i class="fa-solid ${ic}"></i><strong>${fmt(v)}</strong><span>${l}</span></div>`).join('');
        $('#hourChart').innerHTML = hourChart(d.hourly);
        $('#statTopCmds').innerHTML = rankRows(d.topCommands, S.cfg?.bot.prefix || '.');
        $('#topMembers tbody').innerHTML = d.topMembers.length ? d.topMembers.map((r, i) => `<tr><td class="muted">${i + 1}</td><td>+${esc(r.number)}</td><td class="r">${fmt(r.messages)}</td><td class="r">${fmt(r.vn)}</td><td class="r">${fmt(r.stickers)}</td></tr>`).join('')
            : '<tr><td colspan="5"><div class="empty">Belum ada data member.</div></td></tr>';
    } catch (e) { toast(e.message, 'error'); }
}

// ---------------------------------------------------------------- halaman: server
async function loadServer() {
    $('#srvRam').dataset.built = '';
    try { S.about = await api('/api/about'); } catch { /* opsional */ }
    try { S.health = await api('/api/health'); } catch (e) { toast(e.message, 'error'); return; }
    renderServerStatic(); renderServerLive();
}
function renderServerStatic() {
    const a = S.about; if (!a) return;
    const yn = (v, ok = 'Terkonfigurasi', no = 'Belum diatur') => (v ? `<span class="ok">${ok}</span>` : `<span class="warn">${no}</span>`);
    $('#srvEnv').innerHTML = [
        kvRow('Proteksi password', a.passwordProtected ? 'Aktif' : 'Tidak aktif', a.passwordProtected ? 'ok' : 'warn'),
        kvRow('LOCK_ACTION', esc(a.env.LOCK_ACTION || 'tidak diatur')),
        kvRow('Jeda command bawaan', esc(a.env.RATE_LIMIT_MS)),
        kvRow('Ambang anti-spam', esc(a.env.ANTISPAM)),
        kvRow('Ambang RAM (soft/medium/critical)', esc(a.env.MEMORY)),
        kvRow('Spotify', yn(a.env.spotifyConfigured)),
        kvRow('HD (Replicate)', yn(a.env.replicateConfigured, 'Terkonfigurasi', 'Mode lokal')),
    ].join('');
}
function renderServerLive() {
    const h = S.health; if (!h) return;
    renderRamBlocks($('#srvRam'), h, true);
    const t = h.thresholds;
    const lv = $('#srvLevel');
    lv.className = `level-badge ${h.bot.alive ? (h.level === 'normal' ? '' : h.level) : 'off'}`;
    lv.textContent = h.bot.alive ? { normal: 'NORMAL', soft: 'SOFT', medium: 'MEDIUM', critical: 'CRITICAL' }[h.level] : 'BOT OFFLINE';
    // trafik RAM
    const N = 36, hist = S.ramHist.slice(-N), max = Math.max(t.critical, ...hist.filter(Boolean));
    const bars = Array.from({ length: N }, (_, i) => {
        const v = hist[i - (N - hist.length)];
        if (v === undefined || v === null) return '<i class="empty-bar"></i>';
        const cls = v >= t.critical ? 'critical' : v >= t.medium ? 'medium' : v >= t.soft ? 'soft' : '';
        return `<i class="${cls}" style="height:${Math.max(4, v / max * 100)}%" title="${fmt(v)} MB"></i>`;
    });
    $('#srvTraffic').innerHTML = bars.join('');
    $('#srvTrafficNow').textContent = h.bot.alive ? `${fmt(h.bot.rss)} MB` : 'offline';
    $('#srvMaint').innerHTML = `<div class="maint-grid"><div class="s"><small>Soft</small><b>${t.soft} MB</b></div><div class="m"><small>Medium</small><b>${t.medium} MB</b></div><div class="c"><small>Critical</small><b>${t.critical} MB</b></div></div>`
        + kvRow('Soft', 'Bersihkan cache &amp; jalankan GC')
        + kvRow('Medium', 'Cleanup agresif, hapus log lama, beri tahu owner')
        + kvRow('Critical', 'Bot restart otomatis (butuh supervisor)', h.level === 'critical' ? 'bad' : '')
        + kvRow('Heartbeat bot', h.bot.alive ? `${Math.round((h.bot.heartbeatAge || 0) / 1000)} detik lalu` : 'tidak ada', h.bot.alive ? 'ok' : 'bad');
    $('#srvProc').innerHTML = [
        kvRow('Node.js', esc(h.node)), kvRow('Sistem operasi', esc(h.platform)), kvRow('Arsitektur', esc(h.arch)),
        kvRow('CPU', `${h.cpus} core`), kvRow('Beban rata-rata (1/5/15 mnt)', h.load.join(' / ')),
        kvRow('Uptime server', fmtUptime(h.osUptime)), kvRow('PID bot', h.bot.pid ? h.bot.pid : '-'),
        kvRow('PID dashboard', h.dashboard.pid), kvRow('Port dashboard', h.port), kvRow('Uptime dashboard', fmtUptime(h.dashboard.uptime)),
    ].join('');
}

// ---------------------------------------------------------------- halaman: tentang
const CAPS = [
    ['fa-robot', 'AI Chat', 'Gemini & OpenAI dengan memori percakapan per pengguna.'],
    ['fa-shield-halved', 'Moderasi Otomatis', 'Anti-link, anti-spam, sistem peringatan, dan auto-kick.'],
    ['fa-door-open', 'Welcome & Goodbye', 'Pesan sambutan dengan banner dan variabel @user / @group.'],
    ['fa-note-sticky', 'Stiker & HD', 'Buat stiker dan pertajam gambar langsung dari chat.'],
    ['fa-chart-simple', 'Statistik Member', 'Profil ala Discord, top member, dan member terlama.'],
    ['fa-id-badge', 'Role Grup', 'Role kustom per grup beserta hak Co-Owner bot.'],
    ['fa-lock', 'Auto-Lock Grup', 'Bot hanya aktif di grup whitelist; yang lain didiamkan atau ditinggalkan.'],
];
async function loadAbout() {
    try { S.about = await api('/api/about'); } catch (e) { toast(e.message, 'error'); return; }
    const a = S.about;
    $('#abDesc').textContent = a.description || 'Dashboard untuk mengelola bot WhatsApp.';
    $('#abVersion').textContent = `v${a.version}`;
    $('#abNode').textContent = `Node.js ${a.node}`;
    $('#abLock').textContent = a.passwordProtected ? 'Dilindungi password' : 'Tanpa password';
    $('#abRepo').href = a.repo;
    $('#abDeps').innerHTML = Object.entries(a.deps).map(([k, v]) => kvRow(k, `v${esc(v)}`)).join('');
    $('#abCaps').innerHTML = CAPS.map(([ic, t, d]) => `<div class="cap"><i class="fa-solid ${ic}"></i><h5>${t}</h5><p>${d}</p></div>`).join('');
}

// ---------------------------------------------------------------- router
async function loadBroadcast() {
    try {
        const { jobs } = await api('/api/broadcasts');
        $('#bcList').innerHTML = jobs.length
            ? jobs.map((j) => `<div class="person"><span class="pic"><i class="fa-solid fa-bullhorn"></i></span><div class="meta"><strong>${esc(j.waktu)}${j.ulang ? ` (${esc(j.ulang)})` : ''}</strong><small>${j.gambar ? '[gambar] ' : ''}${esc(j.text.slice(0, 120))}</small></div><button class="x" data-del-bc="${esc(j.id)}" title="Hapus jadwal" aria-label="Hapus jadwal"><i class="fa-solid fa-trash-can"></i></button></div>`).join('')
            : '<p class="hint">Belum ada jadwal.</p>';
    } catch (e) { toast(e.message, 'error'); }
}

document.addEventListener('submit', async (ev) => {
    if (ev.target.id !== 'bcForm') return;
    ev.preventDefault();
    try {
        await api('/api/broadcasts/add', { method: 'POST', json: { text: $('#bcText').value, waktu: $('#bcTime').value, repeat: $('#bcRepeat').value } });
        $('#bcText').value = ''; toast('Broadcast dijadwalkan.'); loadBroadcast();
    } catch (e) { toast(e.message, 'error'); }
});
document.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-del-bc]');
    if (!b || !confirm('Hapus jadwal ini?')) return;
    try { await api('/api/broadcasts/remove', { method: 'POST', json: { id: Number(b.dataset.delBc) } }); toast('Jadwal dihapus.'); loadBroadcast(); }
    catch (e) { toast(e.message, 'error'); }
});

const PAGES = {
    broadcast: { title: 'Broadcast', desc: 'Jadwalkan pesan ke semua grup whitelist.', icon: 'fa-bullhorn', action: 'refresh', load: loadBroadcast },
    dashboard: { title: 'Dashboard', desc: 'Pantau aktivitas dan performa bot Anda secara real-time.', icon: 'fa-house', stats: true, action: 'refresh', load: loadDashboard },
    config: { title: 'Konfigurasi Bot', desc: 'Atur pengaturan utama bot sesuai kebutuhan Anda', icon: 'fa-gear', stats: true, action: 'save', load: () => loadConfig({ silent: true }) },
    features: { title: 'Fitur & Modul', desc: 'Aktifkan atau matikan modul bot dan atur pengaturannya.', icon: 'fa-table-cells-large', action: 'save', load: () => { loadConfig({ silent: true }); loadFeatureMeta(); } },
    commands: { title: 'Menu Perintah', desc: 'Semua perintah bot beserta hak akses dan jumlah pemakaiannya.', icon: 'fa-terminal', action: 'refresh', load: loadCommands },
    users: { title: 'Pengguna Grup', desc: 'Kelola Co-Owner dan grup yang diizinkan memakai bot.', icon: 'fa-users', action: 'refresh', load: loadUsers },
    logs: { title: 'Log Aktivitas', desc: 'Pantau log sistem, riwayat perintah, dan tindakan moderasi.', icon: 'fa-file-lines', action: 'refresh', load: loadLogs },
    stats: { title: 'Statistik', desc: 'Ringkasan aktivitas pengguna dan perintah bot.', icon: 'fa-chart-column', action: 'refresh', load: loadStats },
    server: { title: 'Pengaturan Server', desc: 'Pantau penggunaan RAM dan kesehatan proses bot.', icon: 'fa-server', action: 'refresh', load: loadServer },
    about: { title: 'Tentang', desc: 'Informasi panel, teknologi, dan kemampuan bot.', icon: 'fa-circle-info', action: 'none', load: loadAbout },
};

async function loadFeatureMeta() {
    if (!S.about) { try { S.about = await api('/api/about'); } catch { return; } }
    const ok = S.about.env.spotifyConfigured;
    $('#spotifyState').innerHTML = `<i class="dot sm ${ok ? 'on' : ''}"></i> ${ok ? 'Kredensial Spotify terdeteksi di .env' : 'Belum dikonfigurasi (SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REDIRECT_URI)'}`;
}

function show(name) {
    if (!PAGES[name]) name = 'dashboard';
    const m = PAGES[name];
    S.page = name;
    $$('.page').forEach((p) => p.classList.toggle('on', p.id === `page-${name}`));
    $$('.nav-link').forEach((a) => a.classList.toggle('active', a.dataset.page === name));
    $('#pageTitle').textContent = m.title;
    $('#pageDesc').textContent = m.desc;
    $('#phIcon').className = `fa-solid ${m.icon}`;
    $('#statsRow').hidden = !m.stats;
    $('#saveBtn').hidden = m.action !== 'save';
    $('#refreshBtn').hidden = m.action !== 'refresh';
    document.title = `${m.title} · WA Bot Panel`;
    $('#app').classList.remove('sb-open');
    $('#userMenu').hidden = true;
    clearInterval(S.logTimer);
    window.scrollTo({ top: 0 });
    if (m.load) m.load();
}
const route = () => show(location.hash.slice(1) || 'dashboard');

// ---------------------------------------------------------------- event wiring
function wire() {
    window.addEventListener('hashchange', route);
    $('#saveBtn').addEventListener('click', saveConfig);
    $('#refreshBtn').addEventListener('click', () => { PAGES[S.page].load?.(); tick(); });
    $('#reloadBtn').addEventListener('click', () => { $('#userMenu').hidden = true; PAGES[S.page].load?.(); loadConfig({ silent: true }); tick(); toast('Data dimuat ulang.'); });

    // sidebar & topbar
    $('#menuBtn').addEventListener('click', () => {
        const app = $('#app');
        if (window.innerWidth <= 900) app.classList.toggle('sb-open'); else app.classList.toggle('collapsed');
    });
    $('#sbBackdrop').addEventListener('click', () => $('#app').classList.remove('sb-open'));
    $('#userBtn').addEventListener('click', (e) => { e.stopPropagation(); const m = $('#userMenu'); m.hidden = !m.hidden; $('#userBtn').setAttribute('aria-expanded', String(!m.hidden)); });
    document.addEventListener('click', (e) => { if (!e.target.closest('.user-wrap')) $('#userMenu').hidden = true; });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { $('#userMenu').hidden = true; $('#app').classList.remove('sb-open'); }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && !$('#saveBtn').hidden) { e.preventDefault(); saveConfig(); }
    });
    const themeIcon = () => { $('#themeBtn i').className = `fa-solid ${document.documentElement.dataset.theme === 'light' ? 'fa-sun' : 'fa-moon'}`; };
    themeIcon();
    $('#themeBtn').addEventListener('click', () => {
        const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem('panel-theme', next); } catch { /* abaikan */ }
        themeIcon();
    });
    window.addEventListener('beforeunload', (e) => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

    // fitur: AI key & banner
    $('#clearKeyBtn').addEventListener('click', async () => {
        if (!confirm('Hapus API key AI yang tersimpan?')) return;
        try { const r = await api('/api/config', { method: 'POST', json: { ai: { clearApiKey: true } } }); S.cfg.ai.apiKeySet = r.config.ai.apiKeySet; afterConfigPaint(); toast('API key dihapus.'); }
        catch (e) { toast(e.message, 'error'); }
    });
    bindUpload('#bannerWelcomeInput', 'banner-welcome', '#bannerWelcomePrev', 'welcome.banner');
    bindUpload('#bannerGoodbyeInput', 'banner-goodbye', '#bannerGoodbyePrev', 'goodbye.banner');

    // perintah
    $('#cmdSearch').addEventListener('input', (e) => { S.cmdFilter.q = e.target.value; renderCmds(); });
    $('#cmdAccess').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        S.cmdFilter.access = b.dataset.v;
        $$('#cmdAccess button').forEach((x) => x.classList.toggle('on', x === b)); renderCmds();
    });
    $('#cmdCats').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        S.cmdFilter.cat = b.dataset.cat; renderCmdCats(); renderCmds();
    });

    // pengguna & grup
    $('#coownerForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const number = $('#coownerInput').value.replace(/\D/g, '');
        try { await api('/api/roles/promote', { method: 'POST', json: { number, role: $('#coownerRole').value } }); $('#coownerInput').value = ''; toast('Role ditambahkan.'); loadUsers(); }
        catch (err) { toast(err.message, 'error'); }
    });
    $('#groupForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            await api('/api/groups/add', { method: 'POST', json: { jid: $('#groupJidInput').value.trim(), name: $('#groupNameInput').value.trim() } });
            $('#groupJidInput').value = ''; $('#groupNameInput').value = ''; toast('Grup masuk whitelist.'); loadUsers();
        } catch (err) { toast(err.message, 'error'); }
    });
    $('#page-users').addEventListener('click', async (e) => {
        const co = e.target.closest('[data-del-co]'), gr = e.target.closest('[data-del-grp]');
        try {
            if (co && confirm(`Cabut role +${co.dataset.delCo}?`)) { await api('/api/roles/demote', { method: 'POST', json: { number: co.dataset.delCo, role: co.dataset.role } }); toast('Role dicabut.'); loadUsers(); }
            if (gr && confirm('Hapus grup ini dari whitelist? Bot berhenti merespons di grup tersebut.')) { await api('/api/groups/remove', { method: 'POST', json: { jid: gr.dataset.delGrp } }); toast('Grup dihapus dari whitelist.'); loadUsers(); }
        } catch (err) { toast(err.message, 'error'); }
    });
    $('#uLock').addEventListener('change', async (e) => {
        try { await api('/api/groups/lock-action', { method: 'POST', json: { action: e.target.value } }); S.cfg.security.lockAction = e.target.value; const saved = JSON.parse(S.snapshot); saved.security.lockAction = e.target.value; S.snapshot = JSON.stringify(saved); paintAll(); refreshDirty(); toast('Aksi grup tak dikenal disimpan.'); }
        catch (err) { toast(err.message, 'error'); }
    });

    // log
    $('#logTabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setLogTab(b.dataset.tab); });
    $('#logLevel').addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        S.logLevel = b.dataset.v; $$('#logLevel button').forEach((x) => x.classList.toggle('on', x === b)); loadSystemLog();
    });
    let logDebounce;
    $('#logSearch').addEventListener('input', () => { clearTimeout(logDebounce); logDebounce = setTimeout(loadSystemLog, 300); });
}

// ---------------------------------------------------------------- init
async function init() {
    wire();
    await loadConfig();
    route();
    tick();
    setInterval(tick, 5000);
    setInterval(tickClock, 1000);
    setInterval(() => { if (S.cfg) $('#pvTime').textContent = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }).replace(':', '.'); }, 30000);
    setInterval(() => { if (!document.hidden && ['config', 'features'].includes(S.page)) loadConfig({ silent: true }); }, 20000);
}
init();
})();
