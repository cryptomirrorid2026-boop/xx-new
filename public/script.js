'use strict';
/* ============================================================
   NEXUS MIRROR DASHBOARD — script.js v4
   Features: SSE Activity Log, Charts, Mute Toggle, Dark/Light Mode,
             Custom Delete Modal, Export/Import Config, Test Message
============================================================ */

document.addEventListener('DOMContentLoaded', () => {
const API = '/api';

// ─── Dashboard Authentication Manager ──────────────────────────
let dashboardToken = localStorage.getItem('nexus-dashboard-token') || '';
const modalAuth = document.getElementById('modal-auth');
const authPasswordInput = document.getElementById('auth-password-input');
const authErrorMsg = document.getElementById('auth-error-msg');
const btnAuthSubmit = document.getElementById('btn-auth-submit');
const btnToggleAuthPwd = document.getElementById('btn-toggle-auth-pwd');
const btnLockDashboard = document.getElementById('btn-lock-dashboard');

function showAuthModal() {
    if (modalAuth) {
        modalAuth.classList.add('show');
        if (authPasswordInput) {
            authPasswordInput.value = '';
            setTimeout(() => authPasswordInput.focus(), 150);
        }
        if (authErrorMsg) authErrorMsg.style.display = 'none';
    }
}

function hideAuthModal() {
    if (modalAuth) modalAuth.classList.remove('show');
}

// Override native fetch to automatically include Authorization token
const rawFetch = window.fetch;
window.fetch = async function(url, options = {}) {
    options = options || {};
    options.headers = options.headers || {};
    const token = localStorage.getItem('nexus-dashboard-token') || '';
    if (typeof url === 'string' && url.startsWith('/api')) {
        if (options.headers instanceof Headers) {
            if (token) options.headers.set('Authorization', `Bearer ${token}`);
        } else {
            if (token) options.headers['Authorization'] = `Bearer ${token}`;
        }
    }
    const res = await rawFetch(url, options);
    if (res.status === 401 && typeof url === 'string' && url.startsWith('/api') && !url.includes('/api/auth/')) {
        showAuthModal();
    }
    return res;
};

// Check Auth Status on Startup
async function checkAuthStatus() {
    try {
        const res = await rawFetch(`${API}/auth/status`, {
            headers: { 'Authorization': `Bearer ${dashboardToken}` }
        }).then(r => r.json());

        if (res.authRequired) {
            if (btnLockDashboard) btnLockDashboard.style.display = 'inline-flex';
            if (!res.authenticated) {
                showAuthModal();
            }
        } else {
            if (btnLockDashboard) btnLockDashboard.style.display = 'none';
        }
    } catch (_) {}
}

async function handleAuthLogin() {
    const password = authPasswordInput ? authPasswordInput.value.trim() : '';
    if (!password) {
        if (authErrorMsg) {
            authErrorMsg.textContent = 'Password tidak boleh kosong!';
            authErrorMsg.style.display = 'block';
        }
        return;
    }
    try {
        const res = await rawFetch(`${API}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ password })
        });
        const data = await res.json();
        if (res.ok && data.success) {
            dashboardToken = data.token || password;
            localStorage.setItem('nexus-dashboard-token', dashboardToken);
            hideAuthModal();
            showToast('Berhasil login ke Dashboard!', 'success');
            loadStats();
            renderCharts();
        } else {
            if (authErrorMsg) {
                authErrorMsg.textContent = data.error || 'Password salah!';
                authErrorMsg.style.display = 'block';
            }
        }
    } catch (err) {
        if (authErrorMsg) {
            authErrorMsg.textContent = 'Gagal menghubungi server!';
            authErrorMsg.style.display = 'block';
        }
    }
}

if (btnAuthSubmit) btnAuthSubmit.addEventListener('click', handleAuthLogin);
if (authPasswordInput) {
    authPasswordInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleAuthLogin();
    });
}
if (btnToggleAuthPwd) {
    btnToggleAuthPwd.addEventListener('click', () => {
        const isPwd = authPasswordInput.type === 'password';
        authPasswordInput.type = isPwd ? 'text' : 'password';
        btnToggleAuthPwd.className = isPwd ? 'bx bx-hide' : 'bx bx-show';
    });
}
if (btnLockDashboard) {
    btnLockDashboard.addEventListener('click', () => {
        localStorage.removeItem('nexus-dashboard-token');
        dashboardToken = '';
        showAuthModal();
        showToast('Dashboard dikunci.', 'warning');
    });
}

// Panggil cek status auth saat DOM siap
checkAuthStatus();


// ─── Theme ────────────────────────────────────────────────────
const htmlEl = document.documentElement;
const themeToggle = document.getElementById('theme-toggle');
const themeIcon = document.getElementById('theme-icon');
let currentTheme = localStorage.getItem('nexus-theme') || 'dark';

function applyTheme(t) {
    htmlEl.setAttribute('data-theme', t);
    themeIcon.className = t === 'dark' ? 'bx bx-sun' : 'bx bx-moon';
    localStorage.setItem('nexus-theme', t);
    currentTheme = t;
}
applyTheme(currentTheme);
themeToggle.addEventListener('click', () => applyTheme(currentTheme === 'dark' ? 'light' : 'dark'));

// ─── Sidebar & Nav ────────────────────────────────────────────
const sidebar = document.querySelector('.sidebar');
document.querySelector('.sidebarBtn').addEventListener('click', () => sidebar.classList.toggle('active'));

const navLinks = document.querySelectorAll('.nav-links a');
const sections = document.querySelectorAll('.section');
const pageTitle = document.getElementById('page-title');

navLinks.forEach(link => {
    link.addEventListener('click', e => {
        e.preventDefault();
        navLinks.forEach(l => l.classList.remove('active'));
        link.classList.add('active');
        const target = link.getAttribute('data-target');

        // Inject word filter section from <template> if not yet injected
        if (target === 'wordfilter' && !document.getElementById('section-wordfilter')) {
            const tpl = document.getElementById('tpl-wordfilter-section');
            if (tpl) {
                const clone = tpl.content.cloneNode(true);
                document.querySelector('.content-wrapper').appendChild(clone);
                initWordFilter();
            }
        }

        // Inject anti-spam section from <template> if not yet injected
        if (target === 'antispam' && !document.getElementById('section-antispam')) {
            const tpl = document.getElementById('tpl-antispam');
            if (tpl) {
                const clone = tpl.content.cloneNode(true);
                document.querySelector('.content-wrapper').appendChild(clone);
                initAntiSpam();
            }
        }

        // Refresh sections after potential DOM injection
        document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
        const targetSection = document.getElementById(`section-${target}`);
        if (targetSection) targetSection.classList.add('active');
        pageTitle.textContent = link.querySelector('.links_name').textContent;
        if (window.innerWidth <= 768) sidebar.classList.remove('active');
        if (target === 'dashboard') { loadStats(); renderCharts(); }
        if (target === 'channels') loadChannels();
        if (target === 'tg2dc') loadTg2dcChannels();
        if (target === 'bots-tokens') loadConfig();
        if (target === 'crop') loadCropConfigs();
        if (target === 'blur') loadBlurConfigs();
        if (target === 'wordfilter') loadWordFilter();
        if (target === 'antispam') loadAntiSpam();
        if (target === 'promo') loadPromo();
        if (target === 'blaster' && typeof window.loadBlaster === 'function') window.loadBlaster();
        if (target === 'history' && typeof window.loadHistory === 'function') window.loadHistory();
        if (target === 'activity') { document.getElementById('activity-badge').style.display = 'none'; }
    });
});

// ─── Guide Center & Onboarding ────────────────────────────────
const btnTopbarGuide = document.getElementById('btn-topbar-guide');
if (btnTopbarGuide) {
    btnTopbarGuide.addEventListener('click', () => {
        document.getElementById('nav-guide')?.click();
    });
}

// Onboarding banner state
const onboardingCard = document.getElementById('onboarding-card');
if (onboardingCard) {
    if (localStorage.getItem('nexus-banner-dismissed') === 'true') {
        onboardingCard.style.display = 'none';
    }
    document.getElementById('btn-dismiss-banner')?.addEventListener('click', () => {
        onboardingCard.style.display = 'none';
        localStorage.setItem('nexus-banner-dismissed', 'true');
    });
    document.getElementById('btn-open-guide-banner')?.addEventListener('click', () => {
        document.getElementById('nav-guide')?.click();
    });
    document.getElementById('btn-open-channel-banner')?.addEventListener('click', () => {
        document.getElementById('nav-channels')?.click();
        setTimeout(() => document.getElementById('btn-add-channel')?.click(), 150);
    });
    document.getElementById('step-guide-1')?.addEventListener('click', () => {
        document.getElementById('nav-bots-tokens')?.click();
    });
    document.getElementById('step-guide-2')?.addEventListener('click', () => {
        document.getElementById('nav-bots-tokens')?.click();
    });
    document.getElementById('step-guide-3')?.addEventListener('click', () => {
        document.getElementById('nav-channels')?.click();
    });
}

// Guide navigation tabs
document.querySelectorAll('.guide-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.guide-nav-btn').forEach(b => b.classList.remove('active'));
        document.querySelectorAll('.guide-pane').forEach(p => p.classList.remove('active'));
        btn.classList.add('active');
        const pane = document.getElementById(`pane-${btn.dataset.tab}`);
        if (pane) pane.classList.add('active');
    });
});

// FAQ Accordion
document.querySelectorAll('.faq-item').forEach(item => {
    const q = item.querySelector('.faq-question');
    if (q) {
        q.addEventListener('click', () => {
            item.classList.toggle('open');
        });
    }
});

// Copy snippet code buttons
document.querySelectorAll('.btn-copy-code').forEach(btn => {
    btn.addEventListener('click', () => {
        const text = btn.dataset.copy;
        if (text) {
            navigator.clipboard.writeText(text).then(() => {
                showToast('Perintah disalin ke clipboard!', 'success');
            }).catch(() => {
                showToast('Gagal menyalin perintah', 'error');
            });
        }
    });
});

// view-all link on dashboard
document.querySelectorAll('.view-all-link').forEach(a => {
    a.addEventListener('click', e => {
        e.preventDefault();
        const target = a.getAttribute('data-target');
        document.querySelector(`[data-target="${target}"]`).click();
    });
});

// ─── Toast ────────────────────────────────────────────────────
const toast = document.getElementById('toast');
function showToast(msg, type = 'success') {
    const icons = { success: 'bx-check-circle', error: 'bx-error-circle', warning: 'bx-info-circle', info: 'bx-info-circle' };
    const el = document.getElementById('toast') || toast;
    if (el) {
        el.innerHTML = `<i class='bx ${icons[type] || icons.success}'></i> ${msg}`;
        el.className = `toast ${type} show`;
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.remove('show'), 3500);
    }
}
window.showToast = showToast;

// ─── Modal Helpers ────────────────────────────────────────────
function openModal(id) { 
    const el = document.getElementById(id);
    if (el) el.classList.add('show'); 
}
function closeModal(id) { 
    const el = document.getElementById(id);
    if (el) el.classList.remove('show'); 
}
window.openModal = openModal;
window.closeModal = closeModal;

// Delegated close listener for any .close-modal buttons (static or dynamically added)
document.addEventListener('click', e => {
    const btn = e.target.closest('.close-modal');
    if (btn && btn.dataset.modal) {
        closeModal(btn.dataset.modal);
    }
});

window.addEventListener('click', e => {
    document.querySelectorAll('.modal.show').forEach(m => {
        if (e.target === m && m.id !== 'modal-auth') m.classList.remove('show');
    });
});
window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
        document.querySelectorAll('.modal.show').forEach(m => {
            if (m.id !== 'modal-auth') m.classList.remove('show');
        });
    }
});

// ─── Custom Confirm Delete Modal ──────────────────────────────
let _deleteCallback = null;
function confirmDelete(channelName, callback) {
    document.getElementById('modal-delete-desc').textContent = `Delete "${channelName}"? This cannot be undone.`;
    _deleteCallback = callback;
    openModal('modal-confirm-delete');
}
document.getElementById('btn-confirm-cancel').addEventListener('click', () => closeModal('modal-confirm-delete'));
document.getElementById('btn-confirm-delete').addEventListener('click', async () => {
    closeModal('modal-confirm-delete');
    if (_deleteCallback) { await _deleteCallback(); _deleteCallback = null; }
});

// ─── Custom Restart Modal ─────────────────────────────────────
document.getElementById('btn-restart').addEventListener('click', () => openModal('modal-confirm-restart'));
document.getElementById('btn-restart-cancel').addEventListener('click', () => closeModal('modal-confirm-restart'));
document.getElementById('btn-restart-confirm').addEventListener('click', async () => {
    closeModal('modal-confirm-restart');
    try {
        await fetch(`${API}/restart`, { method: 'POST' });
        showToast('Bot restarting...');
        setTimeout(() => location.reload(), 3500);
    } catch { showToast('Restart signal sent', 'warning'); }
});

// ─── Stats ────────────────────────────────────────────────────
async function loadStats() {
    try {
        const d = await fetch(`${API}/status`).then(r => r.json());
        if (d.status !== 'ok') return;
        document.getElementById('stat-forwarded').textContent = d.stats.forwarded.toLocaleString();
        document.getElementById('stat-media').textContent = d.stats.media.toLocaleString();
        document.getElementById('stat-failed').textContent = d.stats.failed.toLocaleString();
        document.getElementById('stat-channels').textContent = d.bot.activeChannels.toLocaleString();
        const ramPct = Math.min(100, (d.system.heapUsedMB / (d.system.heapUsedMB + d.system.freeRamMB)) * 100);
        document.getElementById('ram-text').textContent = `${d.system.heapUsedMB} MB`;
        document.getElementById('ram-bar').style.width = ramPct + '%';
        document.getElementById('cpu-text').textContent = d.system.cpuLoad1m;
        document.getElementById('cpu-bar').style.width = `${Math.min(100, d.system.cpuLoad1m * 10)}%`;
        document.getElementById('uptime-text').textContent = d.uptime;
        document.getElementById('stat-tbots').textContent = d.bot.telegramBots;
        document.getElementById('stat-muted').textContent = d.bot.mutedChannels;
        document.getElementById('stat-blocked').textContent = d.bot.blockedUsers;
        document.getElementById('stat-stored').textContent = d.bot.storedMessages;
        document.getElementById('status-text').textContent = 'Server Online';
        document.querySelector('.pulse-indicator').style.backgroundColor = 'var(--success-color)';
        if (d.bot && d.bot.tgUserbot) renderTgUserbotStatus(d.bot.tgUserbot);
        updateRatioChart(d.stats.forwarded, d.stats.failed);
    } catch {
        document.getElementById('status-text').textContent = 'Offline';
        document.querySelector('.pulse-indicator').style.backgroundColor = 'var(--danger-color)';
    }
}
setInterval(() => { if (document.getElementById('section-dashboard').classList.contains('active')) loadStats(); }, 10000);

// ─── Charts ───────────────────────────────────────────────────
let chartMsg = null, chartRatio = null;
const chartHistory = { labels: [], forwarded: [], failed: [] };

function buildChartColors() {
    return { primary: '#3b82f6', success: '#10b981', danger: '#ef4444', textColor: currentTheme === 'dark' ? '#94a3b8' : '#64748b', gridColor: currentTheme === 'dark' ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.06)' };
}

function renderCharts() {
    const c = buildChartColors();
    const msgCtx = document.getElementById('chart-messages').getContext('2d');
    const ratCtx = document.getElementById('chart-ratio').getContext('2d');
    if (chartMsg) chartMsg.destroy();
    if (chartRatio) chartRatio.destroy();

    chartMsg = new Chart(msgCtx, {
        type: 'line',
        data: {
            labels: chartHistory.labels.length ? chartHistory.labels : ['--'],
            datasets: [
                { label: 'Forwarded', data: chartHistory.forwarded.length ? chartHistory.forwarded : [0], borderColor: c.primary, backgroundColor: 'rgba(59,130,246,0.1)', fill: true, tension: 0.4, pointRadius: 3 },
                { label: 'Failed',    data: chartHistory.failed.length ? chartHistory.failed : [0],    borderColor: c.danger, backgroundColor: 'rgba(239,68,68,0.07)', fill: true, tension: 0.4, pointRadius: 3 }
            ]
        },
        options: { responsive: true, plugins: { legend: { labels: { color: c.textColor, font: { size: 12 } } } }, scales: { x: { ticks: { color: c.textColor }, grid: { color: c.gridColor } }, y: { ticks: { color: c.textColor }, grid: { color: c.gridColor }, beginAtZero: true } } }
    });

    chartRatio = new Chart(ratCtx, {
        type: 'doughnut',
        data: {
            labels: ['Success', 'Failed'],
            datasets: [{ data: [1, 0], backgroundColor: [c.success, c.danger], borderWidth: 0, hoverOffset: 6 }]
        },
        options: { responsive: true, cutout: '70%', plugins: { legend: { position: 'bottom', labels: { color: c.textColor, padding: 16 } } } }
    });
}

function updateRatioChart(forwarded, failed) {
    if (!chartRatio) return;
    chartRatio.data.datasets[0].data = [forwarded || 0, failed || 0];
    chartRatio.update();
}

function pushChartPoint(label, forwarded, failed) {
    if (chartHistory.labels.length >= 20) { chartHistory.labels.shift(); chartHistory.forwarded.shift(); chartHistory.failed.shift(); }
    chartHistory.labels.push(label);
    chartHistory.forwarded.push(forwarded);
    chartHistory.failed.push(failed);
    if (chartMsg) {
        chartMsg.data.labels = chartHistory.labels;
        chartMsg.data.datasets[0].data = chartHistory.forwarded;
        chartMsg.data.datasets[1].data = chartHistory.failed;
        chartMsg.update();
    }
}

document.querySelectorAll('.chart-period-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.chart-period-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
    });
});

// Periodically push chart data points
setInterval(async () => {
    try {
        const d = await fetch(`${API}/status`).then(r => r.json());
        if (d.status !== 'ok') return;
        const now = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        pushChartPoint(now, d.stats.forwarded, d.stats.failed);
    } catch {}
}, 60000);

// ─── Channels ─────────────────────────────────────────────────
// ─── Channels & Categorization ──────────────────────────────────
let allChannelsData = [];
let allCustomCategories = [];
let allMutedSet = new Set();
let currentCategoryFilter = 'all';
let currentStatusFilter = 'all';
let currentSearchQuery = '';
let collapsedCategories = new Set(JSON.parse(localStorage.getItem('nexus_collapsed_cats') || '[]'));

function saveCollapsedState() {
    localStorage.setItem('nexus_collapsed_cats', JSON.stringify(Array.from(collapsedCategories)));
}

async function loadChannels() {
    try {
        const [channels, muteRes, catsRes] = await Promise.all([
            fetch(`${API}/channels`).then(r => r.json()),
            fetch(`${API}/mute`).catch(() => ({ json: () => [] })),
            fetch(`${API}/categories`).catch(() => ({ json: () => [] }))
        ]);
        const mutedList = await muteRes.json().catch(() => []);
        allMutedSet = new Set(mutedList);
        allChannelsData = Array.isArray(channels) ? channels : [];
        allCustomCategories = Array.isArray(catsRes) ? catsRes : [];

        // Gabungkan semua kategori unik (dari channels dan dari custom categories)
        const catNames = new Set(['General']);
        allCustomCategories.forEach(c => { if (c.name) catNames.add(c.name); });
        allChannelsData.forEach(c => { catNames.add(c.category || 'General'); });
        const distinctCats = Array.from(catNames).sort();

        // Update Category Datalist untuk autocomplete di form Add Channel
        const datalist = document.getElementById('category-datalist');
        if (datalist) {
            datalist.innerHTML = distinctCats.map(cat => `<option value="${cat}">`).join('');
        }

        // Update Dropdown Filter Kategori
        const catFilter = document.getElementById('channels-category-filter');
        if (catFilter) {
            const currentVal = catFilter.value || currentCategoryFilter;
            const counts = {};
            distinctCats.forEach(c => counts[c] = 0);
            allChannelsData.forEach(c => {
                const k = c.category || 'General';
                counts[k] = (counts[k] || 0) + 1;
            });

            catFilter.innerHTML = `<option value="all">Semua Kategori (Total: ${allChannelsData.length})</option>` +
                distinctCats.map(cat => `<option value="${cat}">${cat} (${counts[cat] || 0})</option>`).join('');
            
            if (distinctCats.includes(currentVal) || currentVal === 'all') {
                catFilter.value = currentVal;
                currentCategoryFilter = currentVal;
            } else {
                catFilter.value = 'all';
                currentCategoryFilter = 'all';
            }
        }

        renderGroupedChannels();
        updateAutoLinkBotStatus();
    } catch (err) {
        showToast('Failed to load channels: ' + err.message, 'error');
    }
}

function renderGroupedChannels() {
    const container = document.getElementById('channels-category-container');
    if (!container) return;

    // Kategori unik
    const catNames = new Set(['General']);
    allCustomCategories.forEach(c => { if (c.name) catNames.add(c.name); });
    allChannelsData.forEach(c => { catNames.add(c.category || 'General'); });
    const distinctCats = Array.from(catNames).sort();

    // Filter data berdasarkan Kategori, Status Keaktifan & Search Query
    const query = currentSearchQuery.toLowerCase().trim();
    const filtered = allChannelsData.filter(ch => {
        const cat = ch.category || 'General';
        const matchCat = currentCategoryFilter === 'all' || cat.toLowerCase() === currentCategoryFilter.toLowerCase();
        if (!matchCat) return false;

        // Filter status keaktifan (All / Active / Inactive / Muted)
        if (currentStatusFilter === 'active') {
            const isMuted = allMutedSet.has(ch.discordId);
            if (isMuted || ch.lastCheckStatus !== 'ok') return false;
        } else if (currentStatusFilter === 'inactive') {
            const isBad = ch.lastCheckStatus === 'not_found' || ch.lastCheckStatus === 'no_access' || ch.lastCheckStatus === 'inactive';
            if (!isBad) return false;
        } else if (currentStatusFilter === 'muted') {
            if (!allMutedSet.has(ch.discordId)) return false;
        }

        if (!query) return true;
        return (
            (ch.name || '').toLowerCase().includes(query) ||
            String(ch.discordId || '').includes(query) ||
            cat.toLowerCase().includes(query) ||
            String(ch.tgChatId || '').includes(query) ||
            String(ch.dcWebhookUrl || '').toLowerCase().includes(query)
        );
    });

    // Inisialisasi groups dengan seluruh kategori yang terdaftar
    const groups = new Map();
    distinctCats.forEach(cat => {
        const matchCat = currentCategoryFilter === 'all' || cat.toLowerCase() === currentCategoryFilter.toLowerCase();
        if (matchCat) {
            groups.set(cat, []);
        }
    });

    filtered.forEach(ch => {
        const cat = ch.category || 'General';
        if (!groups.has(cat)) groups.set(cat, []);
        groups.get(cat).push(ch);
    });

    if (groups.size === 0) {
        container.innerHTML = `
            <div class="glass-card" style="text-align:center; padding:40px 20px; color:var(--text-secondary);">
                <i class='bx bx-search-alt' style="font-size:2.5rem; opacity:0.5; margin-bottom:8px;"></i>
                <div style="font-weight:600; font-size:1rem; color:var(--text-primary); margin-bottom:4px;">
                    Tidak Ada Channel atau Kategori yang Cocok
                </div>
                <div style="font-size:0.85rem;">
                    Coba ubah kata kunci pencarian atau pilih filter kategori lain.
                </div>
            </div>`;
        return;
    }

    container.innerHTML = '';

    // Render masing-masing grup kategori
    groups.forEach((channels, catName) => {
        const isCollapsed = collapsedCategories.has(catName);
        const card = document.createElement('div');
        card.className = `category-group-card ${isCollapsed ? 'collapsed' : ''}`;
        card.dataset.category = catName;

        // Cek apakah seluruh channel di kategori ini di-mute
        const allMuted = channels.length > 0 && channels.every(c => allMutedSet.has(c.discordId));

        card.innerHTML = `
            <div class="category-group-header" title="Klik untuk expand / collapse">
                <div class="category-header-title">
                    <i class='bx bx-chevron-down category-collapse-icon'></i>
                    <span class="category-group-name">
                        <i class='bx bx-folder-open'></i> ${escapeHtml(catName)}
                    </span>
                    <span class="category-count-badge">${channels.length} Channels</span>
                </div>
                <div class="category-header-actions" onclick="event.stopPropagation()">
                    <button class="btn-primary btn-sm btn-quick-add-to-cat" data-category="${escapeHtml(catName)}" title="Tambah Channel Baru ke Kategori ${escapeHtml(catName)}" style="font-size:0.75rem; padding:4px 10px; background: rgba(14,165,233,0.15); color: #38bdf8; border:1px solid rgba(14,165,233,0.3);">
                        <i class='bx bx-plus'></i> Add Channel
                    </button>
                    ${channels.length > 0 ? `
                    <button class="btn-secondary btn-sm btn-cat-mute" data-category="${escapeHtml(catName)}" data-muted="${allMuted}" title="${allMuted ? 'Unmute Seluruh Kategori' : 'Mute Seluruh Kategori'}" style="font-size:0.75rem; padding:4px 9px;">
                        <i class='bx ${allMuted ? 'bx-volume-full' : 'bx-volume-mute'}'></i> ${allMuted ? 'Unmute All' : 'Mute All'}
                    </button>` : ''}
                    <span class="cat-delay-wrapper" style="display:inline-flex;align-items:center;gap:4px;background:rgba(0,0,0,0.2);border:1px solid rgba(255,255,255,0.1);border-radius:7px;padding:3px 8px;" title="Delay kategori (detik, 0=tanpa delay)">
                        <i class='bx bx-time-five' style="color:#a78bfa;font-size:0.9rem;"></i>
                        <input type="number" min="0" step="1" class="cat-delay-input" data-category="${escapeHtml(catName)}"
                          placeholder="0" title="Delay kategori (detik)"
                          style="width:52px;padding:2px 4px;border-radius:5px;border:1px solid rgba(167,139,250,0.3);background:rgba(0,0,0,0.3);color:inherit;font-size:0.78rem;text-align:center;">
                        <span style="font-size:0.7rem;color:var(--text-secondary)">s</span>
                        <button class="btn-save-cat-delay" data-category="${escapeHtml(catName)}" title="Simpan delay kategori"
                          style="padding:2px 6px;border-radius:5px;border:1px solid rgba(167,139,250,0.3);background:rgba(167,139,250,0.12);color:#a78bfa;cursor:pointer;font-size:0.76rem;">
                          <i class='bx bx-save'></i>
                        </button>
                    </span>
                    <button class="btn-secondary btn-sm btn-cat-rename" data-category="${escapeHtml(catName)}" title="Ubah Nama Kategori" style="font-size:0.75rem; padding:4px 9px;">
                        <i class='bx bx-edit'></i> Rename
                    </button>
                    ${catName !== 'General' ? `
                    <button class="btn-danger btn-sm btn-cat-delete" data-category="${escapeHtml(catName)}" data-count="${channels.length}" title="Hapus Kategori & Channel di dalamnya" style="font-size:0.75rem; padding:4px 9px;">
                        <i class='bx bx-trash'></i> Delete
                    </button>` : ''}
                </div>
            </div>
            <div class="category-group-body">
                ${channels.length === 0 ? `
                <div style="text-align:center; padding:32px 16px; color:var(--text-secondary); font-size:0.86rem; background:rgba(0,0,0,0.15);">
                    <i class='bx bx-folder' style="font-size:2.2rem; opacity:0.35; margin-bottom:6px;"></i><br>
                    Belum ada channel di kategori <b>"${escapeHtml(catName)}"</b>.<br>
                    <button class="btn-primary btn-sm btn-quick-add-to-cat" data-category="${escapeHtml(catName)}" style="margin-top:12px; font-size:0.82rem; padding:6px 14px; background:linear-gradient(135deg, #0ea5e9, #2563eb); border:none;">
                        <i class='bx bx-plus'></i> Tambah Channel ke Kategori Ini
                    </button>
                </div>` : `
                <div class="table-responsive no-padding">
                    <table class="data-table">
                        <thead>
                            <tr>
                                <th>Name</th>
                                <th>Discord Channel ID</th>
                                <th>Telegram Chat ID</th>
                                <th>Bot Key / Thread</th>
                                <th>Discord Webhook (DC-to-DC)</th>
                                <th>Delay</th>
                                <th>Status</th>
                                <th>Actions</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${channels.map(ch => {
                                const isMuted = allMutedSet.has(ch.discordId);
                                return `
                                <tr>
                                    <td><strong>${escapeHtml(ch.name)}</strong></td>
                                    <td style="font-family:monospace;font-size:.82rem">${ch.discordId}</td>
                                    <td style="font-family:monospace;font-size:.82rem">${ch.tgChatId || '<span style="color:var(--text-secondary)">—</span>'}</td>
                                    <td>
                                        <span class="tag">Bot #${ch.botKey || '1'}</span>
                                        ${ch.threadId ? `<br><span class="tag" style="margin-top:4px;display:inline-block">Topic: ${ch.threadId}</span>` : ''}
                                    </td>
                                    <td style="font-family:monospace;font-size:.8rem;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${ch.dcWebhookUrl || ''}">
                                        ${ch.dcWebhookUrl ? '✅ Configured' + (ch.dcThreadId ? `<br><span class="tag" style="margin-top:2px;font-size:0.7rem;">Thread: ${ch.dcThreadId}</span>` : '') + (ch.dcAutoPing ? `<br><span class="tag" style="margin-top:2px;font-size:0.7rem;">Ping: ${ch.dcAutoPing}</span>` : '') : '<span style="color:var(--text-secondary)">—</span>'}
                                    </td>
                                    <td>
                                      <div class="delay-cell" style="display:flex;align-items:center;gap:5px;min-width:110px;">
                                        <input type="number" min="0" step="1" class="delay-input-ch" data-id="${ch.discordId}"
                                          value="${typeof ch.forwardDelayMs === 'number' && ch.forwardDelayMs >= 0 ? Math.round(ch.forwardDelayMs/1000) : ''}"
                                          placeholder="cat" title="Delay (detik). Kosong = ikut delay kategori"
                                          style="width:65px;padding:4px 6px;border-radius:6px;border:1px solid rgba(255,255,255,0.12);background:rgba(0,0,0,0.3);color:inherit;font-size:0.8rem;text-align:center;">
                                        <span style="font-size:0.72rem;color:var(--text-secondary)">s</span>
                                        <button class="btn-set-delay" data-id="${ch.discordId}" title="Simpan delay"
                                          style="padding:3px 6px;border-radius:5px;border:1px solid rgba(14,165,233,0.35);background:rgba(14,165,233,0.12);color:#38bdf8;cursor:pointer;font-size:0.76rem;">
                                          <i class='bx bx-save'></i>
                                        </button>
                                      </div>
                                    </td>
                                    <td>${(() => {
                                        if (isMuted) return '<span class="tag muted-tag">🔇 Muted</span>';
                                        if (ch.lastCheckStatus === 'not_found') {
                                            return '<span class="tag" style="background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.3);font-weight:700;" title="' + escapeHtml(ch.lastCheckError || 'Channel dihapus di Discord') + '">🔴 Tidak Ditemukan</span>';
                                        }
                                        if (ch.lastCheckStatus === 'no_access') {
                                            return '<span class="tag" style="background:rgba(245,158,11,0.15);color:#fbbf24;border:1px solid rgba(245,158,11,0.3);font-weight:700;" title="' + escapeHtml(ch.lastCheckError || 'Bot tidak ada akses') + '">🟡 No Access</span>';
                                        }
                                        if (ch.lastCheckStatus === 'inactive') {
                                            return '<span class="tag" style="background:rgba(239,68,68,0.15);color:#f87171;border:1px solid rgba(239,68,68,0.3);" title="' + escapeHtml(ch.lastCheckError || 'Tidak aktif') + '">🔴 Inactive</span>';
                                        }
                                        if (ch.lastCheckStatus === 'ok') {
                                            const lastActive = ch.lastActiveAt ? ` (Terakhir aktif: ${new Date(ch.lastActiveAt).toLocaleTimeString('id-ID')})` : '';
                                            return `<span class="tag" style="background:rgba(16,185,129,.1);color:var(--success-color);border:1px solid rgba(16,185,129,0.25);" title="Channel aktif & normal${lastActive}">🟢 Active</span>`;
                                        }
                                        return '<span class="tag" style="background:rgba(148,163,184,0.15);color:#94a3b8;border:1px solid rgba(148,163,184,0.3);" title="Belum diperiksa atau sedang auto-check 24 jam">⚪ Memeriksa...</span>';
                                    })()}</td>
                                    <td>
                                        <div class="action-btns">
                                            <button class="btn-mute ${isMuted ? 'muted' : ''}" data-id="${ch.discordId}" data-muted="${isMuted}" title="${isMuted ? 'Unmute' : 'Mute'}">
                                                <i class='bx ${isMuted ? 'bx-volume-full' : 'bx-volume-mute'}'></i>
                                            </button>
                                            <button class="btn-test" data-id="${ch.discordId}" data-name="${escapeHtml(ch.name)}" data-tg="${ch.tgChatId || ''}" data-bot="${ch.botKey || '1'}" title="Send Test Message">
                                                <i class='bx bx-send'></i>
                                            </button>
                                            <button class="btn-edit-ch" data-id="${ch.discordId}" data-name="${escapeHtml(ch.name)}" data-category="${escapeHtml(ch.category || 'General')}" data-tg="${ch.tgChatId || ''}" data-bot="${ch.botKey || '1'}" data-thread="${ch.threadId || ''}" data-dcwebhook="${ch.dcWebhookUrl || ''}" data-dcthread="${ch.dcThreadId || ''}" data-dcping="${ch.dcAutoPing || ''}" data-dcuser="${ch.dcCustomUsername || ''}" data-dcavatar="${ch.dcCustomAvatarUrl || ''}" data-dconlymedia="${ch.dcOnlyWithMedia ? 'true' : 'false'}" data-dcstripinvites="${ch.dcStripInvites !== false ? 'true' : 'false'}" title="Edit Mapping" style="background: rgba(59,130,246,0.1); color: var(--primary-color); padding: 5px 10px; border: 1px solid rgba(59,130,246,0.2); border-radius: 6px; cursor: pointer; display: flex; align-items: center; gap: 4px; font-size: 0.8rem;">
                                                <i class='bx bx-edit'></i>
                                            </button>
                                            <button class="btn-danger btn-delete-ch" data-id="${ch.discordId}" data-name="${escapeHtml(ch.name)}" title="Delete">
                                                <i class='bx bx-trash'></i>
                                            </button>
                                        </div>
                                    </td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>`}
            </div>
        `;

        // Toggle collapse saat header diklik
        const header = card.querySelector('.category-group-header');
        header.addEventListener('click', () => {
            card.classList.toggle('collapsed');
            if (card.classList.contains('collapsed')) {
                collapsedCategories.add(catName);
            } else {
                collapsedCategories.delete(catName);
            }
            saveCollapsedState();
        });

        container.appendChild(card);
    });

    // Load & isi nilai delay kategori di input
    fetch(API + '/categories/delays').then(function(r) { return r.json(); }).then(function(delayMap) {
        document.querySelectorAll('.cat-delay-input').forEach(function(inp) {
            var cat = inp.dataset.category;
            if (delayMap[cat] !== undefined) {
                var secs = Math.round(delayMap[cat] / 1000);
                inp.value = secs > 0 ? secs : '';
            }
        });
    }).catch(function() {});

    // Wire-up event buttons di dalam tabel
    attachChannelActionListeners();
}

function attachChannelActionListeners() {
    // Quick Add Channel to Category
    document.querySelectorAll('.btn-quick-add-to-cat').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cat = btn.dataset.category || 'General';
            currentEditingChannelId = null;
            document.getElementById('modal-channel-title').textContent = `Add Mapping ke ${cat}`;
            document.getElementById('form-channel').reset();
            document.getElementById('ch-category').value = cat;
            openModal('modal-channel');
        });
    });

    // Mute channel satuan
    document.querySelectorAll('.btn-mute').forEach(btn => {
        btn.addEventListener('click', async () => {
            const id = btn.dataset.id;
            const muted = btn.dataset.muted === 'true';
            const endpoint = muted ? `${API}/mute/${id}/unmute` : `${API}/mute/${id}/mute`;
            try {
                await fetch(endpoint, { method: 'POST' });
                showToast(muted ? 'Channel unmuted' : 'Channel muted', 'success');
                loadChannels();
            } catch { showToast('Gagal mengubah status mute', 'error'); }
        });
    });

    // Test message
    document.querySelectorAll('.btn-test').forEach(btn => {
        btn.addEventListener('click', () => {
            const info = document.getElementById('test-channel-info');
            info.innerHTML = `<b>Channel:</b> ${btn.dataset.name}<br><b>Telegram:</b> ${btn.dataset.tg || '—'} &nbsp; <b>Bot:</b> #${btn.dataset.bot}`;
            document.getElementById('test-msg-text').value = '';
            document.getElementById('btn-send-test').dataset.id = btn.dataset.id;
            openModal('modal-test-msg');
        });
    });

    // ── Delay per-channel: simpan saat tombol save diklik ──
    document.querySelectorAll('.btn-set-delay').forEach(btn => {
        btn.addEventListener('click', async () => {
            const id  = btn.dataset.id;
            const inp = document.querySelector('.delay-input-ch[data-id="' + id + '"]');
            const valStr = (inp && inp.value !== undefined ? inp.value : '').trim();
            const delayMs = valStr === '' ? -1 : Math.max(0, Math.round(Number(valStr) * 1000));
            try {
                const resp = await fetch(API + '/channels/' + id + '/delay', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ delayMs: delayMs })
                });
                if (!resp.ok) throw new Error(await resp.text());
                const label = delayMs < 0 ? 'ikut kategori' : (delayMs === 0 ? 'tanpa delay' : valStr + 's');
                showToast('Delay channel diset: ' + label, 'success');
                loadChannels();
            } catch (err) { showToast('Gagal simpan delay: ' + err.message, 'error'); }
        });
    });

    // ── Delay per-kategori: simpan saat tombol save diklik ──
    document.querySelectorAll('.btn-save-cat-delay').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const cat = btn.dataset.category;
            const inp = document.querySelector('.cat-delay-input[data-category="' + cat + '"]');
            const valStr = (inp && inp.value !== undefined ? inp.value : '0').trim();
            const delayMs = Math.max(0, Math.round(Number(valStr || 0) * 1000));
            try {
                const resp = await fetch(API + '/categories/' + encodeURIComponent(cat) + '/delay', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ delayMs: delayMs })
                });
                if (!resp.ok) throw new Error(await resp.text());
                const label = delayMs === 0 ? 'tanpa delay' : valStr + 's';
                showToast('Delay kategori "' + cat + '": ' + label, 'success');
            } catch (err) { showToast('Gagal simpan delay kategori: ' + err.message, 'error'); }
        });
    });

    // Edit channel
    document.querySelectorAll('.btn-edit-ch').forEach(btn => {
        btn.addEventListener('click', () => {
            currentEditingChannelId = btn.dataset.id;
            document.getElementById('modal-channel-title').textContent = 'Edit Mapping';
            document.getElementById('ch-category').value = btn.dataset.category || 'General';
            document.getElementById('ch-name').value = btn.dataset.name;
            document.getElementById('ch-discordId').value = btn.dataset.id;
            document.getElementById('ch-tgChatId').value = btn.dataset.tg;
            document.getElementById('ch-botKey').value = btn.dataset.bot;
            document.getElementById('ch-threadId').value = btn.dataset.thread;
            document.getElementById('ch-dcWebhookUrl').value = btn.dataset.dcwebhook;
            document.getElementById('ch-dcThreadId').value = btn.dataset.dcthread || '';
            document.getElementById('ch-dcAutoPing').value = btn.dataset.dcping || '';
            document.getElementById('ch-dcCustomUsername').value = btn.dataset.dcuser || '';
            document.getElementById('ch-dcCustomAvatarUrl').value = btn.dataset.dcavatar || '';
            document.getElementById('ch-dcOnlyWithMedia').checked = btn.dataset.dconlymedia === 'true';
            document.getElementById('ch-dcStripInvites').checked = btn.dataset.dcstripinvites !== 'false';
            const dcDetails = document.getElementById('dc-advanced-details');
            if (dcDetails) {
                dcDetails.open = Boolean(btn.dataset.dcthread || btn.dataset.dcping || btn.dataset.dcuser || btn.dataset.dcavatar);
            }
            openModal('modal-channel');
        });
    });

    // Delete channel satuan
    document.querySelectorAll('.btn-delete-ch').forEach(btn => {
        btn.addEventListener('click', () => {
            confirmDelete(btn.dataset.name, async () => {
                try {
                    const r = await fetch(`${API}/channels/${btn.dataset.id}`, { method: 'DELETE' });
                    if (r.ok) { showToast('Mapping berhasil dihapus'); loadChannels(); }
                    else showToast('Gagal menghapus mapping', 'error');
                } catch { showToast('Connection error', 'error'); }
            });
        });
    });

    // Category Mute All
    document.querySelectorAll('.btn-cat-mute').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const cat = btn.dataset.category;
            const isMuted = btn.dataset.muted === 'true';
            try {
                const r = await fetch(`${API}/categories/${encodeURIComponent(cat)}/mute`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ mute: !isMuted })
                });
                const d = await r.json();
                if (d.success) {
                    showToast(`Kategori "${cat}" ${isMuted ? 'di-unmute' : 'di-mute'} (${d.affected.length} channel)`, 'success');
                    loadChannels();
                }
            } catch { showToast('Gagal mute kategori', 'error'); }
        });
    });

    // Category Rename
    document.querySelectorAll('.btn-cat-rename').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cat = btn.dataset.category;
            document.getElementById('rename-cat-old').value = cat;
            document.getElementById('rename-cat-new').value = cat;
            openModal('modal-rename-category');
        });
    });

    // Category Delete All
    document.querySelectorAll('.btn-cat-delete').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const cat = btn.dataset.category;
            const count = btn.dataset.count;
            if (confirm(`⚠️ PERINGATAN: Apakah Anda yakin ingin menghapus seluruh kategori "${cat}" beserta ${count} channel di dalamnya? Tindakan ini tidak dapat dibatalkan.`)) {
                fetch(`${API}/categories/${encodeURIComponent(cat)}`, { method: 'DELETE' })
                    .then(r => r.json())
                    .then(d => {
                        if (d.success) {
                            showToast(`Kategori "${cat}" (${d.count} channel) berhasil dihapus!`, 'success');
                            loadChannels();
                        } else {
                            showToast(d.error || 'Gagal menghapus kategori', 'error');
                        }
                    })
                    .catch(() => showToast('Connection error', 'error'));
            }
        });
    });
}

// ─── Toolbar Handlers (Search, Filter, Expand/Collapse) ─────────
const channelsSearchInput = document.getElementById('channels-search');
if (channelsSearchInput) {
    let searchDebounce = null;
    channelsSearchInput.addEventListener('input', e => {
        clearTimeout(searchDebounce);
        searchDebounce = setTimeout(() => {
            currentSearchQuery = e.target.value.trim();
            renderGroupedChannels();
        }, 200);
    });
}

// Status Filter (All / Active / Inactive / Muted)
const channelsStatusFilter = document.getElementById('channels-status-filter');
if (channelsStatusFilter) {
    channelsStatusFilter.addEventListener('change', e => {
        currentStatusFilter = e.target.value;
        renderGroupedChannels();
    });
}

// Tombol Cek Keaktifan Channel
const btnCheckHealth = document.getElementById('btn-check-channels-health');
if (btnCheckHealth) {
    btnCheckHealth.addEventListener('click', async () => {
        const origHtml = btnCheckHealth.innerHTML;
        btnCheckHealth.disabled = true;
        btnCheckHealth.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Memeriksa...";
        showToast('Sedang memeriksa keaktifan seluruh channel Discord...', 'info');

        try {
            const resp = await fetch(API + '/channels/check-health', { method: 'POST' });
            const data = await resp.json();
            if (data.success) {
                const results = data.results || {};
                let notFoundCount = 0;
                Object.values(results).forEach(r => {
                    if (r.status === 'not_found' || r.status === 'no_access' || r.status === 'inactive') notFoundCount++;
                });

                if (notFoundCount > 0) {
                    showToast('Pemeriksaan selesai: Ditemukan ' + notFoundCount + ' channel tidak aktif!', 'warning');
                } else {
                    showToast('Pemeriksaan selesai: Semua channel aktif & normal!', 'success');
                }
                await loadChannels();
            } else {
                showToast('Gagal memeriksa channel: ' + (data.error || 'Unknown error'), 'error');
            }
        } catch (err) {
            showToast('Error cek channel: ' + err.message, 'error');
        } finally {
            btnCheckHealth.disabled = false;
            btnCheckHealth.innerHTML = origHtml;
        }
    });
}

const channelsCategoryFilter = document.getElementById('channels-category-filter');
if (channelsCategoryFilter) {
    channelsCategoryFilter.addEventListener('change', e => {
        currentCategoryFilter = e.target.value;
        renderGroupedChannels();
    });
}

const btnToggleAllCats = document.getElementById('btn-toggle-all-cats');
if (btnToggleAllCats) {
    btnToggleAllCats.addEventListener('click', () => {
        const distinctCats = Array.from(new Set(allChannelsData.map(c => c.category || 'General')));
        const allAreCollapsed = distinctCats.every(c => collapsedCategories.has(c));
        if (allAreCollapsed) {
            collapsedCategories.clear();
        } else {
            distinctCats.forEach(c => collapsedCategories.add(c));
        }
        saveCollapsedState();
        renderGroupedChannels();
    });
}

// Form Rename Category
const formRenameCat = document.getElementById('form-rename-category');
if (formRenameCat) {
    formRenameCat.addEventListener('submit', async e => {
        e.preventDefault();
        const oldName = document.getElementById('rename-cat-old').value;
        const newName = document.getElementById('rename-cat-new').value.trim();
        if (!newName) return;
        try {
            const r = await fetch(`${API}/categories/${encodeURIComponent(oldName)}/rename`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ newName })
            });
            const d = await r.json();
            if (d.success) {
                showToast(`Kategori berhasil diubah menjadi "${newName}"`, 'success');
                closeModal('modal-rename-category');
                loadChannels();
            } else {
                showToast(d.error || 'Gagal mengubah nama kategori', 'error');
            }
        } catch { showToast('Connection error', 'error'); }
    });
}

// ─── Create Category Modal Handler ─────────────────────────────
const btnCreateCatModal = document.getElementById('btn-create-category-modal');
if (btnCreateCatModal) {
    btnCreateCatModal.addEventListener('click', () => {
        document.getElementById('form-create-category').reset();
        document.getElementById('create-cat-selected-count').textContent = '0 dipilih';
        
        // Render daftar channel yang bisa dipindahkan
        const listContainer = document.getElementById('create-cat-channel-list');
        if (listContainer) {
            if (allChannelsData.length === 0) {
                listContainer.innerHTML = '<div style="color:var(--text-secondary); text-align:center; padding:12px; font-size:0.8rem;">Belum ada channel mapping yang terdaftar.</div>';
            } else {
                listContainer.innerHTML = allChannelsData.map(ch => `
                    <label class="cat-ch-item" style="display:flex; align-items:center; gap:8px; padding:6px 8px; border-radius:6px; cursor:pointer; font-size:0.82rem; margin-bottom:2px; transition: background 0.15s ease;" onmouseover="this.style.background='rgba(255,255,255,0.06)'" onmouseout="this.style.background='transparent'">
                        <input type="checkbox" class="ch-move-checkbox" value="${escapeHtml(ch.discordId)}" style="cursor:pointer;">
                        <span style="flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            <b>${escapeHtml(ch.name || ch.discordId)}</b>
                            <span style="color:var(--text-secondary); font-size:0.75rem; margin-left:6px;">(${escapeHtml(ch.category || 'General')})</span>
                        </span>
                    </label>
                `).join('');

                // Update selected counter saat checkbox diklik
                listContainer.querySelectorAll('.ch-move-checkbox').forEach(cb => {
                    cb.addEventListener('change', () => {
                        const checked = listContainer.querySelectorAll('.ch-move-checkbox:checked').length;
                        document.getElementById('create-cat-selected-count').textContent = `${checked} dipilih`;
                    });
                });
            }
        }

        openModal('modal-create-category');
    });
}

// Search channel inside create category modal
const searchChInCat = document.getElementById('create-cat-search-ch');
if (searchChInCat) {
    searchChInCat.addEventListener('input', e => {
        const q = e.target.value.toLowerCase().trim();
        const items = document.querySelectorAll('#create-cat-channel-list .cat-ch-item');
        items.forEach(it => {
            const text = it.textContent.toLowerCase();
            it.style.display = text.includes(q) ? 'flex' : 'none';
        });
    });
}

// Form Create Category Submit
const formCreateCat = document.getElementById('form-create-category');
if (formCreateCat) {
    formCreateCat.addEventListener('submit', async e => {
        e.preventDefault();
        const catName = document.getElementById('create-cat-name').value.trim();
        if (!catName) {
            showToast('Nama kategori tidak boleh kosong', 'warning');
            return;
        }

        const selectedIds = Array.from(document.querySelectorAll('#create-cat-channel-list .ch-move-checkbox:checked'))
            .map(cb => cb.value);

        try {
            const r = await fetch(`${API}/categories`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: catName, channelIds: selectedIds })
            });
            const d = await r.json();
            if (r.ok && d.success) {
                showToast(`Kategori "${catName}" berhasil dibuat!${d.movedCount > 0 ? ` (${d.movedCount} channel dipindahkan)` : ''}`, 'success');
                closeModal('modal-create-category');
                await loadChannels();
            } else {
                showToast(d.error || 'Gagal membuat kategori', 'error');
            }
        } catch {
            showToast('Connection error', 'error');
        }
    });
}

// ─── Auto-Link Category Manager ────────────────────────────────
const btnAutolinkModal = document.getElementById('btn-autolink-modal');
if (btnAutolinkModal) {
    btnAutolinkModal.addEventListener('click', () => {
        document.getElementById('form-autolink').reset();
        document.getElementById('autolink-preview-container').style.display = 'none';
        document.getElementById('autolink-progress-container').style.display = 'none';
        document.getElementById('autolink-log').innerHTML = '';
        updateAutoLinkBotStatus();
        openModal('modal-autolink');
    });
}

async function updateAutoLinkBotStatus() {
    const el = document.getElementById('autolink-botpool-status');
    if (!el) return;
    try {
        const bots = await fetch(`${API}/autolink/bots`).then(r => r.json());
        const validBots = bots.filter(b => b.valid);
        if (validBots.length === 0) {
            el.innerHTML = `<span style="color:#f87171;"><i class='bx bx-error-circle'></i> Belum ada bot terdaftar. Klik <b>Kelola Bot Tokens</b> untuk menambahkan 3-4 bot.</span>`;
        } else {
            el.innerHTML = `<span style="color:#34d399;"><i class='bx bx-check-circle'></i> <b>${validBots.length} Bot Siap</b> (Rotasi Multi-Bot Anti-Rate-Limit aktif)</span> &nbsp;·&nbsp; ${validBots.map(b => b.username).join(', ')}`;
        }
    } catch {
        el.textContent = 'Gagal memuat status bot.';
    }
}

// Preview & Compare Channels
const btnAutolinkPreview = document.getElementById('btn-autolink-preview');
if (btnAutolinkPreview) {
    btnAutolinkPreview.addEventListener('click', async () => {
        const srcGuild = document.getElementById('autolink-source-guild').value.trim();
        const srcCat = document.getElementById('autolink-source-category').value.trim();
        const tgtGuild = document.getElementById('autolink-target-guild')?.value.trim();
        const tgtCat = document.getElementById('autolink-target-category')?.value.trim() || null;
        const catName = document.getElementById('autolink-category-name')?.value.trim() || '';

        if (!srcGuild || !srcCat) {
            showToast('Isi ID Server Sumber & ID Kategori Sumber terlebih dahulu', 'warning');
            return;
        }

        btnAutolinkPreview.disabled = true;
        btnAutolinkPreview.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Membaca & Membandingkan...`;
        
        try {
            // Jika Target Guild sudah diisi, gunakan endpoint compare untuk analisis perbandingan mendalam
            if (tgtGuild) {
                const r = await fetch(`${API}/autolink/compare`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        sourceGuildId: srcGuild,
                        sourceCategoryId: srcCat,
                        targetGuildId: tgtGuild,
                        targetCategoryId: tgtCat,
                        categoryName: catName
                    })
                });
                const d = await r.json();
                if (d.success) {
                    const diff = d.diff;
                    document.getElementById('autolink-preview-container').style.display = 'block';
                    document.getElementById('autolink-preview-title').textContent = `Perbandingan: "${diff.sourceCategoryName}" (${diff.sourceGuildName})`;
                    
                    const catNameInput = document.getElementById('autolink-category-name');
                    if (!catNameInput.value.trim()) {
                        catNameInput.value = diff.sourceCategoryName;
                    }

                    // Render Badges
                    const badgesEl = document.getElementById('autolink-preview-badges');
                    badgesEl.innerHTML = `
                        <span class="tag" style="background:rgba(16,185,129,0.15); color:#10b981; border:1px solid rgba(16,185,129,0.3); font-weight:600;"><i class='bx bx-check'></i> ${diff.counts.identicalCount} Cocok</span>
                        ${diff.counts.toRenameCount > 0 ? `<span class="tag" style="background:rgba(99,102,241,0.15); color:#818cf8; border:1px solid rgba(99,102,241,0.3); font-weight:600;"><i class='bx bx-link-alt'></i> ${diff.counts.toRenameCount} Sudah Ada (Di-link & Rename)</span>` : ''}
                        ${diff.counts.toAddCount > 0 ? `<span class="tag" style="background:rgba(14,165,233,0.15); color:#38bdf8; border:1px solid rgba(14,165,233,0.3); font-weight:600;"><i class='bx bx-plus'></i> ${diff.counts.toAddCount} Kurang (Dibuat)</span>` : ''}
                        ${diff.counts.toRemoveCount > 0 ? `<span class="tag" style="background:rgba(239,68,68,0.15); color:#f87171; border:1px solid rgba(239,68,68,0.3); font-weight:600;"><i class='bx bx-trash'></i> ${diff.counts.toRemoveCount} Berlebih</span>` : ''}
                    `;

                    // Render List
                    const listEl = document.getElementById('autolink-preview-list');
                    let listHtml = '';

                    // 1. Yang sudah ada di tujuan (akan disambung & rename)
                    if (diff.toRename.length > 0) {
                        listHtml += `<div style="font-weight:700; color:#818cf8; margin-top:4px; margin-bottom:4px;">✏️ Channel Sudah Ada di Tujuan (Disambungkan & Rename - Chat Aman ✅): (${diff.toRename.length})</div>`;
                        listHtml += diff.toRename.map(c => `
                            <div style="display:flex; justify-content:space-between; align-items:center; padding:3px 0; border-bottom:1px solid rgba(255,255,255,0.04);">
                                <span>#${escapeHtml(c.targetOldName)} ➔ <b style="color:#a5b4fc;">#${escapeHtml(c.targetNewName)}</b></span>
                                <span style="color:#10b981; font-size:0.75rem;"><i class='bx bx-check-shield'></i> Disambung (Chat Aman)</span>
                            </div>
                        `).join('');
                    }

                    // 2. Yang kurang (akan dibuat)
                    if (diff.toAdd.length > 0) {
                        listHtml += `<div style="font-weight:700; color:#38bdf8; margin-top:8px; margin-bottom:4px;">➕ Channel Kurang di Tujuan (Akan Dibuat): (${diff.toAdd.length})</div>`;
                        listHtml += diff.toAdd.map(c => `
                            <div style="display:flex; justify-content:space-between; align-items:center; padding:3px 0; border-bottom:1px solid rgba(255,255,255,0.04);">
                                <span>#${escapeHtml(c.name)}</span>
                                <span style="color:#38bdf8; font-size:0.75rem;">Akan Dibuat + Webhook</span>
                            </div>
                        `).join('');
                    }

                    // 3. Yang berlebih / terhapus di sumber
                    if (diff.toRemove.length > 0) {
                        listHtml += `<div style="font-weight:700; color:#f87171; margin-top:8px; margin-bottom:4px;">🗑️ Channel Berlebih / Terhapus di Sumber (${diff.toRemove.length}):</div>`;
                        listHtml += diff.toRemove.map(c => `
                            <div style="display:flex; justify-content:space-between; align-items:center; padding:3px 0; border-bottom:1px solid rgba(255,255,255,0.04);">
                                <span>#${escapeHtml(c.name)}</span>
                                <span style="color:#f87171; font-size:0.75rem;">${escapeHtml(c.reason || 'Akan Dihapus')}</span>
                            </div>
                        `).join('');
                    }

                    // 4. Yang sudah cocok
                    if (diff.identical.length > 0) {
                        listHtml += `<div style="font-weight:700; color:#10b981; margin-top:8px; margin-bottom:2px;">✅ Sudah Cocok & Terhubung (${diff.identical.length}):</div>`;
                        listHtml += diff.identical.slice(0, 8).map(c => `
                            <div style="display:flex; justify-content:space-between; padding:2px 0; opacity:0.85;">
                                <span>#${escapeHtml(c.name)}</span>
                                <span style="color:#10b981; font-size:0.75rem;">100% Identik</span>
                            </div>
                        `).join('');
                        if (diff.identical.length > 8) {
                            listHtml += `<div style="opacity:0.6; font-size:0.75rem; padding:2px 0;">... dan ${diff.identical.length - 8} channel identik lainnya</div>`;
                        }
                    }

                    listEl.innerHTML = listHtml;
                    showToast(`Analisis selesai: ${diff.counts.identicalCount} cocok, ${diff.counts.toRenameCount} beda nama, ${diff.counts.toAddCount} kurang, ${diff.counts.toRemoveCount} terhapus.`, 'info');
                } else {
                    showToast(d.error || 'Gagal menganalisis perbandingan', 'error');
                }
            } else {
                // Fallback jika belum mengisi target guild
                const r = await fetch(`${API}/autolink/preview`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sourceGuildId: srcGuild, sourceCategoryId: srcCat })
                });
                const d = await r.json();
                if (d.success) {
                    const prev = d.preview;
                    document.getElementById('autolink-preview-container').style.display = 'block';
                    document.getElementById('autolink-preview-title').textContent = `Kategori Sumber: "${prev.sourceCategoryName}" (${prev.sourceGuildName})`;
                    
                    const badgesEl = document.getElementById('autolink-preview-badges');
                    badgesEl.innerHTML = `<span class="tag" style="background:rgba(99,102,241,0.2); color:#818cf8;">${prev.channelCount} Channels</span>`;

                    const catNameInput = document.getElementById('autolink-category-name');
                    if (!catNameInput.value.trim()) {
                        catNameInput.value = prev.sourceCategoryName;
                    }

                    const listEl = document.getElementById('autolink-preview-list');
                    listEl.innerHTML = prev.channels.map(c => `
                        <div style="display:flex; justify-content:space-between; padding:3px 0; border-bottom:1px solid rgba(255,255,255,0.04);">
                            <span>#${escapeHtml(c.name)} <span style="opacity:0.6;font-size:0.75rem;">(${c.id})</span></span>
                            <span>${c.alreadyMapped ? '<span style="color:#fbbf24;">⚠️ Sudah Dimapping</span>' : '<span style="color:#34d399;">✅ Siap Di-link</span>'}</span>
                        </div>
                    `).join('');
                    showToast(`Ditemukan ${prev.channelCount} channel di kategori sumber! Masukkan Server Tujuan untuk analisis perbandingan otomatis.`, 'success');
                } else {
                    showToast(d.error || 'Gagal membaca kategori sumber', 'error');
                }
            }
        } catch (err) {
            showToast('Connection error: ' + err.message, 'error');
        } finally {
            btnAutolinkPreview.disabled = false;
            btnAutolinkPreview.innerHTML = `<i class='bx bx-git-compare'></i> Bandingkan & Periksa Channel`;
        }
    });
}

// Execute AutoLink / Smart Reconciliation
const formAutolink = document.getElementById('form-autolink');
if (formAutolink) {
    formAutolink.addEventListener('submit', async e => {
        e.preventDefault();
        
        const optRename = document.getElementById('autolink-opt-rename')?.checked !== false;
        const optAdd = document.getElementById('autolink-opt-add')?.checked !== false;
        const optPosition = document.getElementById('autolink-opt-position')?.checked !== false;
        const removeAction = document.querySelector('input[name="autolink-remove-action"]:checked')?.value || 'archive';

        const payload = {
            sourceGuildId: document.getElementById('autolink-source-guild').value.trim(),
            sourceCategoryId: document.getElementById('autolink-source-category').value.trim(),
            targetGuildId: document.getElementById('autolink-target-guild').value.trim(),
            targetCategoryId: document.getElementById('autolink-target-category').value.trim() || null,
            categoryName: document.getElementById('autolink-category-name').value.trim(),
            options: {
                rename: optRename,
                add: optAdd,
                position: optPosition,
                removeAction: removeAction,
                remove: removeAction === 'delete',
                repairWebhook: true
            },
            autoSync: document.getElementById('autolink-autosync').checked
        };

        const progressContainer = document.getElementById('autolink-progress-container');
        const progressBar = document.getElementById('autolink-progress-bar');
        const progressPct = document.getElementById('autolink-progress-pct');
        const progressLabel = document.getElementById('autolink-progress-label');
        const logEl = document.getElementById('autolink-log');
        const btnStart = document.getElementById('btn-autolink-start');

        progressContainer.style.display = 'block';
        progressBar.style.width = '15%';
        progressPct.textContent = '15%';
        progressLabel.textContent = 'Membaca data dan menyelaraskan channel...';
        logEl.innerHTML = `<div class="log-line">🚀 Memulai Sinkronisasi Cerdas & Provisioning (Zero-Skip)...</div>`;

        btnStart.disabled = true;
        btnStart.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Sedang Menyelaraskan...`;

        try {
            let fakePct = 15;
            const progressTimer = setInterval(() => {
                if (fakePct < 85) {
                    fakePct += 5;
                    progressBar.style.width = `${fakePct}%`;
                    progressPct.textContent = `${fakePct}%`;
                }
            }, 600);

            const r = await fetch(`${API}/autolink/reconcile`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            clearInterval(progressTimer);

            const d = await r.json();
            if (d.success) {
                progressBar.style.width = '100%';
                progressPct.textContent = '100%';
                progressLabel.textContent = 'Sinkronisasi Selesai!';

                const rep = d.report;
                const errCount = (rep.errors || []).length;
                const totalActions = (rep.renamed || []).length + (rep.added || []).length + (rep.removed || []).length + (rep.repaired || []).length;

                logEl.innerHTML += `
                    <div class="log-line log-success" style="font-weight:700; margin-top:6px;">📊 LAPORAN SINKRONISASI LENGKAP:</div>
                    ${rep.renamed.length ? `<div class="log-line log-success">✏️ ${rep.renamed.length} channel tujuan disambungkan & disamakan namanya (Chat Aman ✅): ${rep.renamed.map(r => '#' + escapeHtml(r.oldName || r.newName) + ' ➔ #' + escapeHtml(r.newName)).join(', ')}</div>` : ''}
                    ${rep.added.length ? `<div class="log-line log-success">➕ ${rep.added.length} channel kurang berhasil dibuat & webhook terpasang: ${rep.added.map(a => '#' + escapeHtml(a.name)).join(', ')}</div>` : ''}
                    ${rep.removed.length ? `<div class="log-line log-warn">📦 ${rep.removed.length} channel berlebih berhasil dipindahkan ke [📁 ARSIP LAMA] (Chat Aman ✅): ${rep.removed.map(r => '#' + escapeHtml(r.name)).join(', ')}</div>` : ''}
                    ${rep.repaired.length ? `<div class="log-line log-success">🛠️ ${rep.repaired.length} webhook berhasil dilengkapi.</div>` : ''}
                    ${optPosition ? `<div class="log-line log-success">🔄 Urutan posisi channel berhasil diselaraskan 100% persis 1:1 dengan server sumber!</div>` : ''}
                    
                    ${totalActions === 0 ? `<div class="log-line log-success">✨ Kategori sudah 100% identik dan selaras sempurna! Tidak ada perbedaan yang perlu diubah.</div>` : ''}
                    
                    ${errCount > 0 ? `
                        <div class="log-line log-err" style="margin-top:4px;">⚠️ Ada ${errCount} channel dengan kendala:</div>
                        ${rep.errors.map(e => `<div class="log-line log-err" style="padding-left:12px;">• #${escapeHtml(e.name)} [${e.action}]: ${escapeHtml(e.error)}</div>`).join('')}
                    ` : '<div class="log-line log-success">🎉 Seluruh channel diproses 100% tanpa ada yang tersekip sedikitpun!</div>'}
                    <div class="log-line log-success">📁 Mapping kategori "${escapeHtml(rep.categoryName)}" tersimpan rapi!</div>
                `;

                if (errCount > 0) {
                    showToast(`Sinkronisasi: ${totalActions} sukses, ${errCount} channel perlu perbaikan`, 'warning');
                } else {
                    showToast(`Sinkronisasi Selesai! Semua channel berhasil diselaraskan 100%!`, 'success');
                }
                loadChannels();
            } else {
                progressBar.style.width = '0%';
                progressPct.textContent = '0%';
                progressLabel.textContent = 'Gagal!';
                logEl.innerHTML += `<div class="log-line log-err">❌ Error: ${d.error || 'Gagal mengeksekusi'}</div>`;
                showToast(d.error || 'Gagal mengeksekusi sinkronisasi', 'error');
            }
        } catch (err) {
            logEl.innerHTML += `<div class="log-line log-err">❌ Connection error: ${err.message}</div>`;
            showToast('Connection error: ' + err.message, 'error');
        } finally {
            btnStart.disabled = false;
            btnStart.innerHTML = `<i class='bx bx-rocket'></i> Mulai Sinkronisasi & Auto-Link`;
        }
    });
}

// ─── Repair Missing Webhooks Handler ───────────────────────────
const btnAutolinkRepair = document.getElementById('btn-autolink-repair');
if (btnAutolinkRepair) {
    btnAutolinkRepair.addEventListener('click', async () => {
        const targetGuildId = document.getElementById('autolink-target-guild')?.value?.trim();
        const categoryName = document.getElementById('autolink-category-name')?.value?.trim() || null;

        if (!targetGuildId) {
            showToast('Isi ID Server Tujuan terlebih dahulu untuk memeriksa webhook', 'warning');
            return;
        }

        const logEl = document.getElementById('autolink-log');
        const progressContainer = document.getElementById('autolink-progress-container');
        if (progressContainer) progressContainer.style.display = 'block';

        btnAutolinkRepair.disabled = true;
        btnAutolinkRepair.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Memeriksa...`;

        if (logEl) {
            logEl.innerHTML += `<div class="log-line log-warn">🛠️ Memulai pemindaian channel tanpa webhook di server ${targetGuildId}...</div>`;
        }

        try {
            const r = await fetch(`${API}/autolink/repair-webhooks`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ targetGuildId, categoryName })
            });
            const d = await r.json();
            if (d.success) {
                const rep = d.report;
                if (logEl) {
                    if (rep.fixed && rep.fixed.length > 0) {
                        logEl.innerHTML += `<div class="log-line log-success">✅ Berhasil melengkapi webhook untuk ${rep.fixed.length} channel: ${rep.fixed.map(f => '#' + f.name).join(', ')}</div>`;
                    }
                    if (rep.errors && rep.errors.length > 0) {
                        logEl.innerHTML += `<div class="log-line log-err">❌ ${rep.errors.length} channel kendala: ${rep.errors.map(e => '#' + e.name + ' (' + e.error + ')').join(', ')}</div>`;
                    }
                    if ((!rep.fixed || rep.fixed.length === 0) && (!rep.errors || rep.errors.length === 0)) {
                        logEl.innerHTML += `<div class="log-line log-success">✨ Seluruh channel sudah memiliki webhook yang valid!</div>`;
                    }
                }
                showToast(`Pemeriksaan selesai: ${rep.fixed ? rep.fixed.length : 0} webhook berhasil dilengkapi!`, 'success');
                loadChannels();
            } else {
                showToast(d.error || 'Gagal melengkapi webhook', 'error');
            }
        } catch (err) {
            showToast('Connection error: ' + err.message, 'error');
        } finally {
            btnAutolinkRepair.disabled = false;
            btnAutolinkRepair.innerHTML = `<i class='bx bx-wrench'></i> Lengkapi Webhook Kosong`;
        }
    });
}

// ─── Bot Pool Modal Handlers ────────────────────────────────────
function openBotPoolModal() {
    loadBotPool();
    openModal('modal-botpool');
}

const btnOpenBotpool = document.getElementById('btn-open-botpool');
if (btnOpenBotpool) btnOpenBotpool.addEventListener('click', openBotPoolModal);

const btnOpenBotpoolMgr = document.getElementById('btn-open-botpool-mgr');
if (btnOpenBotpoolMgr) btnOpenBotpoolMgr.addEventListener('click', openBotPoolModal);

async function loadBotPool() {
    const tbody = document.getElementById('botpool-table-body');
    if (!tbody) return;
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:16px;">Memuat daftar bot...</td></tr>`;
    try {
        const bots = await fetch(`${API}/autolink/bots`).then(r => r.json());
        if (!bots.length) {
            tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:24px;color:var(--text-secondary);">Belum ada Bot Discord resmi di pool. Tambahkan minimal 1 bot token (disarankan 3-4).</td></tr>`;
            return;
        }

        tbody.innerHTML = bots.map((b, idx) => `
            <tr>
                <td>
                    <div style="display:flex;align-items:center;gap:8px;">
                        ${b.avatar ? `<img src="${b.avatar}" style="width:26px;height:26px;border-radius:50%;">` : `<i class='bx bxl-discord' style="font-size:1.4rem;color:#5865f2;"></i>`}
                        <strong>${escapeHtml(b.username || 'Bot #' + (idx+1))}</strong>
                    </div>
                </td>
                <td style="font-family:monospace;font-size:0.8rem;">${b.id || '—'}</td>
                <td style="font-family:monospace;font-size:0.8rem;">${b.tokenMasked || '••••••••'}</td>
                <td>${b.valid ? '<span class="tag" style="background:rgba(16,185,129,.1);color:var(--success-color);">🟢 Valid</span>' : '<span class="tag" style="background:rgba(239,68,68,.1);color:#f87171;">🔴 Error</span>'}</td>
                <td>
                    <button class="btn-danger btn-sm btn-delete-botpool" data-id="${escapeHtml(b.id || b.tokenMasked || '')}" title="Hapus Bot" style="padding:4px 8px;">
                        <i class='bx bx-trash'></i>
                    </button>
                </td>
            </tr>
        `).join('');

        document.querySelectorAll('.btn-delete-botpool').forEach(btn => {
            btn.addEventListener('click', async () => {
                if (confirm('Hapus bot ini dari pool?')) {
                    try {
                        const r = await fetch(`${API}/autolink/bots/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
                        if (r.ok) {
                            showToast('Bot dihapus dari pool', 'success');
                            loadBotPool();
                            updateAutoLinkBotStatus();
                        }
                    } catch { showToast('Gagal menghapus bot', 'error'); }
                }
            });
        });
    } catch {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;color:#f87171;">Gagal memuat bot pool.</td></tr>`;
    }
}

const btnToggleBotTokenEye = document.getElementById('btn-toggle-bot-token-eye');
if (btnToggleBotTokenEye) {
    btnToggleBotTokenEye.addEventListener('click', () => {
        const input = document.getElementById('input-new-bot-token');
        const icon = document.getElementById('icon-bot-token-eye');
        if (input.type === 'password') {
            input.type = 'text';
            icon.className = 'bx bx-hide';
        } else {
            input.type = 'password';
            icon.className = 'bx bx-show';
        }
    });
}

const formAddBotpool = document.getElementById('form-add-botpool');
if (formAddBotpool) {
    formAddBotpool.addEventListener('submit', async e => {
        e.preventDefault();
        const input = document.getElementById('input-new-bot-token');
        const token = input.value.trim();
        if (!token) return;

        const btn = document.getElementById('btn-save-bot-token');
        btn.disabled = true;
        btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Memverifikasi...`;
        try {
            const r = await fetch(`${API}/autolink/bots`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token })
            });
            const d = await r.json();
            if (d.success) {
                showToast(`Bot "${d.bot.username}" berhasil ditambahkan ke pool!`, 'success');
                input.value = '';
                loadBotPool();
                updateAutoLinkBotStatus();
            } else {
                showToast(d.error || 'Gagal menambahkan bot', 'error');
            }
        } catch {
            showToast('Connection error', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = `<i class='bx bx-plus'></i> Tambah Bot`;
        }
    });
}

// Helper escape HTML
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// ─── Test message send ──────────────────────────────────────────
document.getElementById('btn-send-test').addEventListener('click', async function() {
    const id = this.dataset.id;
    const msg = document.getElementById('test-msg-text').value.trim();
    try {
        const r = await fetch(`${API}/channels/${id}/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: msg }) });
        const d = await r.json();
        if (d.success) { showToast('Test message sent!', 'success'); closeModal('modal-test-msg'); }
        else showToast(d.error || 'Failed to send test', 'error');
    } catch { showToast('Connection error', 'error'); }
});

// Add/Edit channel modal
let currentEditingChannelId = null;
document.getElementById('btn-add-channel').addEventListener('click', () => { 
    currentEditingChannelId = null;
    document.getElementById('modal-channel-title').textContent = 'Add New Mapping';
    document.getElementById('form-channel').reset(); 
    document.getElementById('ch-category').value = currentCategoryFilter !== 'all' ? currentCategoryFilter : 'General';
    document.getElementById('ch-dcThreadId').value = '';
    document.getElementById('ch-dcAutoPing').value = '';
    document.getElementById('ch-dcCustomUsername').value = '';
    document.getElementById('ch-dcCustomAvatarUrl').value = '';
    document.getElementById('ch-dcOnlyWithMedia').checked = false;
    document.getElementById('ch-dcStripInvites').checked = true;
    const dcDetails = document.getElementById('dc-advanced-details');
    if (dcDetails) dcDetails.open = false;
    openModal('modal-channel'); 
});

document.getElementById('form-channel').addEventListener('submit', async e => {
    e.preventDefault();
    const payload = { 
        category: document.getElementById('ch-category').value.trim() || 'General',
        name: document.getElementById('ch-name').value, 
        discordId: document.getElementById('ch-discordId').value, 
        tgChatId: document.getElementById('ch-tgChatId').value, 
        botKey: document.getElementById('ch-botKey').value, 
        threadId: document.getElementById('ch-threadId').value || null, 
        dcWebhookUrl: document.getElementById('ch-dcWebhookUrl').value || null,
        dcThreadId: document.getElementById('ch-dcThreadId').value.trim() || null,
        dcAutoPing: document.getElementById('ch-dcAutoPing').value.trim() || null,
        dcCustomUsername: document.getElementById('ch-dcCustomUsername').value.trim() || null,
        dcCustomAvatarUrl: document.getElementById('ch-dcCustomAvatarUrl').value.trim() || null,
        dcOnlyWithMedia: document.getElementById('ch-dcOnlyWithMedia').checked,
        dcStripInvites: document.getElementById('ch-dcStripInvites').checked
    };
    try {
        let url = `${API}/channels`;
        let method = 'POST';
        
        if (currentEditingChannelId) {
            url = `${API}/channels/${currentEditingChannelId}`;
            method = 'PUT';
        }
        
        const r = await fetch(url, { 
            method, 
            headers: { 'Content-Type': 'application/json' }, 
            body: JSON.stringify(payload) 
        });
        
        const data = await r.json();
        if (r.ok) { 
            showToast(currentEditingChannelId ? 'Mapping updated!' : 'Channel added!'); 
            closeModal('modal-channel'); 
            loadChannels(); 
        } else {
            showToast(data.error || 'Failed to save', 'error');
        }
    } catch { 
        showToast('Connection error', 'error'); 
    }
});

// ─── Config (Bots & Tokens) ───────────────────────────────────
let tgState = [], dcState = [];

async function loadConfig() {
    try {
        const d = await fetch(`${API}/config`).then(r => r.json());
        tgState = d.telegramBots || [];
        dcState = d.discordTokens || [];
        document.getElementById('config-watermark').value = d.watermark || '';
        document.getElementById('config-admin').value = d.adminId || '';
        document.getElementById('config-adminBotKey').value = d.adminBotKey || '1';
        document.getElementById('config-healthPort').value = d.healthPort || '3000';
        
        document.getElementById('config-forwardBot').checked = d.forwardBotMessages;
        document.getElementById('config-forwardEdits').checked = d.forwardEdits;
        document.getElementById('config-forwardReactions').checked = d.forwardReactions;
        document.getElementById('config-showAuthor').checked = d.showAuthorName;
        document.getElementById('config-showChannel').checked = d.showChannelName;
        document.getElementById('config-showServer').checked = d.showServerName;
        
        document.getElementById('config-blockedUsers').value = d.blockedUserIds || '';
        document.getElementById('config-blacklistWords').value = d.blacklistWords || '';
        document.getElementById('config-whitelistWords').value = d.whitelistWords || '';
        document.getElementById('config-maxLength').value = d.maxMessageLength || '4000';
        document.getElementById('config-rateLimit').value = d.rateLimitDelay || '200';
        
        document.getElementById('config-tgApiId').value = d.tgApiId || '';
        document.getElementById('config-tgApiHash').value = d.tgApiHash || '';
        document.getElementById('config-tgUserSession').value = d.tgUserSession || '';
        if (d.tgUserbot) renderTgUserbotStatus(d.tgUserbot);
        else refreshTgUserbotStatus();

        // DC to DC Global Settings
        document.getElementById('config-dcReplyQuote').checked = d.dcReplyQuote !== false;
        document.getElementById('config-dcStripInvites').checked = d.dcStripInvites !== false;
        document.getElementById('config-dcOnlyWithMedia').checked = d.dcOnlyWithMedia === true;
        document.getElementById('config-dcCustomName').value = d.dcCustomName || '';
        document.getElementById('config-dcCustomAvatar').value = d.dcCustomAvatar || '';
        document.getElementById('config-dcAutoPing').value = d.dcAutoPing || '';
        
        renderBots(); renderTokens();
        const wm = await fetch(`${API}/watermark`).then(r => r.json());
        document.getElementById('wm-enabled').checked = wm.enabled;
        document.getElementById('wm-size').value = wm.sizePercent;
        document.getElementById('wm-opacity').value = wm.opacity;
        document.getElementById('wm-status').style.display = wm.hasImage ? 'block' : 'none';
        
        if (wm.customPosition) wmPos = wm.customPosition;
        if (wm.blurBoxes) blurBoxes = wm.blurBoxes;
        renderVisualEditor();
    } catch { showToast('Failed to load config', 'error'); }
}

function renderBots() {
    const c = document.getElementById('telegram-bots-container');
    c.innerHTML = '';
    if (!tgState.length) tgState.push({ id: 1, token: '' });
    tgState.forEach((bot, i) => {
        const d = document.createElement('div');
        d.className = 'input-group';
        d.innerHTML = `<div class="id-badge">${bot.id}</div><input type="password" value="${escapeHtml(bot.token || '')}" placeholder="1234567890:AAH..." title="${escapeHtml(bot.preview || '')}" autocomplete="off" class="bot-token-input" data-idx="${i}">${bot.username ? `<span class="account-name-badge" title="${bot.username}">${bot.username}</span>` : ''}<button class="btn-danger btn-remove-bot" data-idx="${i}"><i class='bx bx-x'></i></button>`;
        c.appendChild(d);
    });
    c.querySelectorAll('.btn-remove-bot').forEach(b => b.addEventListener('click', () => { tgState.splice(+b.dataset.idx, 1); renderBots(); }));
    c.querySelectorAll('.bot-token-input').forEach(inp => inp.addEventListener('input', () => { tgState[+inp.dataset.idx].token = inp.value; }));
}

function renderTokens() {
    const c = document.getElementById('discord-tokens-container');
    c.innerHTML = '';
    if (!dcState.length) dcState.push({ token: '', tag: '', status: '', error: '' });
    dcState.forEach((item, i) => {
        const token = typeof item === 'string' ? item : (item.token || '');
        const tag = typeof item === 'object' ? (item.tag || '') : '';
        const status = typeof item === 'object' ? (item.status || '') : '';
        const error = typeof item === 'object' ? (item.error || '') : '';
        
        let badgeHtml = '';
        if (status === 'error') {
            const errText = error || 'Token tidak valid / gagal login';
            const shortErr = errText.length > 24 ? errText.substring(0, 24) + '...' : errText;
            const label = tag ? `${tag} • ${shortErr}` : shortErr;
            badgeHtml = `<span class="account-name-badge badge-danger" title="${escapeHtml(errText)}"><i class='bx bx-error-circle'></i> ${escapeHtml(label)}</span>`;
        } else if (tag) {
            badgeHtml = `<span class="account-name-badge badge-online" title="Online: ${escapeHtml(tag)}"><i class='bx bx-check-circle'></i> ${escapeHtml(tag)}</span>`;
        } else if (status === 'connecting') {
            badgeHtml = `<span class="account-name-badge badge-warning" title="Sedang menghubungkan ke Discord..."><i class='bx bx-loader-alt bx-spin'></i> Menghubungkan...</span>`;
        }

        const d = document.createElement('div');
        d.className = 'input-group';
        d.innerHTML = `<div class="id-badge"><i class='bx bxl-discord'></i></div><input type="password" value="${escapeHtml(token)}" placeholder="Discord Token..." title="${escapeHtml(item.preview || '')}" autocomplete="off" class="dc-token-input" data-idx="${i}">${badgeHtml}<button class="btn-danger btn-remove-token" data-idx="${i}"><i class='bx bx-x'></i></button>`;
        c.appendChild(d);
    });
    c.querySelectorAll('.btn-remove-token').forEach(b => b.addEventListener('click', () => { dcState.splice(+b.dataset.idx, 1); renderTokens(); }));
    c.querySelectorAll('.dc-token-input').forEach(inp => {
        inp.addEventListener('input', () => {
            const val = inp.value;
            if (typeof dcState[+inp.dataset.idx] === 'string') {
                dcState[+inp.dataset.idx] = val;
            } else {
                dcState[+inp.dataset.idx].token = val;
            }
        });
    });
}

document.getElementById('btn-add-bot').addEventListener('click', () => { tgState.push({ id: tgState.length ? Math.max(...tgState.map(b => b.id)) + 1 : 1, token: '' }); renderBots(); });
document.getElementById('btn-add-token').addEventListener('click', () => { dcState.push({ token: '', tag: '' }); renderTokens(); });

document.getElementById('btn-save-config').addEventListener('click', async () => {
    const payload = {
        telegramBots: tgState.filter(b => b.token.trim()), 
        discordTokens: dcState.map(t => typeof t === 'string' ? t.trim() : (t.token || '').trim()).filter(Boolean), 
        watermark: document.getElementById('config-watermark').value, 
        adminId: document.getElementById('config-admin').value,
        adminBotKey: document.getElementById('config-adminBotKey').value,
        healthPort: document.getElementById('config-healthPort').value,
        forwardBotMessages: document.getElementById('config-forwardBot').checked,
        forwardEdits: document.getElementById('config-forwardEdits').checked,
        forwardReactions: document.getElementById('config-forwardReactions').checked,
        showAuthorName: document.getElementById('config-showAuthor').checked,
        showChannelName: document.getElementById('config-showChannel').checked,
        showServerName: document.getElementById('config-showServer').checked,
        blockedUserIds: document.getElementById('config-blockedUsers').value,
        blacklistWords: document.getElementById('config-blacklistWords').value,
        whitelistWords: document.getElementById('config-whitelistWords').value,
        maxMessageLength: document.getElementById('config-maxLength').value,
        rateLimitDelay: document.getElementById('config-rateLimit').value,
        tgApiId: document.getElementById('config-tgApiId').value,
        tgApiHash: document.getElementById('config-tgApiHash').value,
        tgUserSession: document.getElementById('config-tgUserSession').value,
        dcReplyQuote: document.getElementById('config-dcReplyQuote').checked,
        dcStripInvites: document.getElementById('config-dcStripInvites').checked,
        dcOnlyWithMedia: document.getElementById('config-dcOnlyWithMedia').checked,
        dcCustomName: document.getElementById('config-dcCustomName').value,
        dcCustomAvatar: document.getElementById('config-dcCustomAvatar').value,
        dcAutoPing: document.getElementById('config-dcAutoPing').value
    };
    try {
        const r = await fetch(`${API}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (r.ok) {
            showToast('Config saved! Restart bot to apply.');
            refreshTgUserbotStatus();
        }
        else showToast('Save failed', 'error');
    } catch { showToast('Connection error', 'error'); }
});

// ─── Visual Editor Logic ──────────────────────────────────────
let currentVisMode = 'watermark';
let wmPos = { x: 80, y: 80 };
let blurBoxes = [];

const visualContainer = document.getElementById('visual-editor-container');
const sampleImg = document.getElementById('sample-image-preview');
const wmDraggable = document.getElementById('watermark-draggable');
const blurLayer = document.getElementById('blur-layer');
const placeholderText = document.getElementById('visual-editor-placeholder');

document.getElementById('btn-mode-watermark').addEventListener('click', (e) => {
    currentVisMode = 'watermark';
    e.target.classList.add('active');
    document.getElementById('btn-mode-blur').classList.remove('active');
    wmDraggable.style.pointerEvents = 'auto';
    blurLayer.style.pointerEvents = 'none';
});

document.getElementById('btn-mode-blur').addEventListener('click', (e) => {
    currentVisMode = 'blur';
    e.target.classList.add('active');
    document.getElementById('btn-mode-watermark').classList.remove('active');
    wmDraggable.style.pointerEvents = 'none';
    blurLayer.style.pointerEvents = 'auto';
});

document.getElementById('btn-clear-blur').addEventListener('click', () => {
    blurBoxes = [];
    renderVisualEditor();
});

document.getElementById('sample-image-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (file) {
        const url = URL.createObjectURL(file);
        sampleImg.src = url;
        sampleImg.style.display = 'block';
        wmDraggable.style.display = 'block';
        blurLayer.style.display = 'block';
        placeholderText.style.display = 'none';
        
        // Load watermark preview if available
        if(document.getElementById('wm-status').style.display === 'block' && !document.getElementById('watermark-preview-img').src) {
            document.getElementById('watermark-preview-img').src = '/api/watermark/image?' + Date.now();
        }
        
        setTimeout(renderVisualEditor, 100);
    }
});

document.getElementById('wm-file').addEventListener('change', (e) => {
    if (e.target.files[0]) {
        document.getElementById('watermark-preview-img').src = URL.createObjectURL(e.target.files[0]);
    }
});

function renderVisualEditor() {
    if (sampleImg.style.display !== 'block') return;
    
    // Update watermark position and size
    const sizePct = document.getElementById('wm-size').value || 20;
    const opacity = document.getElementById('wm-opacity').value || 0.8;
    wmDraggable.style.width = sizePct + '%';
    wmDraggable.style.opacity = opacity;
    wmDraggable.style.left = wmPos.x + '%';
    wmDraggable.style.top = wmPos.y + '%';
    
    // Render blur boxes
    blurLayer.innerHTML = '';
    blurBoxes.forEach((box, i) => {
        const b = document.createElement('div');
        b.className = 'blur-box';
        b.style.left = box.x + '%';
        b.style.top = box.y + '%';
        b.style.width = box.w + '%';
        b.style.height = box.h + '%';
        
        const rem = document.createElement('div');
        rem.className = 'blur-box-remove';
        rem.innerHTML = '<i class="bx bx-x"></i>';
        rem.onclick = () => { blurBoxes.splice(i, 1); renderVisualEditor(); };
        b.appendChild(rem);
        blurLayer.appendChild(b);
    });
}

// Drag watermark
let isDraggingWm = false;
wmDraggable.addEventListener('mousedown', (e) => {
    if(currentVisMode !== 'watermark') return;
    isDraggingWm = true;
});
window.addEventListener('mousemove', (e) => {
    if(isDraggingWm) {
        const rect = visualContainer.getBoundingClientRect();
        let x = ((e.clientX - rect.left) / rect.width) * 100;
        let y = ((e.clientY - rect.top) / rect.height) * 100;
        x = Math.max(0, Math.min(x, 100 - parseFloat(wmDraggable.style.width)));
        y = Math.max(0, Math.min(y, 100 - (wmDraggable.offsetHeight/rect.height*100)));
        wmPos = { x, y };
        renderVisualEditor();
    }
});
window.addEventListener('mouseup', () => { isDraggingWm = false; });

// Draw blur box
let isDrawingBlur = false;
let startBlurX = 0, startBlurY = 0;
let currentBlurBox = null;

blurLayer.addEventListener('mousedown', (e) => {
    if(currentVisMode !== 'blur') return;
    if(e.target.closest('.blur-box-remove')) return;
    isDrawingBlur = true;
    const rect = blurLayer.getBoundingClientRect();
    startBlurX = ((e.clientX - rect.left) / rect.width) * 100;
    startBlurY = ((e.clientY - rect.top) / rect.height) * 100;
    
    currentBlurBox = document.createElement('div');
    currentBlurBox.className = 'blur-box';
    currentBlurBox.style.left = startBlurX + '%';
    currentBlurBox.style.top = startBlurY + '%';
    currentBlurBox.style.width = '0%';
    currentBlurBox.style.height = '0%';
    blurLayer.appendChild(currentBlurBox);
});

blurLayer.addEventListener('mousemove', (e) => {
    if(isDrawingBlur && currentBlurBox) {
        const rect = blurLayer.getBoundingClientRect();
        let currentX = ((e.clientX - rect.left) / rect.width) * 100;
        let currentY = ((e.clientY - rect.top) / rect.height) * 100;
        
        currentX = Math.max(0, Math.min(currentX, 100));
        currentY = Math.max(0, Math.min(currentY, 100));
        
        const w = Math.abs(currentX - startBlurX);
        const h = Math.abs(currentY - startBlurY);
        const x = Math.min(currentX, startBlurX);
        const y = Math.min(currentY, startBlurY);
        
        currentBlurBox.style.left = x + '%';
        currentBlurBox.style.top = y + '%';
        currentBlurBox.style.width = w + '%';
        currentBlurBox.style.height = h + '%';
    }
});

blurLayer.addEventListener('mouseup', (e) => {
    if(isDrawingBlur && currentBlurBox) {
        isDrawingBlur = false;
        const w = parseFloat(currentBlurBox.style.width);
        const h = parseFloat(currentBlurBox.style.height);
        const x = parseFloat(currentBlurBox.style.left);
        const y = parseFloat(currentBlurBox.style.top);
        
        if(w > 2 && h > 2) { // Only save if big enough
            blurBoxes.push({ x, y, w, h });
        }
        currentBlurBox.remove();
        currentBlurBox = null;
        renderVisualEditor();
    }
});

document.getElementById('wm-size').addEventListener('input', renderVisualEditor);
document.getElementById('wm-opacity').addEventListener('input', renderVisualEditor);

document.getElementById('btn-save-watermark').addEventListener('click', async () => {
    const fd = new FormData();
    fd.append('enabled', document.getElementById('wm-enabled').checked);
    fd.append('sizePercent', document.getElementById('wm-size').value);
    fd.append('opacity', document.getElementById('wm-opacity').value);
    fd.append('customPosition', JSON.stringify(wmPos));
    fd.append('blurBoxes', JSON.stringify(blurBoxes));
    const f = document.getElementById('wm-file');
    if (f.files.length) fd.append('watermarkImage', f.files[0]);
    try {
        const r = await fetch(`${API}/watermark`, { method: 'POST', body: fd });
        if (r.ok) { showToast('Watermark & Blur saved!'); document.getElementById('wm-status').style.display = 'block'; f.value = ''; }
        else showToast('Failed to save', 'error');
    } catch { showToast('Connection error', 'error'); }
});

// ─── Export / Import Mapping & Config ─────────────────────────
document.getElementById('btn-send-mappings-tg')?.addEventListener('click', async () => {
    const btn = document.getElementById('btn-send-mappings-tg');
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i><span>Mengirim...</span>`;
    try {
        const r = await fetch(`${API}/mappings/send-telegram`, { method: 'POST' });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.success) {
            showToast(`File mapping terkirim ke Telegram! (${d.counts?.channels || 0} DC + ${d.counts?.tg2dc || 0} TG→DC)`, 'success');
        } else {
            showToast(d.error || 'Gagal mengirim file mapping ke Telegram', 'error');
        }
    } catch {
        showToast('Connection error', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = origHtml;
    }
});

document.getElementById('btn-export-config').addEventListener('click', async () => {
    try {
        const r = await fetch(`${API}/mappings/export`);
        if (!r.ok) throw new Error('Export gagal');
        const blob = await r.blob();
        const disp = r.headers.get('Content-Disposition') || '';
        const match = disp.match(/filename="([^"]+)"/);
        const filename = match ? match[1] : `mirror-mappings-${Date.now()}.json`;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        showToast(`Mapping exported: ${filename}`);
    } catch { showToast('Export failed', 'error'); }
});

document.getElementById('import-file-input').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        const text = await file.text();
        const data = JSON.parse(text);
        const hasMappings = Array.isArray(data) || Array.isArray(data.channels) || Array.isArray(data.tg2dc) || Array.isArray(data.autolinkRules);
        if (!hasMappings && !data.config) {
            showToast('File JSON tidak berisi mapping / config yang valid', 'error');
            return;
        }
        const parts = [];
        if (data.config) {
            await fetch(`${API}/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data.config) });
            parts.push('config');
        }
        if (hasMappings) {
            const r = await fetch(`${API}/mappings/import`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ mode: 'merge', data }),
            });
            const res = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(res.error || 'Import mapping gagal');
            const s = res.summary || {};
            if (s.channels) parts.push(`${s.channels.added + s.channels.updated} channel DC`);
            if (s.tg2dc) parts.push(`${s.tg2dc.added + s.tg2dc.updated} mapping TG→DC`);
            if (s.autolinkRules) parts.push(`${s.autolinkRules.added + s.autolinkRules.updated} Auto-Link rule`);
        }
        showToast(`Import sukses! (${parts.join(', ')})`, 'success');
        loadConfig();
        loadChannels();
        if (typeof loadTg2dcChannels === 'function') loadTg2dcChannels();
    } catch (err) {
        showToast(err.message || 'Failed to import file', 'error');
    }
    e.target.value = '';
});

// ─── Live Activity Log (SSE) ──────────────────────────────────
const activityFeed = document.getElementById('activity-feed');
const miniFeed = document.getElementById('mini-activity-feed');
const badge = document.getElementById('activity-badge');
let logCount = 0;
let sseConnected = false;

const iconMap = { success: { cls: 'success', icon: 'bx-check-circle' }, error: { cls: 'error', icon: 'bx-error-circle' }, media: { cls: 'media', icon: 'bx-image' }, info: { cls: 'info', icon: 'bx-info-circle' }, warning: { cls: 'warning', icon: 'bx-error' } };

function addLogEntry(evt) {
    if (!evt || typeof evt.message !== 'string' || !evt.message) return;
    const type = evt.type || 'info';
    const ic = iconMap[type] || iconMap.info;
    const ts = evt.time || new Date().toLocaleTimeString('id-ID', { hour12: false });
    const html = `<div class="log-entry"><div class="log-icon ${ic.cls}"><i class='bx ${ic.icon}'></i></div><div class="log-body"><div class="log-msg">${evt.message}</div><div class="log-time">${ts}</div></div></div>`;

    // Main feed
    const empty = activityFeed.querySelector('.activity-empty');
    if (empty) empty.remove();
    activityFeed.insertAdjacentHTML('afterbegin', html);
    while (activityFeed.children.length > 200) activityFeed.removeChild(activityFeed.lastChild);

    // Mini feed
    const mEmpty = miniFeed.querySelector('.activity-empty');
    if (mEmpty) mEmpty.remove();
    miniFeed.insertAdjacentHTML('afterbegin', html.replace('log-entry', 'log-entry'));
    while (miniFeed.children.length > 5) miniFeed.removeChild(miniFeed.lastChild);

    // Badge
    if (!document.getElementById('section-activity').classList.contains('active')) {
        logCount++;
        badge.textContent = logCount > 99 ? '99+' : logCount;
        badge.style.display = 'inline-block';
    }
}

function connectSSE() {
    if (typeof EventSource === 'undefined') { connectPolling(); return; }
    const sseStatus = document.getElementById('sse-status');
    let es;
    function connect() {
        const token = localStorage.getItem('nexus-dashboard-token') || '';
        const url = token ? `${API}/events?key=${encodeURIComponent(token)}` : `${API}/events`;
        es = new EventSource(url);
        es.onopen = () => { sseConnected = true; sseStatus.className = 'sse-status'; };
        es.onmessage = e => {
            try {
                const ev = JSON.parse(e.data);
                if (ev.type === 'tg_userbot_status_updated') {
                    renderTgUserbotStatus(ev.message);
                    window.dispatchEvent(new CustomEvent('nexus-sse', { detail: ev }));
                    return;
                }
                addLogEntry(ev);
                window.dispatchEvent(new CustomEvent('nexus-sse', { detail: ev }));
                if (ev.type === 'channel_health_updated' || ev.type === 'channels_updated') {
                    loadChannels();
                }
            } catch {}
        };
        es.onerror = () => { sseConnected = false; sseStatus.className = 'sse-status disconnected'; es.close(); setTimeout(connect, 5000); };
    }
    connect();
}

function connectPolling() {
    let lastTs = 0;
    setInterval(async () => {
        try {
            const d = await fetch(`${API}/events/poll?since=${lastTs}`).then(r => r.json());
            if (d.events) {
                d.events.forEach(ev => {
                    if (ev.type === 'tg_userbot_status_updated') renderTgUserbotStatus(ev.message);
                    else addLogEntry(ev);
                });
                if (d.events.length) lastTs = Date.now();
            }
        } catch {}
    }, 3000);
}

document.getElementById('btn-clear-log').addEventListener('click', () => {
    activityFeed.innerHTML = '<div class="activity-empty">Log cleared.</div>';
    miniFeed.innerHTML = '<div class="activity-empty">Waiting for activity...</div>';
    logCount = 0; badge.style.display = 'none';
});

// ─── Crop Settings ────────────────────────────────────────────
let cropConfigs = {};        // { [channelId]: { enabled, x, y, w, h } }
let cropChannelNames = {};   // { [channelId]: name } dari channelStore
let cropEditingChannelId = null;

// State crop editor
let cropRect = { x: 0, y: 0, w: 100, h: 100 }; // dalam %
let cropDragging = false;
let cropResizing = null; // handle name: 'nw','ne','sw','se','n','s','w','e'
let cropStartMouse = { x: 0, y: 0 };
let cropStartRect = { x: 0, y: 0, w: 0, h: 0 };
let cropImgLoaded = false;

const cropSectionEl         = document.getElementById('section-crop');
const cropChannelListEl     = document.getElementById('crop-channel-list');
const cropEmptyMsgEl        = document.getElementById('crop-empty-msg');
const cropEditorCard        = document.getElementById('crop-editor-card');
const cropEditingLabel      = document.getElementById('crop-editing-channel-label');
const cropCanvasWrapper     = document.getElementById('crop-canvas-wrapper');
const cropPlaceholder       = document.getElementById('crop-editor-placeholder');
const cropPreviewImg        = document.getElementById('crop-preview-image');
const cropSelectionBox      = document.getElementById('crop-selection-box');
const cropEnabledToggle     = document.getElementById('crop-enabled-toggle');
const cropEnabledLabel      = document.getElementById('crop-enabled-label');

const cropOverlays = {
    top:    document.getElementById('crop-overlay-top'),
    bottom: document.getElementById('crop-overlay-bottom'),
    left:   document.getElementById('crop-overlay-left'),
    right:  document.getElementById('crop-overlay-right'),
};

function updateCropCoordsDisplay() {
    document.getElementById('crop-x-val').textContent = cropRect.x.toFixed(1) + '%';
    document.getElementById('crop-y-val').textContent = cropRect.y.toFixed(1) + '%';
    document.getElementById('crop-w-val').textContent = cropRect.w.toFixed(1) + '%';
    document.getElementById('crop-h-val').textContent = cropRect.h.toFixed(1) + '%';
}

function applySelectionBoxToDOM() {
    if (!cropImgLoaded) return;
    const wrapper = cropCanvasWrapper;
    const W = wrapper.offsetWidth;
    const H = cropPreviewImg.offsetHeight;

    const px = (cropRect.x / 100) * W;
    const py = (cropRect.y / 100) * H;
    const pw = (cropRect.w / 100) * W;
    const ph = (cropRect.h / 100) * H;

    cropSelectionBox.style.left   = px + 'px';
    cropSelectionBox.style.top    = py + 'px';
    cropSelectionBox.style.width  = pw + 'px';
    cropSelectionBox.style.height = ph + 'px';

    // Overlays gelap
    cropOverlays.top.style.cssText    = `top:0; left:0; right:0; height:${py}px;`;
    cropOverlays.bottom.style.cssText = `top:${py+ph}px; left:0; right:0; bottom:0;`;
    cropOverlays.left.style.cssText   = `top:${py}px; left:0; width:${px}px; height:${ph}px;`;
    cropOverlays.right.style.cssText  = `top:${py}px; left:${px+pw}px; right:0; height:${ph}px;`;

    updateCropCoordsDisplay();
}

function clampCropRect() {
    cropRect.x = Math.max(0, Math.min(cropRect.x, 99));
    cropRect.y = Math.max(0, Math.min(cropRect.y, 99));
    cropRect.w = Math.max(1, Math.min(cropRect.w, 100 - cropRect.x));
    cropRect.h = Math.max(1, Math.min(cropRect.h, 100 - cropRect.y));
}

function pxToPercent(px, py, wrapperEl) {
    const W = wrapperEl.offsetWidth;
    const H = cropPreviewImg.offsetHeight;
    return { x: (px / W) * 100, y: (py / H) * 100 };
}

// Mouse events di crop-canvas-wrapper untuk drag selection box (move)
cropSelectionBox.addEventListener('mousedown', (e) => {
    if (e.target.classList.contains('crop-handle')) return;
    cropDragging = true;
    cropStartMouse = { x: e.clientX, y: e.clientY };
    cropStartRect = { ...cropRect };
    e.preventDefault();
});

// Handle drag resize
document.querySelectorAll('.crop-handle').forEach(handle => {
    handle.addEventListener('mousedown', (e) => {
        cropResizing = handle.className.split(' ')[1]; // 'nw','ne',etc
        cropStartMouse = { x: e.clientX, y: e.clientY };
        cropStartRect = { ...cropRect };
        e.preventDefault();
        e.stopPropagation();
    });
});

window.addEventListener('mousemove', (e) => {
    if (!cropImgLoaded) return;
    if (!cropDragging && !cropResizing) return;

    const wrapper = cropCanvasWrapper;
    const W = wrapper.offsetWidth;
    const H = cropPreviewImg.offsetHeight;
    const dx = ((e.clientX - cropStartMouse.x) / W) * 100;
    const dy = ((e.clientY - cropStartMouse.y) / H) * 100;

    if (cropDragging) {
        cropRect.x = cropStartRect.x + dx;
        cropRect.y = cropStartRect.y + dy;
        clampCropRect();
    } else if (cropResizing) {
        const r = cropResizing;
        let { x, y, w, h } = cropStartRect;

        if (r.includes('e')) { w = Math.max(1, w + dx); }
        if (r.includes('s')) { h = Math.max(1, h + dy); }
        if (r.includes('w')) { const newX = Math.min(x + w - 1, x + dx); w = w - (newX - x); x = newX; }
        if (r.includes('n')) { const newY = Math.min(y + h - 1, y + dy); h = h - (newY - y); y = newY; }

        cropRect = { x, y, w, h };
        clampCropRect();
    }

    applySelectionBoxToDOM();
});

window.addEventListener('mouseup', () => {
    cropDragging = false;
    cropResizing = null;
});

// Upload sample image untuk crop preview
document.getElementById('crop-sample-image').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    cropPreviewImg.onload = () => {
        cropImgLoaded = true;
        cropCanvasWrapper.style.display = 'block';
        cropPlaceholder.style.display = 'none';
        applySelectionBoxToDOM();
    };
    cropPreviewImg.src = url;
});

// Toggle enabled
cropEnabledToggle.addEventListener('change', () => {
    cropEnabledLabel.textContent = cropEnabledToggle.checked ? 'Aktif' : 'Nonaktif';
    cropEnabledLabel.style.color = cropEnabledToggle.checked ? 'var(--success-color)' : 'var(--text-secondary)';
});

// Reset crop selection
document.getElementById('btn-reset-crop').addEventListener('click', () => {
    cropRect = { x: 0, y: 0, w: 100, h: 100 };
    applySelectionBoxToDOM();
});

// Tutup editor
document.getElementById('btn-close-crop-editor').addEventListener('click', () => {
    cropEditorCard.style.display = 'none';
    cropEditingChannelId = null;
});

// Resize observer agar overlay tetap sinkron saat window resize
if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => { if (cropImgLoaded) applySelectionBoxToDOM(); });
    ro.observe(cropCanvasWrapper);
}

// ─── Load & Render Crop Configs ───────────────────────────────
async function loadCropConfigs() {
    try {
        const [allCrop, channels] = await Promise.all([
            fetch(`${API}/crop`).then(r => r.json()),
            fetch(`${API}/channels`).then(r => r.json())
        ]);
        cropConfigs = allCrop || {};

        // Buat lookup nama channel dari channelStore
        cropChannelNames = {};
        (channels || []).forEach(ch => { cropChannelNames[ch.discordId] = ch.name; });

        renderCropChannelList();
    } catch {
        showToast('Gagal memuat crop configs', 'error');
    }
}

function renderCropChannelList() {
    // Hapus semua card lama (kecuali empty msg)
    const cards = cropChannelListEl.querySelectorAll('.crop-channel-card');
    cards.forEach(c => c.remove());

    const channelIds = Object.keys(cropConfigs);

    if (!channelIds.length) {
        cropEmptyMsgEl.style.display = 'block';
        return;
    }
    cropEmptyMsgEl.style.display = 'none';

    channelIds.forEach(id => {
        const cfg = cropConfigs[id];
        const name = cropChannelNames[id] || id;

        const card = document.createElement('div');
        card.className = 'crop-channel-card';
        card.dataset.id = id;

        // Mini rect preview
        const previewHTML = `
            <div class="crop-rect-preview">
                <div class="crop-rect-indicator" style="left:${cfg.x}%;top:${cfg.y}%;width:${cfg.w}%;height:${cfg.h}%;"></div>
            </div>`;

        card.innerHTML = `
            <div class="crop-card-header">
                <div class="crop-card-title">
                    <i class='bx bx-crop'></i>
                    ${name}
                </div>
                <span class="crop-status-badge ${cfg.enabled ? 'active' : 'inactive'}">
                    ${cfg.enabled ? '✅ Aktif' : '⏸ Nonaktif'}
                </span>
            </div>
            <div class="crop-channel-id">${id}</div>
            ${previewHTML}
            <div style="font-size:0.78rem;color:var(--text-secondary);margin-bottom:10px;">
                X: ${cfg.x.toFixed(1)}% &nbsp; Y: ${cfg.y.toFixed(1)}% &nbsp; W: ${cfg.w.toFixed(1)}% &nbsp; H: ${cfg.h.toFixed(1)}%
            </div>
            <div class="crop-card-actions">
                <button class="btn-edit-crop" data-id="${id}"><i class='bx bx-edit'></i> Edit</button>
                <button class="btn-delete-crop" data-id="${id}" data-name="${name}"><i class='bx bx-trash'></i> Hapus</button>
            </div>`;

        cropChannelListEl.insertBefore(card, cropEmptyMsgEl);

        card.querySelector('.btn-edit-crop').addEventListener('click', () => openCropEditor(id));
        card.querySelector('.btn-delete-crop').addEventListener('click', () => {
            confirmDelete(name + ' (Crop)', async () => {
                try {
                    await fetch(`${API}/crop/${id}`, { method: 'DELETE' });
                    delete cropConfigs[id];
                    renderCropChannelList();
                    if (cropEditingChannelId === id) {
                        cropEditorCard.style.display = 'none';
                        cropEditingChannelId = null;
                    }
                    showToast('Crop config dihapus');
                } catch { showToast('Gagal menghapus', 'error'); }
            });
        });
    });
}

function openCropEditor(channelId) {
    cropEditingChannelId = channelId;
    const cfg = cropConfigs[channelId] || { enabled: false, x: 0, y: 0, w: 100, h: 100 };
    const name = cropChannelNames[channelId] || channelId;

    cropEditingLabel.textContent = `Channel: ${name} (${channelId})`;
    cropEnabledToggle.checked = cfg.enabled;
    cropEnabledLabel.textContent = cfg.enabled ? 'Aktif' : 'Nonaktif';
    cropEnabledLabel.style.color = cfg.enabled ? 'var(--success-color)' : 'var(--text-secondary)';

    cropRect = { x: cfg.x, y: cfg.y, w: cfg.w, h: cfg.h };

    // Reset image preview
    cropImgLoaded = false;
    cropCanvasWrapper.style.display = 'none';
    cropPlaceholder.style.display = 'flex';
    cropPreviewImg.src = '';
    document.getElementById('crop-sample-image').value = '';

    updateCropCoordsDisplay();
    cropEditorCard.style.display = 'block';
    cropEditorCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Simpan crop
document.getElementById('btn-save-crop').addEventListener('click', async () => {
    if (!cropEditingChannelId) { showToast('Pilih channel dulu', 'warning'); return; }
    clampCropRect();
    try {
        const r = await fetch(`${API}/crop/${cropEditingChannelId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: cropEnabledToggle.checked, ...cropRect })
        });
        if (r.ok) {
            const d = await r.json();
            cropConfigs[cropEditingChannelId] = d.config;
            renderCropChannelList();
            showToast('Crop settings disimpan! ✂️');
        } else showToast('Gagal menyimpan', 'error');
    } catch { showToast('Connection error', 'error'); }
});

// Hapus dari editor
document.getElementById('btn-delete-crop-config').addEventListener('click', async () => {
    if (!cropEditingChannelId) return;
    const name = cropChannelNames[cropEditingChannelId] || cropEditingChannelId;
    confirmDelete(name + ' (Crop)', async () => {
        try {
            await fetch(`${API}/crop/${cropEditingChannelId}`, { method: 'DELETE' });
            delete cropConfigs[cropEditingChannelId];
            renderCropChannelList();
            cropEditorCard.style.display = 'none';
            cropEditingChannelId = null;
            showToast('Crop config dihapus');
        } catch { showToast('Gagal menghapus', 'error'); }
    });
});

// Tombol Add Crop Channel
document.getElementById('btn-add-crop-channel').addEventListener('click', () => {
    document.getElementById('crop-new-channel-id').value = '';
    document.getElementById('crop-new-channel-name').value = '';
    openModal('modal-add-crop');
});

document.getElementById('btn-confirm-add-crop').addEventListener('click', () => {
    const channelId = document.getElementById('crop-new-channel-id').value.trim();
    const channelName = document.getElementById('crop-new-channel-name').value.trim();
    if (!channelId || !/^\d+$/.test(channelId)) {
        showToast('Masukkan Discord Channel ID yang valid (angka)', 'warning');
        return;
    }
    closeModal('modal-add-crop');

    // Simpan nama custom jika ada
    if (channelName) cropChannelNames[channelId] = channelName;

    // Jika belum ada config, buat default
    if (!cropConfigs[channelId]) {
        cropConfigs[channelId] = { enabled: false, x: 0, y: 0, w: 100, h: 100 };
    }
    renderCropChannelList();
    openCropEditor(channelId);
});

// ─── Nav hook: load crop saat section crop dibuka ─────────────
// (tambahkan ke navLinks listener yang sudah ada)
document.querySelectorAll('.nav-links a').forEach(link => {
    if (link.getAttribute('data-target') === 'crop') {
        link.addEventListener('click', () => loadCropConfigs());
    }
});

// ─── Smart Blur Settings (Multi-Template Upgrade) ──────────────
let blurConfigs = {};
let blurEditingChannelId = null;
let currentTemplates = []; 
let editingTemplateIndex = -1; // -1 means none, 0+ means index in currentTemplates
let isDrawingBlurBox = false;
let blurStartPos = { x: 0, y: 0 };
let blurActiveBox = null;

const blurSectionEl         = document.getElementById('section-blur');
const blurChannelListEl     = document.getElementById('blur-channel-list');
const blurEmptyMsgEl        = document.getElementById('blur-empty-msg');
const blurEditorCard        = document.getElementById('blur-editor-card');
const blurEditingLabel      = document.getElementById('blur-editing-channel-label');
const blurTemplatesListEl   = document.getElementById('blur-templates-list');
const blurTemplateEditorArea = document.getElementById('blur-template-editor-area');
const blurCanvasWrapper     = document.getElementById('blur-canvas-wrapper');
const blurPlaceholder       = document.getElementById('blur-editor-placeholder');
const blurPreviewImg        = document.getElementById('blur-preview-image');
const blurDrawLayer         = document.getElementById('blur-draw-layer');
const blurEnabledToggle     = document.getElementById('blur-enabled-toggle');
const blurEnabledLabel      = document.getElementById('blur-enabled-label');
const blurBoxesConfigList   = document.getElementById('blur-boxes-config-list');
const blurTemplateNameInp   = document.getElementById('blur-template-name');
const blurRatioInfo         = document.getElementById('blur-template-ratio-info');

async function loadBlurConfigs() {
    try {
        const [allBlur, channels] = await Promise.all([
            fetch(`${API}/blur`).then(r => r.json()),
            fetch(`${API}/channels`).then(r => r.json())
        ]);
        blurConfigs = allBlur || {};
        const channelNames = {};
        (channels || []).forEach(ch => { channelNames[ch.discordId] = ch.name; });
        renderBlurChannelList(channelNames);
    } catch {
        showToast('Gagal memuat blur configs', 'error');
    }
}

function renderBlurChannelList(channelNames) {
    const cards = blurChannelListEl.querySelectorAll('.crop-channel-card');
    cards.forEach(c => c.remove());

    const ids = Object.keys(blurConfigs);
    if (!ids.length) {
        blurEmptyMsgEl.style.display = 'block';
        return;
    }
    blurEmptyMsgEl.style.display = 'none';

    ids.filter(id => id !== 'GLOBAL').forEach(id => {
        const cfg = blurConfigs[id];
        const name = channelNames[id] || id;

        const card = document.createElement('div');
        card.className = 'crop-channel-card';
        card.innerHTML = `
            <div class="crop-card-header">
                <div class="crop-card-title"><i class='bx bx-droplet'></i> ${name}</div>
                <span class="crop-status-badge ${cfg.enabled ? 'active' : 'inactive'}">
                    ${cfg.enabled ? '✅ Aktif' : '⏸ Nonaktif'}
                </span>
            </div>
            <div class="crop-channel-id">${id}</div>
            <div style="font-size:0.78rem;color:var(--text-secondary);margin-top:10px;">
                ${cfg.templates ? cfg.templates.length : 0} smart blur templates defined.
            </div>
            <div class="crop-card-actions">
                <button class="btn-edit-blur" data-id="${id}"><i class='bx bx-edit'></i> Manage</button>
                <button class="btn-delete-blur" data-id="${id}" data-name="${name}"><i class='bx bx-trash'></i></button>
            </div>`;
        
        blurChannelListEl.insertBefore(card, blurEmptyMsgEl);
        card.querySelector('.btn-edit-blur').addEventListener('click', () => openBlurEditor(id, name));
        card.querySelector('.btn-delete-blur').addEventListener('click', () => deleteBlurConfig(id, name));
    });
}

function openBlurEditor(id, name) {
    blurEditingChannelId = id;
    const cfg = blurConfigs[id] || { enabled: false, templates: [] };
    currentTemplates = JSON.parse(JSON.stringify(cfg.templates || []));
    
    blurEditingLabel.textContent = `Channel: ${name} (${id})`;
    blurEnabledToggle.checked = cfg.enabled;
    blurEnabledLabel.textContent = cfg.enabled ? 'Aktif' : 'Nonaktif';
    
    editingTemplateIndex = -1;
    blurTemplateEditorArea.style.display = 'none';
    
    renderBlurTemplatesList();
    
    blurEditorCard.style.display = 'block';
    blurEditorCard.scrollIntoView({ behavior: 'smooth' });
}

function renderBlurTemplatesList() {
    blurTemplatesListEl.innerHTML = '';
    if (currentTemplates.length === 0) {
        blurTemplatesListEl.innerHTML = '<p style="font-size:0.85rem; color:var(--text-secondary); grid-column: 1/-1;">No templates yet. Click "New Template" to start.</p>';
    }
    
    currentTemplates.forEach((tpl, i) => {
        const card = document.createElement('div');
        card.className = 'glass-card blur-template-card';
        card.style.padding = '12px';
        card.style.background = editingTemplateIndex === i ? 'rgba(59, 130, 246, 0.1)' : 'rgba(255,255,255,0.03)';
        card.style.border = editingTemplateIndex === i ? '1px solid var(--primary-color)' : '1px solid rgba(255,255,255,0.05)';
        card.style.cursor = 'pointer';
        
        card.innerHTML = `
            <div style="font-weight:bold; font-size:0.9rem; margin-bottom:5px;">${tpl.name || 'Untitled Template'}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary);">Ratio: ${tpl.aspectRatio ? tpl.aspectRatio.toFixed(2) : '0.00'}</div>
            <div style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:10px;">Boxes: ${tpl.boxes.length}</div>
            <div style="display:flex; gap:8px;">
                <button class="btn-primary btn-sm btn-edit-tpl" style="flex:1;">Edit</button>
                <button class="btn-danger-soft btn-sm btn-del-tpl"><i class='bx bx-trash'></i></button>
            </div>
        `;
        
        blurTemplatesListEl.appendChild(card);
        
        card.querySelector('.btn-edit-tpl').addEventListener('click', (e) => {
            e.stopPropagation();
            editTemplate(i);
        });
        
        card.querySelector('.btn-del-tpl').addEventListener('click', (e) => {
            e.stopPropagation();
            currentTemplates.splice(i, 1);
            if (editingTemplateIndex === i) {
                editingTemplateIndex = -1;
                blurTemplateEditorArea.style.display = 'none';
            }
            renderBlurTemplatesList();
            saveAllBlurSettings();
        });
    });
}

function editTemplate(index) {
    editingTemplateIndex = index;
    const tpl = currentTemplates[index];
    
    blurTemplateNameInp.value = tpl.name || '';
    blurRatioInfo.textContent = `Ratio: ${tpl.aspectRatio ? tpl.aspectRatio.toFixed(2) : '0.00'}`;
    
    // Reset canvas
    blurCanvasWrapper.style.display = 'none';
    blurPlaceholder.style.display = 'flex';
    blurPreviewImg.src = '';
    document.getElementById('blur-sample-image').value = '';
    
    renderBlurBoxesPreview();
    renderBlurBoxesConfigList();
    
    blurTemplateEditorArea.style.display = 'block';
    renderBlurTemplatesList();
}

function renderBlurBoxesPreview() {
    const old = blurDrawLayer.querySelectorAll('.blur-box-preview');
    old.forEach(o => o.remove());
    
    if (editingTemplateIndex < 0) return;
    const boxes = currentTemplates[editingTemplateIndex].boxes || [];
    
    boxes.forEach((box, i) => {
        const div = document.createElement('div');
        div.className = 'blur-box-preview';
        
        if (box.mode === 'pixel' && blurPreviewImg.naturalWidth > 0) {
            const nw = blurPreviewImg.naturalWidth;
            const nh = blurPreviewImg.naturalHeight;
            let leftPct = 0;
            let topPct = 0;
            const widthPct = (box.w / nw) * 100;
            const heightPct = (box.h / nh) * 100;

            if (box.anchor === 'top-left') {
                leftPct = (box.x / nw) * 100;
                topPct = (box.y / nh) * 100;
            } else if (box.anchor === 'top-right') {
                leftPct = ((nw - box.w - box.x) / nw) * 100;
                topPct = (box.y / nh) * 100;
            } else if (box.anchor === 'bottom-left') {
                leftPct = (box.x / nw) * 100;
                topPct = ((nh - box.h - box.y) / nh) * 100;
            } else if (box.anchor === 'bottom-right') {
                leftPct = ((nw - box.w - box.x) / nw) * 100;
                topPct = ((nh - box.h - box.y) / nh) * 100;
            }

            div.style.left = leftPct + '%';
            div.style.top = topPct + '%';
            div.style.width = widthPct + '%';
            div.style.height = heightPct + '%';
            div.style.borderStyle = 'dashed';
            div.style.borderColor = '#00ff00'; // distinct color for pixel boxes
        } else {
            div.style.left = box.x + '%';
            div.style.top = box.y + '%';
            div.style.width = box.w + '%';
            div.style.height = box.h + '%';
        }
        
        div.innerHTML = `<span class="box-index">${i+1}</span>`;
        blurDrawLayer.appendChild(div);
    });
}

function renderBlurBoxesConfigList() {
    blurBoxesConfigList.innerHTML = '';
    if (editingTemplateIndex < 0) return;
    const boxes = currentTemplates[editingTemplateIndex].boxes || [];
    
    if (boxes.length === 0) {
        blurBoxesConfigList.innerHTML = '<p style="font-size:0.85rem; color:var(--text-secondary);">No blur areas for this template. Draw on the image.</p>';
        return;
    }
    
    boxes.forEach((box, i) => {
        const item = document.createElement('div');
        item.className = 'blur-config-item';
        item.style.display = 'flex';
        item.style.alignItems = 'center';
        item.style.gap = '10px';
        item.style.padding = '8px';
        item.style.background = 'rgba(255,255,255,0.02)';
        item.style.borderRadius = '8px';
        
        item.innerHTML = `
            <div style="font-weight:bold; min-width:20px;">#${i+1}</div>
            <div style="flex:1; display:flex; gap:8px; align-items:center;">
                <label style="font-size:0.7rem;">Anchor:</label>
                <select class="blur-anchor-select" style="font-size:0.75rem; background:var(--bg-secondary); color:var(--text-main); border:1px solid var(--border-color); border-radius:4px;">
                    <option value="top-left" ${box.anchor === 'top-left' ? 'selected' : ''}>TL</option>
                    <option value="top-right" ${box.anchor === 'top-right' ? 'selected' : ''}>TR</option>
                    <option value="bottom-left" ${box.anchor === 'bottom-left' ? 'selected' : ''}>BL</option>
                    <option value="bottom-right" ${box.anchor === 'bottom-right' ? 'selected' : ''}>BR</option>
                </select>
            </div>
            <button class="btn-danger-soft btn-sm remove-blur-box"><i class='bx bx-trash'></i></button>
        `;
        
        blurBoxesConfigList.appendChild(item);
        
        item.querySelector('.blur-anchor-select').addEventListener('change', (e) => {
            currentTemplates[editingTemplateIndex].boxes[i].anchor = e.target.value;
        });
        
        item.querySelector('.remove-blur-box').addEventListener('click', () => {
            currentTemplates[editingTemplateIndex].boxes.splice(i, 1);
            renderBlurBoxesPreview();
            renderBlurBoxesConfigList();
        });
    });
}

// Global drawing logic (shared)
blurDrawLayer.addEventListener('mousedown', (e) => {
    if (!blurPreviewImg.src || editingTemplateIndex < 0) return;
    isDrawingBlurBox = true;
    const rect = blurDrawLayer.getBoundingClientRect();
    blurStartPos = {
        x: ((e.clientX - rect.left) / rect.width) * 100,
        y: ((e.clientY - rect.top) / rect.height) * 100
    };
    
    blurActiveBox = document.createElement('div');
    blurActiveBox.className = 'blur-box-preview active-drawing';
    blurActiveBox.style.left = blurStartPos.x + '%';
    blurActiveBox.style.top = blurStartPos.y + '%';
    blurDrawLayer.appendChild(blurActiveBox);
});

window.addEventListener('mousemove', (e) => {
    if (!isDrawingBlurBox || !blurActiveBox) return;
    const rect = blurDrawLayer.getBoundingClientRect();
    let curX = ((e.clientX - rect.left) / rect.width) * 100;
    let curY = ((e.clientY - rect.top) / rect.height) * 100;
    
    curX = Math.max(0, Math.min(curX, 100));
    curY = Math.max(0, Math.min(curY, 100));
    
    const x = Math.min(blurStartPos.x, curX);
    const y = Math.min(blurStartPos.y, curY);
    const w = Math.abs(curX - blurStartPos.x);
    const h = Math.abs(curY - blurStartPos.y);
    
    blurActiveBox.style.left = x + '%';
    blurActiveBox.style.top = y + '%';
    blurActiveBox.style.width = w + '%';
    blurActiveBox.style.height = h + '%';
});

window.addEventListener('mouseup', () => {
    if (isDrawingBlurBox && blurActiveBox) {
        const x = parseFloat(blurActiveBox.style.left);
        const y = parseFloat(blurActiveBox.style.top);
        const w = parseFloat(blurActiveBox.style.width);
        const h = parseFloat(blurActiveBox.style.height);
        
        if (w > 1 && h > 1 && editingTemplateIndex >= 0) {
            if (!currentTemplates[editingTemplateIndex].boxes) currentTemplates[editingTemplateIndex].boxes = [];
            currentTemplates[editingTemplateIndex].boxes.push({ x, y, w, h, anchor: 'top-left', action: 'blur' });
        }
        blurActiveBox.remove();
        blurActiveBox = null;
        isDrawingBlurBox = false;
        renderBlurBoxesPreview();
        renderBlurBoxesConfigList();
    }
});

// Event Listeners
document.getElementById('btn-add-blur-template').addEventListener('click', () => {
    const name = prompt('Template Name (e.g. Landscape / Portrait):') || 'New Template';
    currentTemplates.push({ id: Date.now(), name, aspectRatio: 1, boxes: [] });
    editTemplate(currentTemplates.length - 1);
});

document.getElementById('blur-template-name').addEventListener('input', (e) => {
    if (editingTemplateIndex >= 0) {
        currentTemplates[editingTemplateIndex].name = e.target.value;
        renderBlurTemplatesList();
    }
});

document.getElementById('blur-sample-image').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file || editingTemplateIndex < 0) return;
    const url = URL.createObjectURL(file);
    blurPreviewImg.onload = () => {
        const ratio = blurPreviewImg.naturalWidth / blurPreviewImg.naturalHeight;
        currentTemplates[editingTemplateIndex].aspectRatio = ratio;
        blurRatioInfo.textContent = `Ratio: ${ratio.toFixed(2)}`;
        blurCanvasWrapper.style.display = 'block';
        blurPlaceholder.style.display = 'none';
        renderBlurBoxesPreview();
        renderBlurTemplatesList();
    };
    blurPreviewImg.src = url;
});

async function saveAllBlurSettings() {
    if (!blurEditingChannelId) return;
    try {
        await fetch(`${API}/blur/${blurEditingChannelId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ 
                enabled: blurEnabledToggle.checked, 
                templates: currentTemplates 
            })
        });
        loadBlurConfigs();
    } catch (err) { console.error(err); }
}

document.getElementById('btn-save-blur').addEventListener('click', async () => {
    await saveAllBlurSettings();
    showToast('Template saved and synced!');
    blurTemplateEditorArea.style.display = 'none';
    editingTemplateIndex = -1;
    renderBlurTemplatesList();
});

blurEnabledToggle.addEventListener('change', () => {
    blurEnabledLabel.textContent = blurEnabledToggle.checked ? 'Aktif' : 'Nonaktif';
    saveAllBlurSettings();
});

document.getElementById('btn-blur-clear-all').addEventListener('click', () => {
    if (editingTemplateIndex >= 0) {
        currentTemplates[editingTemplateIndex].boxes = [];
        renderBlurBoxesPreview();
        renderBlurBoxesConfigList();
    }
});

document.getElementById('btn-close-blur-editor').addEventListener('click', () => {
    blurEditorCard.style.display = 'none';
    blurEditingChannelId = null;
});

document.getElementById('btn-add-blur-channel').addEventListener('click', () => {
    document.getElementById('blur-new-channel-id').value = '';
    document.getElementById('blur-new-channel-name').value = '';
    openModal('modal-add-blur');
});

document.getElementById('btn-confirm-add-blur').addEventListener('click', () => {
    const id = document.getElementById('blur-new-channel-id').value.trim();
    const name = document.getElementById('blur-new-channel-name').value.trim();
    if (!id || !/^\d+$/.test(id)) { showToast('Invalid ID', 'warning'); return; }
    closeModal('modal-add-blur');
    openBlurEditor(id, name);
});

async function deleteBlurConfig(id, name) {
    confirmDelete(name + ' (Blur)', async () => {
        try {
            await fetch(`${API}/blur/${id}`, { method: 'DELETE' });
            loadBlurConfigs();
            if (blurEditingChannelId === id) blurEditorCard.style.display = 'none';
            showToast('Blur config dihapus');
        } catch { showToast('Gagal menghapus', 'error'); }
    });
}

// Global blur manager button
document.getElementById('btn-manage-global-blur').addEventListener('click', () => {
    openBlurEditor('GLOBAL', 'GLOBAL (Semua Channel)');
});

// ─── Nav hook: load blur + powerblur settings when section opens ──
document.querySelectorAll('.nav-links a').forEach(link => {
    if (link.getAttribute('data-target') === 'blur') {
        link.addEventListener('click', () => {
            loadBlurConfigs();
            loadOcrSettings();
            loadMatchSettings();
        });
    }
});

// ======================================================================
//  POWERBLUR — Fixed Pixel Mode (mode switcher in template editor)
// ======================================================================
let currentBoxMode   = 'percent'; // 'percent' or 'pixel'
let selectedAnchor   = 'bottom-right';
// Mode switcher
document.getElementById('mode-btn-percent').addEventListener('click', () => setBoxMode('percent'));
document.getElementById('mode-btn-pixel').addEventListener('click',   () => setBoxMode('pixel'));

function setBoxMode(mode) {
    currentBoxMode = mode;
    document.getElementById('mode-btn-percent').classList.toggle('active', mode === 'percent');
    document.getElementById('mode-btn-pixel').classList.toggle('active',   mode === 'pixel');
    document.getElementById('pixel-mode-inputs').style.display = mode === 'pixel' ? 'block' : 'none';
    // Update draw-layer hint & cursor
    const drawLayer   = document.getElementById('blur-draw-layer');
    const hintEl      = document.getElementById('blur-toolbar-hint');
    const canvasWrapper = document.getElementById('blur-canvas-wrapper');
    if (mode === 'pixel') {
        drawLayer.style.pointerEvents = 'none';
        drawLayer.style.cursor = 'default';
        canvasWrapper.style.cursor = 'default';
        if (hintEl) hintEl.textContent = 'Pixel Mode aktif. Isi nilai di atas lalu klik "Add Fixed Pixel Blur Box".';
    } else {
        drawLayer.style.pointerEvents = 'auto';
        drawLayer.style.cursor = 'crosshair';
        canvasWrapper.style.cursor = 'crosshair';
        if (hintEl) hintEl.textContent = 'Klik dan seret pada gambar untuk menggambar area blur.';
    }
}

// Anchor buttons
document.querySelectorAll('.anchor-btn').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.anchor-btn').forEach(b => b.classList.remove('active-anchor'));
        btn.classList.add('active-anchor');
        selectedAnchor = btn.dataset.anchor;
    });
});

// Add pixel box
document.getElementById('btn-add-pixel-box').addEventListener('click', () => {
    if (editingTemplateIndex < 0) { showToast('Pilih template dulu', 'warning'); return; }
    const w  = parseInt(document.getElementById('px-width').value)   || 200;
    const h  = parseInt(document.getElementById('px-height').value)  || 50;
    const ox = parseInt(document.getElementById('px-offset-x').value) || 10;
    const oy = parseInt(document.getElementById('px-offset-y').value) || 10;

    const box = { x: ox, y: oy, w, h, anchor: selectedAnchor, mode: 'pixel', action: 'blur' };
    if (!currentTemplates[editingTemplateIndex].boxes) currentTemplates[editingTemplateIndex].boxes = [];
    currentTemplates[editingTemplateIndex].boxes.push(box);

    renderBlurBoxesPreview();
    renderBlurBoxesConfigList();
    showToast(`✅ Pixel box ditambahkan: ${w}×${h}px @ ${selectedAnchor}`, 'success');
});

// Redefine renderBlurBoxesConfigList to support 'pixel' mode display:
function renderBlurBoxesConfigList() {
    blurBoxesConfigList.innerHTML = '';
    if (editingTemplateIndex < 0) return;
    const boxes = currentTemplates[editingTemplateIndex].boxes || [];

    if (boxes.length === 0) {
        blurBoxesConfigList.innerHTML = '<p style="font-size:0.85rem; color:var(--text-secondary);">No blur areas for this template. Draw on the image or use Pixel Mode above.</p>';
        return;
    }

    boxes.forEach((box, i) => {
        const isPixel = box.mode === 'pixel';
        const item = document.createElement('div');
        item.style.cssText = 'display:flex; align-items:center; gap:10px; padding:10px; background:rgba(255,255,255,0.02); border-radius:8px; border:1px solid rgba(255,255,255,0.05);';

        item.innerHTML = `
            <div style="font-weight:bold; min-width:22px; color:var(--primary-color);">#${i+1}</div>
            <div style="flex:1; display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                ${isPixel
                    ? `<span class="pixel-box-badge">📸 PIXEL</span>
                       <span style="font-size:0.78rem; color:var(--text-secondary);">${box.w}×${box.h}px @ offset(${box.x},${box.y}) — <b>${box.anchor}</b></span>`
                    : `<label style="font-size:0.7rem;">Anchor:</label>
                       <select class="blur-anchor-select" style="font-size:0.75rem; background:var(--bg-secondary,#1e293b); color:var(--text-main,#f8fafc); border:1px solid var(--border-color); border-radius:4px; padding:2px 6px;">
                           <option value="top-left"     ${box.anchor==='top-left'    ?'selected':''}>TL</option>
                           <option value="top-right"    ${box.anchor==='top-right'   ?'selected':''}>TR</option>
                           <option value="bottom-left"  ${box.anchor==='bottom-left' ?'selected':''}>BL</option>
                           <option value="bottom-right" ${box.anchor==='bottom-right'?'selected':''}>BR</option>
                       </select>
                       <span style="font-size:0.72rem; color:var(--text-secondary);">${box.x.toFixed(1)}%,${box.y.toFixed(1)}% — ${box.w.toFixed(1)}×${box.h.toFixed(1)}%</span>`
                }
                <label style="font-size:0.7rem; margin-left:10px;">Action:</label>
                <select class="blur-action-select" style="font-size:0.75rem; background:var(--bg-secondary,#1e293b); color:var(--text-main,#f8fafc); border:1px solid var(--border-color); border-radius:4px; padding:2px 6px;">
                    <option value="blur"       ${!box.action || box.action==='blur'      ?'selected':''}>Blur Langsung</option>
                    <option value="ai-redraw"  ${box.action==='ai-redraw'                ?'selected':''}>AI Redraw</option>
                    <option value="scan-ocr"   ${box.action==='scan-ocr'                 ?'selected':''}>Scan Teks (OCR) Di Sini</option>
                    <option value="scan-match" ${box.action==='scan-match'               ?'selected':''}>Scan Logo Di Sini</option>
                </select>
            </div>
            <button class="remove-blur-box btn-danger-soft btn-sm"><i class='bx bx-trash'></i></button>
        `;

        blurBoxesConfigList.appendChild(item);

        item.querySelector('.blur-action-select').addEventListener('change', (e) => {
            currentTemplates[editingTemplateIndex].boxes[i].action = e.target.value;
        });

        if (!isPixel) {
            item.querySelector('.blur-anchor-select').addEventListener('change', (e) => {
                currentTemplates[editingTemplateIndex].boxes[i].anchor = e.target.value;
            });
        }
        item.querySelector('.remove-blur-box').addEventListener('click', () => {
            currentTemplates[editingTemplateIndex].boxes.splice(i, 1);
            renderBlurBoxesPreview();
            renderBlurBoxesConfigList();
        });
    });
}


// ======================================================================
//  POWERBLUR — OCR Text Detection Settings (1-Click Instant Toggle)
// ======================================================================
function updateAiQuickToggle(isEnabled) {
    const btn = document.getElementById('btn-topbar-ai-toggle');
    const icon = document.getElementById('topbar-ai-icon');
    const text = document.getElementById('topbar-ai-text');
    if (!btn) return;
    if (isEnabled) {
        btn.className = 'btn-ai-pill on';
        if (icon) icon.className = 'bx bx-bot';
        if (text) text.textContent = '🤖 AI Cleaner (ON)';
        btn.title = 'AI Aktif: Klik untuk beralih ke Mode Cepat (Forward instan tanpa AI)';
    } else {
        btn.className = 'btn-ai-pill off';
        if (icon) icon.className = 'bx bx-bolt-circle';
        if (text) text.textContent = '⚡ Mode Cepat (AI OFF)';
        btn.title = 'Mode Cepat Aktif: Klik untuk menyalakan AI Cleaner';
    }
}

async function toggleAiQuick(newState) {
    updateAiQuickToggle(newState);
    const toggleEl = document.getElementById('ocr-enabled-toggle');
    if (toggleEl) toggleEl.checked = newState;

    try {
        const r = await fetch(`${API}/blur/settings/ocr`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: newState })
        });
        if (r.ok) {
            const d = await r.json();
            updateOcrStatusBadge(d.settings);
            updateAiQuickToggle(d.settings.enabled);
            if (d.settings.enabled) {
                showToast('🤖 AI Watermark Scanner DIAKTIFKAN! Teks watermark akan dibersihkan.', 'info');
            } else {
                showToast('⚡ Mode Cepat AKTIF! AI dimatikan. Forward media INSTAN & super cepat!', 'success');
            }
        } else {
            showToast('Gagal mengubah status AI', 'error');
            loadOcrSettings();
        }
    } catch {
        showToast('Connection error', 'error');
        loadOcrSettings();
    }
}

async function loadOcrSettings() {
    try {
        const d = await fetch(`${API}/blur/settings/ocr`).then(r => r.json());
        const isEnabled = !!d.enabled;
        const toggleEl = document.getElementById('ocr-enabled-toggle');
        if (toggleEl) toggleEl.checked = isEnabled;
        updateAiQuickToggle(isEnabled);
        const kwEl = document.getElementById('ocr-keywords');
        if (kwEl) kwEl.value = (d.keywords || []).join('\n');
        const padEl = document.getElementById('ocr-padding');
        if (padEl) padEl.value = d.blurPadding || 20;
        const padValEl = document.getElementById('ocr-padding-val');
        if (padValEl) padValEl.textContent = d.blurPadding || 20;
        const actEl = document.getElementById('ocr-action');
        if (actEl) actEl.value = d.action || 'blur';
        updateOcrStatusBadge(d);
    } catch (e) {
        const badgeEl = document.getElementById('ocr-status-badge');
        if (badgeEl) badgeEl.textContent = '⚠️ Gagal load OCR settings';
    }
}

function updateOcrStatusBadge(d) {
    const el  = document.getElementById('ocr-status-badge');
    if (!el) return;
    const kws = (d.keywords || []).length;
    if (d.enabled) {
        el.innerHTML = `<span style="color:#10b981;">● Aktif</span> — ${kws} keyword(s) terdaftar`;
    } else {
        el.innerHTML = `<span style="color:#94a3b8;">● Nonaktif (Mode Cepat)</span> — ${kws} keyword(s) terdaftar`;
    }
}

// 1-Click Instant Toggle pada Topbar
document.getElementById('btn-topbar-ai-toggle')?.addEventListener('click', () => {
    const toggleEl = document.getElementById('ocr-enabled-toggle');
    const currentState = toggleEl ? toggleEl.checked : false;
    toggleAiQuick(!currentState);
});

// 1-Click Instant Toggle pada Switch di halaman Smart Blur
document.getElementById('ocr-enabled-toggle')?.addEventListener('change', (e) => {
    toggleAiQuick(e.target.checked);
});

document.getElementById('ocr-padding')?.addEventListener('input', (e) => {
    document.getElementById('ocr-padding-val').textContent = e.target.value;
});

document.getElementById('btn-save-ocr')?.addEventListener('click', async () => {
    const enabled    = document.getElementById('ocr-enabled-toggle').checked;
    const rawKw      = document.getElementById('ocr-keywords').value;
    const keywords   = rawKw.split('\n').map(s => s.trim()).filter(Boolean);
    const blurPadding = parseInt(document.getElementById('ocr-padding').value) || 20;
    const action      = document.getElementById('ocr-action').value || 'blur';

    try {
        const r = await fetch(`${API}/blur/settings/ocr`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled, keywords, blurPadding, action })
        });
        if (r.ok) {
            const d = await r.json();
            updateOcrStatusBadge(d.settings);
            updateAiQuickToggle(d.settings.enabled);
            showToast(`✅ OCR Settings disimpan! ${keywords.length} keywords aktif.`, 'success');
        } else showToast('Gagal menyimpan OCR settings', 'error');
    } catch { showToast('Connection error', 'error'); }
});

document.getElementById('btn-ocr-preset-trading')?.addEventListener('click', () => {
    const textarea = document.getElementById('ocr-keywords');
    const existing = textarea.value.split('\n').map(s => s.trim()).filter(Boolean);
    const presets = [
        'tradingview',
        'created with',
        'mirror',
        'ori',
        '/08\\d{2,4}[-\\s]?\\d{3,5}[-\\s]?\\d{3,5}/',
        '/wa\\s*:\\s*[\\d\\s]+/i',
        '/@\\w{3,20}/i',
        'dsc.gg/actcrypto'
    ];
    const combined = Array.from(new Set([...existing, ...presets]));
    textarea.value = combined.join('\n');
    showToast('⚡ Preset TradingView & WA ditambahkan ke list!', 'info');
});


// ======================================================================
//  POWERBLUR — Logo Template Matching Settings
// ======================================================================
async function loadMatchSettings() {
    try {
        const [settings, files] = await Promise.all([
            fetch(`${API}/blur/settings/match`).then(r => r.json()),
            fetch(`${API}/blur/templates/source`).then(r => r.json()),
        ]);
        document.getElementById('match-enabled-toggle').checked = !!settings.enabled;
        const thresh = Math.round((settings.threshold || 0.80) * 100);
        document.getElementById('match-threshold').value     = thresh;
        document.getElementById('match-threshold-val').textContent = (thresh / 100).toFixed(2);
        document.getElementById('match-strength').value      = settings.blurStrength || 50;
        document.getElementById('match-strength-val').textContent  = settings.blurStrength || 50;
        if (settings.action) {
            document.getElementById('match-action').value = settings.action;
        } else {
            document.getElementById('match-action').value = 'blur';
        }
        renderSourceTemplates(files);
        updateMatchStatusBadge(settings, files.length);
    } catch (e) {
        document.getElementById('match-status-badge').textContent = '⚠️ Gagal load match settings';
    }
}

function updateMatchStatusBadge(s, fileCount) {
    const el = document.getElementById('match-status-badge');
    if (s.enabled) {
        el.innerHTML = `<span style="color:#10b981;">● Aktif</span> — ${fileCount} logo template(s), threshold: ${(s.threshold||0.80).toFixed(2)}`;
    } else {
        el.innerHTML = `<span style="color:#94a3b8;">● Nonaktif</span> — ${fileCount} logo template(s) ready`;
    }
}

function renderSourceTemplates(files) {
    const listEl = document.getElementById('match-templates-list');
    listEl.innerHTML = '';
    if (!files || files.length === 0) {
        listEl.innerHTML = '<p style="font-size:0.78rem; color:var(--text-secondary); text-align:center; padding:8px;">Belum ada logo template. Upload di atas.</p>';
        return;
    }
    files.forEach(filename => {
        const item = document.createElement('div');
        item.className = 'match-tpl-item';
        item.innerHTML = `
            <img src="${API}/blur/templates/source/${encodeURIComponent(filename)}" alt="${filename}" onerror="this.style.display='none'">
            <span title="${filename}">${filename}</span>
            <button class="btn-del-tpl-src" data-filename="${filename}"><i class='bx bx-trash'></i></button>
        `;
        listEl.appendChild(item);
        item.querySelector('.btn-del-tpl-src').addEventListener('click', async () => {
            if (!confirm(`Hapus template "${filename}"?`)) return;
            try {
                await fetch(`${API}/blur/templates/source/${encodeURIComponent(filename)}`, { method: 'DELETE' });
                await loadMatchSettings();
                showToast(`Template "${filename}" dihapus.`, 'success');
            } catch { showToast('Gagal menghapus', 'error'); }
        });
    });
}

// Sliders
document.getElementById('match-threshold').addEventListener('input', (e) => {
    document.getElementById('match-threshold-val').textContent = (parseInt(e.target.value) / 100).toFixed(2);
});
document.getElementById('match-strength').addEventListener('input', (e) => {
    document.getElementById('match-strength-val').textContent = e.target.value;
});

// Upload template file
document.getElementById('match-template-upload').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const fd = new FormData();
    fd.append('templateImage', file);

    try {
        const r = await fetch(`${API}/blur/templates/source`, { method: 'POST', body: fd });
        if (r.ok) {
            await loadMatchSettings();
            showToast(`✅ Logo template "${file.name}" diupload!`, 'success');
        } else {
            const err = await r.json();
            showToast('Upload gagal: ' + (err.error || 'Unknown error'), 'error');
        }
    } catch { showToast('Connection error', 'error'); }

    e.target.value = ''; // reset input
});

// Save match settings
document.getElementById('btn-save-match').addEventListener('click', async () => {
    const enabled     = document.getElementById('match-enabled-toggle').checked;
    const threshold   = parseInt(document.getElementById('match-threshold').value) / 100;
    const blurStrength = parseInt(document.getElementById('match-strength').value);
    const action       = document.getElementById('match-action').value || 'blur';

    try {
        const r = await fetch(`${API}/blur/settings/match`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled, threshold, blurStrength, action })
        });
        if (r.ok) {
            const d = await r.json();
            const files = await fetch(`${API}/blur/templates/source`).then(r => r.json());
            updateMatchStatusBadge(d.settings, files.length);
            showToast('✅ Template Matching settings disimpan!', 'success');
        } else showToast('Gagal menyimpan match settings', 'error');
    } catch { showToast('Connection error', 'error'); }
});


// ─── Word Filter ──────────────────────────────────────────────
let wfFilteredCount = 0; // session counter
let wfInitialized = false;

/** Inisialisasi semua event listener di halaman word filter */
function initWordFilter() {
    if (wfInitialized) return;
    wfInitialized = true;

    // Toggle aktif
    document.getElementById('wf-enabled').addEventListener('change', async function() {
        const enabled = this.checked;
        try {
            await fetch(`${API}/wordfilter/settings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled })
            });
            updateWfStatusUI(enabled);
            showToast(enabled ? '✅ Filter diaktifkan!' : '⛔ Filter dinonaktifkan', enabled ? 'success' : 'warning');
        } catch { showToast('Gagal update status', 'error'); }
    });

    // Tambah kata (Enter atau klik tombol)
    document.getElementById('wf-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') document.getElementById('wf-btn-add').click();
    });

    document.getElementById('wf-btn-add').addEventListener('click', async () => {
        const inp = document.getElementById('wf-input');
        const word = inp.value.trim();
        if (!word) { showToast('Kata tidak boleh kosong', 'warning'); return; }
        try {
            const r = await fetch(`${API}/wordfilter/words`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ word })
            });
            const d = await r.json();
            if (r.ok) { inp.value = ''; renderWfWords(d.settings.words); showToast(`✅ Kata "${word}" ditambahkan`, 'success'); }
            else showToast(d.error || 'Gagal tambah kata', 'error');
        } catch { showToast('Connection error', 'error'); }
    });

    // Import bulk
    document.getElementById('wf-btn-bulk').addEventListener('click', async () => {
        const raw = document.getElementById('wf-bulk-input').value.trim();
        if (!raw) { showToast('Input bulk kosong', 'warning'); return; }
        const lines = raw.split('\n').map(s => s.trim()).filter(Boolean);
        if (!lines.length) { showToast('Tidak ada kata valid', 'warning'); return; }
        try {
            // Load existing first
            const cur = await fetch(`${API}/wordfilter`).then(r => r.json());
            const merged = [...new Set([...cur.words, ...lines])];
            const r = await fetch(`${API}/wordfilter/words`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ words: merged })
            });
            const d = await r.json();
            if (r.ok) {
                document.getElementById('wf-bulk-input').value = '';
                renderWfWords(d.settings.words);
                showToast(`✅ ${lines.length} kata diimport`, 'success');
            } else showToast(d.error || 'Gagal import', 'error');
        } catch { showToast('Connection error', 'error'); }
    });

    // Hapus semua
    document.getElementById('wf-btn-clear-all').addEventListener('click', async () => {
        if (!confirm('Hapus SEMUA kata terlarang?')) return;
        try {
            const r = await fetch(`${API}/wordfilter/words`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ words: [] })
            });
            const d = await r.json();
            if (r.ok) { renderWfWords([]); showToast('Semua kata dihapus', 'warning'); }
            else showToast('Gagal hapus', 'error');
        } catch { showToast('Connection error', 'error'); }
    });

    // Test simulator
    document.getElementById('wf-btn-test').addEventListener('click', async () => {
        const text = document.getElementById('wf-test-input').value.trim();
        if (!text) { showToast('Masukkan teks dulu', 'warning'); return; }
        try {
            const r = await fetch(`${API}/wordfilter/test`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ text })
            });
            const d = await r.json();
            const resultEl = document.getElementById('wf-test-result');
            resultEl.style.display = 'block';
            const hasRemoved = d.removedWords && d.removedWords.length > 0;
            const iconEl = document.getElementById('wf-test-icon');
            const summaryEl = document.getElementById('wf-test-summary');
            const removedEl = document.getElementById('wf-test-removed');
            const outputEl = document.getElementById('wf-test-output');

            if (hasRemoved) {
                iconEl.style.background = 'rgba(245,158,11,0.2)';
                iconEl.innerHTML = "<i class='bx bx-filter-alt' style='color:#f59e0b'></i>";
                summaryEl.innerHTML = `<span style='color:#f59e0b'>Filter aktif — ${d.removedWords.length} kata dihapus</span>`;
                removedEl.innerHTML = d.removedWords.map(w =>
                    `<span style='background:rgba(239,68,68,0.15);color:#ef4444;padding:2px 8px;border-radius:12px;margin-right:4px;font-size:0.8rem;'>${w}</span>`
                ).join('');
                wfFilteredCount++;
                const statEl = document.getElementById('wf-stat-filtered');
                if (statEl) statEl.textContent = wfFilteredCount;
            } else {
                iconEl.style.background = 'rgba(16,185,129,0.2)';
                iconEl.innerHTML = "<i class='bx bx-check' style='color:#10b981'></i>";
                summaryEl.innerHTML = `<span style='color:#10b981'>Tidak ada kata terlarang ditemukan</span>`;
                removedEl.innerHTML = '<span style="color:var(--text-secondary);font-size:0.8rem;">—</span>';
            }
            outputEl.textContent = d.result || '(pesan kosong setelah filter)';
        } catch { showToast('Connection error', 'error'); }
    });

    // Simpan pengaturan (logFiltered)
    document.getElementById('wf-btn-save-settings').addEventListener('click', async () => {
        const logFiltered = document.getElementById('wf-log-filtered').checked;
        const enabled = document.getElementById('wf-enabled').checked;
        try {
            const r = await fetch(`${API}/wordfilter/settings`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ enabled, logFiltered })
            });
            if (r.ok) showToast('✅ Pengaturan disimpan!', 'success');
            else showToast('Gagal simpan', 'error');
        } catch { showToast('Connection error', 'error'); }
    });
}

/** Render daftar kata ke DOM */
function renderWfWords(words) {
    const list = document.getElementById('wf-words-list');
    if (!list) return;
    const countEl = document.getElementById('wf-word-count');
    const statEl  = document.getElementById('wf-stat-total');
    if (countEl) countEl.textContent = `${words.length} kata`;
    if (statEl)  statEl.textContent  = words.length;
    if (!words.length) {
        list.innerHTML = '<div class="activity-empty">Belum ada kata terlarang. Tambahkan di atas.</div>';
        return;
    }
    list.innerHTML = words.map((w, i) => `
        <div style="display:flex;align-items:center;justify-content:space-between;background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,0.07);border-radius:8px;padding:8px 12px;transition:background 0.2s;" class="wf-word-item">
            <span style="font-size:0.88rem;word-break:break-all;">
                <i class='bx bx-block' style="color:#ef4444;margin-right:6px;vertical-align:middle;"></i>${escHtml(w)}
            </span>
            <button class="btn-danger" data-idx="${i}" title="Hapus" style="padding:4px 10px;font-size:0.78rem;flex-shrink:0;margin-left:8px;">
                <i class='bx bx-x'></i>
            </button>
        </div>
    `).join('');
    list.querySelectorAll('[data-idx]').forEach(btn => {
        btn.addEventListener('click', async () => {
            const idx = btn.getAttribute('data-idx');
            try {
                const r = await fetch(`${API}/wordfilter/words/${idx}`, { method: 'DELETE' });
                const d = await r.json();
                if (r.ok) { renderWfWords(d.settings.words); showToast('Kata dihapus', 'warning'); }
                else showToast(d.error || 'Gagal hapus', 'error');
            } catch { showToast('Connection error', 'error'); }
        });
    });
}

/** Update label status aktif/nonaktif */
function updateWfStatusUI(enabled) {
    const label   = document.getElementById('wf-enabled-label');
    const statEl  = document.getElementById('wf-stat-status');
    if (label)  label.textContent  = enabled ? 'Aktif' : 'Nonaktif';
    if (statEl) {
        statEl.textContent = enabled ? 'ON' : 'OFF';
        statEl.style.color = enabled ? '#10b981' : '#ef4444';
    }
}

/** Load data filter dari API */
async function loadWordFilter() {
    // Pastikan section sudah ada di DOM
    if (!document.getElementById('section-wordfilter')) return;
    try {
        const d = await fetch(`${API}/wordfilter`).then(r => r.json());
        const enabledEl    = document.getElementById('wf-enabled');
        const logEl        = document.getElementById('wf-log-filtered');
        if (enabledEl) enabledEl.checked = !!d.enabled;
        if (logEl)     logEl.checked     = !!d.logFiltered;
        updateWfStatusUI(d.enabled);
        renderWfWords(d.words || []);
    } catch { showToast('Gagal load word filter', 'error'); }
}

/** Escape HTML helper */
function escHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

// ─── Init ─────────────────────────────────────────────────────
// ─── TG USERBOT STATUS (GREEN / RED) ─────────────────────────
function renderTgUserbotStatus(summary) {
    if (!summary) return;
    const status = summary.status || 'error';
    const pillClass = status === 'online'
        ? 'status-online'
        : ((status === 'connecting' || status === 'partial') ? 'status-warning' : 'status-error');

    const headerBadge = document.getElementById('tg-userbot-header-badge');
    const headerText = document.getElementById('tg-userbot-header-text');
    if (headerBadge && headerText) {
        headerBadge.className = `tg-userbot-pill ${pillClass}`;
        headerText.textContent = summary.label || (status === 'online' ? 'Terhubung' : 'Tidak Terhubung');
    }

    const tg2dcPill = document.getElementById('tg2dc-userbot-pill');
    const tg2dcPillText = document.getElementById('tg2dc-userbot-pill-text');
    if (tg2dcPill && tg2dcPillText) {
        tg2dcPill.className = `tg-userbot-pill ${pillClass}`;
        tg2dcPillText.textContent = status === 'online'
            ? `Akun TG ${summary.label}`
            : `Akun TG: ${summary.label || 'Tidak Terhubung'}`;
    }

    const box = document.getElementById('tg-userbot-status-box');
    if (!box) return;

    const accounts = Array.isArray(summary.accounts) ? summary.accounts : [];
    let html = '';

    accounts.forEach(acc => {
        const isOk = acc.status === 'online';
        const isConn = acc.status === 'connecting';
        const rowCls = isOk ? 'is-online' : (isConn ? 'is-warning' : 'is-error');
        const badgeCls = isOk ? '' : (isConn ? 'badge-warning' : 'badge-danger');
        const iconCls = isOk ? 'bx-check-circle' : (isConn ? 'bx-loader-alt bx-spin' : 'bx-x-circle');

        const handle = acc.username ? `@${acc.username}` : (acc.userId ? `ID:${acc.userId}` : '');
        const accountLabel = isOk
            ? `${acc.name || 'Terhubung'}${handle ? ` (${handle})` : ''}`
            : (isConn ? 'Menghubungkan...' : (acc.error || 'Tidak Terhubung'));

        const sessionMeta = acc.sessionPreview ? ` • <code>${escapeHtml(acc.sessionPreview)}</code>` : '';
        html += `
            <div class="tg-userbot-account-row ${rowCls}">
                <div>
                    <strong>Akun Telegram #${acc.index}</strong>${sessionMeta}
                </div>
                <span class="account-name-badge ${badgeCls}" title="${escapeHtml(accountLabel)}" style="max-width:none;">
                    <i class='bx ${iconCls}'></i> ${escapeHtml(accountLabel)}
                </span>
            </div>`;
    });

    const hasProblem = accounts.some(a => a.status !== 'online' && a.status !== 'connecting');
    if (hasProblem) {
        const isDup = accounts.some(a => /AUTH_KEY_DUPLICATED/i.test(a.rawError || a.error || ''));
        const hintMsg = isDup
            ? '⚠️ <b>Terdeteksi AUTH_KEY_DUPLICATED:</b> Session Telegram ini bentrok / sudah mati. Jalankan ulang <code>node generate-tg-session.js</code>, pastikan session hanya dijalankan di 1 mesin (jangan jalankan bersamaan di PC lokal dan VPS), simpan ke <b>TG_USER_SESSIONS</b>, lalu klik <b>Restart Bot</b>.'
            : '⚠️ <b>Akun Telegram Userbot belum terhubung:</b> Pastikan <code>TG_API_ID</code>, <code>TG_API_HASH</code>, dan <code>TG_USER_SESSIONS</code> valid, akun tersebut sudah join ke grup Telegram sumber, lalu klik <b>Save Configuration</b> &amp; <b>Restart Bot</b>.';
        html += `<div class="tg-userbot-hint">${hintMsg}</div>`;
    }

    box.innerHTML = html;
}

async function refreshTgUserbotStatus(showToastMsg = false) {
    try {
        const summary = await fetch(`${API}/tg2dc/status`).then(r => r.json());
        renderTgUserbotStatus(summary);
        if (showToastMsg) {
            showToast(summary.connected ? 'Telegram Userbot terhubung!' : (summary.label || 'Telegram Userbot belum terhubung'), summary.connected ? 'success' : 'error');
        }
    } catch {
        if (showToastMsg) showToast('Gagal mengecek status Telegram Userbot', 'error');
    }
}

document.getElementById('btn-refresh-tg-userbot')?.addEventListener('click', () => refreshTgUserbotStatus(true));
document.getElementById('tg2dc-userbot-pill')?.addEventListener('click', () => document.getElementById('nav-bots-tokens')?.click());

// ─── TG→DC CHANNELS ───────────────────────────────────────────
let currentEditingTg2dcIdx = null;

async function loadTg2dcChannels() {
    try {
        const [channels, tgStatus] = await Promise.all([
            fetch(`${API}/tg2dc`).then(r => r.json()),
            fetch(`${API}/tg2dc/status`).then(r => r.json()).catch(() => null),
        ]);
        if (tgStatus) renderTgUserbotStatus(tgStatus);
        const tbody = document.getElementById('tg2dc-table-body');
        if (!tbody) return; // Prevent error if elements not ready
        tbody.innerHTML = '';
        if (!channels.length) {
            tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;color:var(--text-secondary);padding:32px">No TG→DC mappings yet.</td></tr>`;
            return;
        }
        channels.forEach((ch, idx) => {
            const tr = document.createElement('tr');
            tr.innerHTML = `
                <td><strong>${escapeHtml(ch.name)}</strong></td>
                <td style="font-family:monospace;font-size:.82rem">
                    ${escapeHtml(ch.tgChatId)} 
                    ${ch.tgThreadId ? `<span class="tag" style="margin-left:5px">Topic: ${escapeHtml(ch.tgThreadId)}</span>` : ''}
                </td>
                <td style="font-family:monospace;font-size:.8rem;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(ch.dcWebhookUrl)}">
                    ${ch.dcWebhookUrl ? '✅ Configured' : '❌ Missing'}
                </td>
                <td>
                    <div class="action-btns">
                        <button class="btn-secondary btn-test-tg2dc" data-idx="${idx}" data-name="${escapeHtml(ch.name)}" title="Test Webhook Discord" style="padding: 5px 10px; font-size: 0.8rem;">
                            <i class='bx bx-send'></i> Test
                        </button>
                        <button class="btn-edit-tg2dc" data-idx="${idx}" data-name="${escapeHtml(ch.name)}" data-tg="${escapeHtml(ch.tgChatId)}" data-thread="${escapeHtml(ch.tgThreadId || '')}" data-dcwebhook="${escapeHtml(ch.dcWebhookUrl || '')}" title="Edit Mapping" style="background: rgba(59,130,246,0.1); color: var(--primary-color); padding: 5px 12px; border: 1px solid rgba(59,130,246,0.2); border-radius: 6px; cursor: pointer; display: flex; align-items: center; gap: 5px; font-size: 0.8rem;">
                            <i class='bx bx-edit'></i> Edit
                        </button>
                        <button class="btn-danger btn-delete-tg2dc" data-idx="${idx}" data-name="${escapeHtml(ch.name)}" title="Delete">
                            <i class='bx bx-trash'></i>
                        </button>
                    </div>
                </td>`;
            tbody.appendChild(tr);
        });

        document.querySelectorAll('.btn-test-tg2dc').forEach(btn => {
            btn.addEventListener('click', async () => {
                const origHtml = btn.innerHTML;
                btn.disabled = true;
                btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Testing...`;
                try {
                    const r = await fetch(`${API}/tg2dc/${btn.dataset.idx}/test`, { method: 'POST' });
                    const d = await r.json().catch(() => ({}));
                    if (r.ok) showToast(d.message || `Test TG→DC OK → ${btn.dataset.name}`, 'success');
                    else showToast(d.error || 'TG→DC test failed', 'error');
                } catch {
                    showToast('Connection error', 'error');
                } finally {
                    btn.disabled = false;
                    btn.innerHTML = origHtml;
                }
            });
        });

        document.querySelectorAll('.btn-edit-tg2dc').forEach(btn => {
            btn.addEventListener('click', () => {
                currentEditingTg2dcIdx = Number(btn.dataset.idx);
                document.getElementById('modal-tg2dc-title').textContent = 'Edit TG→DC Mapping';
                document.getElementById('tg2dc-name').value = btn.dataset.name;
                document.getElementById('tg2dc-tgChatId').value = btn.dataset.tg;
                document.getElementById('tg2dc-tgThreadId').value = btn.dataset.thread;
                document.getElementById('tg2dc-dcWebhookUrl').value = btn.dataset.dcwebhook;
                openModal('modal-tg2dc');
            });
        });

        document.querySelectorAll('.btn-delete-tg2dc').forEach(btn => {
            btn.addEventListener('click', () => {
                confirmDelete(btn.dataset.name, async () => {
                    try {
                        const r = await fetch(`${API}/tg2dc/${btn.dataset.idx}`, { method: 'DELETE' });
                        if (r.ok) { showToast('TG→DC Mapping deleted'); loadTg2dcChannels(); }
                        else showToast('Failed to delete', 'error');
                    } catch { showToast('Connection error', 'error'); }
                });
            });
        });
    } catch { showToast('Failed to load TG→DC channels', 'error'); }
}

document.getElementById('btn-add-tg2dc')?.addEventListener('click', () => { 
    currentEditingTg2dcIdx = null;
    document.getElementById('modal-tg2dc-title').textContent = 'Add TG→DC Mapping';
    document.getElementById('form-tg2dc').reset(); 
    openModal('modal-tg2dc'); 
});

document.getElementById('form-tg2dc')?.addEventListener('submit', async e => {
    e.preventDefault();
    const payload = { 
        name: document.getElementById('tg2dc-name').value, 
        tgChatId: document.getElementById('tg2dc-tgChatId').value, 
        tgThreadId: document.getElementById('tg2dc-tgThreadId').value || null, 
        dcWebhookUrl: document.getElementById('tg2dc-dcWebhookUrl').value 
    };
    try {
        let url = `${API}/tg2dc`;
        let method = 'POST';
        
        if (currentEditingTg2dcIdx !== null && !Number.isNaN(currentEditingTg2dcIdx)) {
            url = `${API}/tg2dc/${currentEditingTg2dcIdx}`;
            method = 'PUT';
        }
        
        const r = await fetch(url, { 
            method, 
            headers: { 'Content-Type': 'application/json' }, 
            body: JSON.stringify(payload) 
        });
        
        const data = await r.json();
        if (r.ok) { 
            showToast(currentEditingTg2dcIdx !== null ? 'TG→DC Mapping updated!' : 'TG→DC Mapping added!'); 
            closeModal('modal-tg2dc'); 
            loadTg2dcChannels(); 
        } else {
            showToast(data.error || 'Failed to save', 'error');
        }
    } catch { 
        showToast('Connection error', 'error'); 
    }
});

loadStats();
setTimeout(renderCharts, 300);
connectSSE();
loadOcrSettings();
refreshTgUserbotStatus();
});

// ============================================================
//   ANTI-SPAM GODMODE — Dashboard Module
// ============================================================
let _asBlacklist = [];

function initAntiSpam() {
    loadAntiSpam();

    // Rate limit live preview
    document.getElementById('as-rate-limit').addEventListener('input', e => {
        document.getElementById('as-rl-preview').textContent = e.target.value;
        document.getElementById('as-flow-limit').textContent = e.target.value;
        document.getElementById('as-rate-display').textContent = e.target.value;
    });
    document.getElementById('as-rate-window').addEventListener('input', e => {
        const sec = Math.round(parseInt(e.target.value) || 30);
        document.getElementById('as-rl-win-preview').textContent = sec;
        document.getElementById('as-flow-window').textContent = sec;
    });

    // Hash threshold slider
    document.getElementById('as-hash-threshold').addEventListener('input', e => {
        document.getElementById('as-threshold-val').textContent = e.target.value;
    });

    // Add blacklist word
    document.getElementById('as-bl-add').addEventListener('click', () => {
        const inp = document.getElementById('as-bl-input');
        const word = (inp.value || '').trim();
        if (!word) return;
        if (!_asBlacklist.includes(word)) {
            _asBlacklist.push(word);
            renderBlacklist();
            document.getElementById('as-bl-count').textContent = _asBlacklist.length;
        }
        inp.value = '';
        inp.focus();
    });
    document.getElementById('as-bl-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') document.getElementById('as-bl-add').click();
    });

    // Test pattern
    document.getElementById('as-test-btn').addEventListener('click', async () => {
        const text = document.getElementById('as-test-input').value;
        if (!text.trim()) return;
        try {
            const r = await fetch('/api/antispam/test', {
                method: 'POST', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({ text }),
            });
            const d = await r.json();
            const el = document.getElementById('as-test-result');
            el.style.display = 'block';
            if (d.detected) {
                el.style.background = 'rgba(239,68,68,.12)';
                el.style.border = '1px solid rgba(239,68,68,.3)';
                el.style.color = '#ef4444';
                el.innerHTML = `🚨 <b>SPAM TERDETEKSI!</b><br>Pola: <b>${d.label}</b><br>Match: <code>${d.match}</code>`;
            } else {
                el.style.background = 'rgba(16,185,129,.1)';
                el.style.border = '1px solid rgba(16,185,129,.3)';
                el.style.color = '#10b981';
                el.innerHTML = '✅ <b>Aman</b> — Tidak ada pola spam terdeteksi';
            }
        } catch { showToast('Gagal test pattern', 'error'); }
    });
    document.getElementById('as-test-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') document.getElementById('as-test-btn').click();
    });

    // Reset hash DB
    document.getElementById('as-hash-reset').addEventListener('click', async () => {
        if (!confirm('Reset semua Image Hash Database? Gambar spam yang sudah dipelajari akan hilang.')) return;
        try {
            const r = await fetch('/api/antispam/hashes', { method: 'DELETE' });
            const d = await r.json();
            if (d.success) {
                document.getElementById('as-hash-count').textContent = '0';
                document.getElementById('as-hash-count2').textContent = '0';
                showToast('Image Hash DB berhasil di-reset', 'warning');
            }
        } catch { showToast('Gagal reset DB', 'error'); }
    });

    // Reload
    document.getElementById('as-btn-reload').addEventListener('click', loadAntiSpam);

    // Save
    document.getElementById('as-btn-save').addEventListener('click', saveAntiSpam);
}

async function loadAntiSpam() {
    try {
        const [settingsRes, patternsRes] = await Promise.all([
            fetch('/api/antispam/settings'),
            fetch('/api/antispam/patterns'),
        ]);
        const s = await settingsRes.json();
        const patterns = await patternsRes.json();

        _asBlacklist = s.blacklistWords || [];
        renderBlacklist();

        document.getElementById('as-bl-count').textContent = _asBlacklist.length;
        document.getElementById('as-hash-count').textContent  = s.hashStats?.count || 0;
        document.getElementById('as-hash-count2').textContent = s.hashStats?.count || 0;

        const rl = s.rateLimit || 10;
        const rw = Math.round((s.floodWindowMs || 30000) / 1000);
        const ht = s.hashThreshold || 10;

        document.getElementById('as-rate-limit').value  = rl;
        document.getElementById('as-rate-window').value = rw;
        document.getElementById('as-hash-threshold').value = ht;
        document.getElementById('as-threshold-val').textContent = ht;
        document.getElementById('as-rate-display').textContent  = rl;
        document.getElementById('as-rl-preview').textContent    = rl;
        document.getElementById('as-rl-win-preview').textContent = rw;
        document.getElementById('as-flow-limit').textContent    = rl;
        document.getElementById('as-flow-window').textContent   = rw;

        const blAutoEl = document.getElementById('as-bl-autodelete');
        if (blAutoEl) blAutoEl.checked = s.autoDeleteBlacklist !== false;
        
        const hashAutoEl = document.getElementById('as-hash-autodelete');
        if (hashAutoEl) hashAutoEl.checked = s.autoDeleteHash !== false;

        // Render pattern toggles
        renderPatterns(patterns, s);

    } catch(err) { showToast('Gagal load anti-spam settings', 'error'); }
}

function renderBlacklist() {
    const container = document.getElementById('as-bl-list');
    if (!container) return;
    container.innerHTML = '';
    _asBlacklist.forEach((word, i) => {
        const chip = document.createElement('span');
        chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:4px 10px 4px 12px;background:rgba(139,92,246,.15);border:1px solid rgba(139,92,246,.3);border-radius:20px;font-size:13px;color:#8b5cf6;cursor:default;';
        chip.innerHTML = `${word} <button style="background:none;border:none;color:#8b5cf6;cursor:pointer;font-size:16px;line-height:1;padding:0;" data-idx="${i}" title="Hapus">&times;</button>`;
        chip.querySelector('button').addEventListener('click', () => {
            _asBlacklist.splice(i, 1);
            renderBlacklist();
            document.getElementById('as-bl-count').textContent = _asBlacklist.length;
        });
        container.appendChild(chip);
    });
    if (_asBlacklist.length === 0) {
        container.innerHTML = '<span style="color:var(--text-muted);font-size:13px;">Belum ada kata blacklist</span>';
    }
}

const PATTERN_LABELS = {
    SPAM_BLOCK_PHONE:          { label: '📱 Nomor HP/WA', desc: 'Deteksi nomor 08xx, +62xxx' },
    SPAM_BLOCK_DISCORD_INVITE: { label: '🎮 Link Discord', desc: 'Deteksi discord.gg/xxxx' },
    SPAM_BLOCK_TG_LINK:        { label: '✈️ Link Telegram', desc: 'Deteksi t.me/xxxx (hati-hati false positive)' },
    SPAM_BLOCK_PROMO:          { label: '📢 Kalimat Promo', desc: 'join sekarang, gabung gratis, dll' },
    SPAM_BLOCK_FAKE_MIRROR:    { label: '🪞 Mirror Palsu', desc: 'mirror bodong, asli hanya di, dll' },
    SPAM_BLOCK_WA_PATTERN:     { label: '📟 Pola WA Spasi', desc: 'Nomor WA berformat 0 8 9 7 7 7...' },
    SPAM_BLOCK_BODONG:         { label: '🚫 Kata Bodong', desc: 'Deteksi kata "bodong"' },
};

function renderPatterns(patterns, settings) {
    const grid = document.getElementById('as-patterns-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const settingMap = {
        blockPhone: 'SPAM_BLOCK_PHONE',
        blockDiscordInvite: 'SPAM_BLOCK_DISCORD_INVITE',
        blockTgLink: 'SPAM_BLOCK_TG_LINK',
        blockPromo: 'SPAM_BLOCK_PROMO',
        blockFakeMirror: 'SPAM_BLOCK_FAKE_MIRROR',
        blockWaPattern: 'SPAM_BLOCK_WA_PATTERN',
        blockBodong: 'SPAM_BLOCK_BODONG',
    };
    const settingValueMap = {
        SPAM_BLOCK_PHONE: settings.blockPhone,
        SPAM_BLOCK_DISCORD_INVITE: settings.blockDiscordInvite,
        SPAM_BLOCK_TG_LINK: settings.blockTgLink,
        SPAM_BLOCK_PROMO: settings.blockPromo,
        SPAM_BLOCK_FAKE_MIRROR: settings.blockFakeMirror,
        SPAM_BLOCK_WA_PATTERN: settings.blockWaPattern,
        SPAM_BLOCK_BODONG: settings.blockBodong,
    };
    
    const autoDeleteValueMap = {
        SPAM_BLOCK_PHONE: settings.autoDeletePhone,
        SPAM_BLOCK_DISCORD_INVITE: settings.autoDeleteDiscordInvite,
        SPAM_BLOCK_TG_LINK: settings.autoDeleteTgLink,
        SPAM_BLOCK_PROMO: settings.autoDeletePromo,
        SPAM_BLOCK_FAKE_MIRROR: settings.autoDeleteFakeMirror,
        SPAM_BLOCK_WA_PATTERN: settings.autoDeleteWaPattern,
        SPAM_BLOCK_BODONG: settings.autoDeleteBodong,
    };

    Object.entries(PATTERN_LABELS).forEach(([key, info]) => {
        const enabled = settingValueMap[key] === undefined ? true : (settingValueMap[key] === true || settingValueMap[key] === 'true');
            
        const autoDeleteEnabled = autoDeleteValueMap[key] === undefined ? true : (autoDeleteValueMap[key] === true || autoDeleteValueMap[key] === 'true');
            
        const card = document.createElement('div');
        card.style.cssText = 'padding:14px 16px;border-radius:10px;border:1px solid var(--border-color);background:var(--card-bg);display:flex;flex-direction:column;gap:12px;';
        card.innerHTML = `
            <div style="display:flex;flex-direction:column;gap:4px;">
                <span style="font-size:14px;font-weight:600;">${info.label}</span>
                <span style="font-size:11px;color:var(--text-muted);">${info.desc}</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;border-top:1px solid var(--border-color);padding-top:8px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:12px;">Blokir Forward</span>
                    <label style="position:relative;display:inline-block;width:36px;height:20px;flex-shrink:0;">
                        <input type="checkbox" id="asp-${key}" ${enabled ? 'checked' : ''} style="opacity:0;width:0;height:0;">
                        <span style="position:absolute;cursor:pointer;inset:0;background:${enabled ? '#10b981' : '#6b7280'};border-radius:24px;transition:.3s;"></span>
                        <span style="position:absolute;left:${enabled ? '18px' : '2px'};top:2px;width:16px;height:16px;background:#fff;border-radius:50%;transition:.3s;"></span>
                    </label>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:12px;">Hapus di Discord</span>
                    <label style="position:relative;display:inline-block;width:36px;height:20px;flex-shrink:0;">
                        <input type="checkbox" id="asdel-${key}" ${autoDeleteEnabled ? 'checked' : ''} style="opacity:0;width:0;height:0;">
                        <span style="position:absolute;cursor:pointer;inset:0;background:${autoDeleteEnabled ? '#ef4444' : '#6b7280'};border-radius:24px;transition:.3s;"></span>
                        <span style="position:absolute;left:${autoDeleteEnabled ? '18px' : '2px'};top:2px;width:16px;height:16px;background:#fff;border-radius:50%;transition:.3s;"></span>
                    </label>
                </div>
            </div>
        `;
        // Toggle visual blokir
        const cbBlock = card.querySelector(`#asp-${key}`);
        const spansBlock = cbBlock.parentElement.querySelectorAll('span');
        cbBlock.addEventListener('change', () => {
            spansBlock[0].style.background = cbBlock.checked ? '#10b981' : '#6b7280';
            spansBlock[1].style.left = cbBlock.checked ? '18px' : '2px';
        });
        
        // Toggle visual hapus
        const cbDel = card.querySelector(`#asdel-${key}`);
        const spansDel = cbDel.parentElement.querySelectorAll('span');
        cbDel.addEventListener('change', () => {
            spansDel[0].style.background = cbDel.checked ? '#ef4444' : '#6b7280';
            spansDel[1].style.left = cbDel.checked ? '18px' : '2px';
        });
        
        grid.appendChild(card);
    });
}

async function saveAntiSpam() {
    const rateLimit   = parseInt(document.getElementById('as-rate-limit').value) || 10;
    const rateWindow  = parseInt(document.getElementById('as-rate-window').value) || 30;
    const hashThr     = parseInt(document.getElementById('as-hash-threshold').value) || 10;

    const getToggle = id => { const el = document.getElementById(id); return el ? el.checked : true; };

    const payload = {
        blacklistWords:    _asBlacklist,
        rateLimit,
        floodWindowMs:     rateWindow * 1000,
        hashThreshold:     hashThr,
        blockPhone:        getToggle('asp-SPAM_BLOCK_PHONE'),
        blockDiscordInvite: getToggle('asp-SPAM_BLOCK_DISCORD_INVITE'),
        blockTgLink:       getToggle('asp-SPAM_BLOCK_TG_LINK'),
        blockPromo:        getToggle('asp-SPAM_BLOCK_PROMO'),
        blockFakeMirror:   getToggle('asp-SPAM_BLOCK_FAKE_MIRROR'),
        blockWaPattern:    getToggle('asp-SPAM_BLOCK_WA_PATTERN'),
        blockBodong:       getToggle('asp-SPAM_BLOCK_BODONG'),
        autoDeletePhone:         getToggle('asdel-SPAM_BLOCK_PHONE'),
        autoDeleteDiscordInvite: getToggle('asdel-SPAM_BLOCK_DISCORD_INVITE'),
        autoDeleteTgLink:        getToggle('asdel-SPAM_BLOCK_TG_LINK'),
        autoDeletePromo:         getToggle('asdel-SPAM_BLOCK_PROMO'),
        autoDeleteFakeMirror:    getToggle('asdel-SPAM_BLOCK_FAKE_MIRROR'),
        autoDeleteWaPattern:     getToggle('asdel-SPAM_BLOCK_WA_PATTERN'),
        autoDeleteBodong:        getToggle('asdel-SPAM_BLOCK_BODONG'),
        autoDeleteBlacklist:     getToggle('as-bl-autodelete'),
        autoDeleteHash:          getToggle('as-hash-autodelete'),
    };

    try {
        const r = await fetch('/api/antispam/settings', {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify(payload),
        });
        const d = await r.json();
        if (d.success) {
            showToast('✅ Anti-Spam GODMODE settings tersimpan! Restart bot untuk apply.', 'success');
        } else {
            showToast('Gagal simpan: ' + (d.error || 'unknown'), 'error');
        }
    } catch { showToast('Connection error', 'error'); }
}

/* ============================================================
   AUTO-PROMO & MARKETING BOT — script.js Controller
   Multi-Account Auto DM Marketing Engine + Shared Live Inbox
============================================================ */

let _promoInitialized = false;
let _promoCountdownInterval = null;
let _promoTargetTime = 0;
let _cachedPromoTokens = [];
let _cachedPromoDmServers = [];
let _cachedPromoInbox = [];
let _cachedPromoTargets = [];
let _cachedPromoTemplates = [];
let _editingTemplateId = null;
let _activePromoConvId = null;
let _discoveredChannelsList = [];

function escapeHtml(str) {
    if (!str || typeof str !== 'string') return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function startPromoCountdown(nextExecutionAt) {
    _promoTargetTime = nextExecutionAt;
    if (_promoCountdownInterval) clearInterval(_promoCountdownInterval);

    const el = document.getElementById('promo-countdown-timer');
    if (!el) return;

    if (!_promoTargetTime || _promoTargetTime <= Date.now()) {
        el.textContent = '--:--';
        return;
    }

    function tick() {
        const timerEl = document.getElementById('promo-countdown-timer');
        if (!timerEl) return;
        const diffSec = Math.ceil((_promoTargetTime - Date.now()) / 1000);
        if (diffSec <= 0) {
            timerEl.textContent = 'Memproses...';
            clearInterval(_promoCountdownInterval);
            setTimeout(loadPromoStatus, 3000);
        } else {
            const m = Math.floor(diffSec / 60);
            const s = diffSec % 60;
            timerEl.textContent = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        }
    }
    tick();
    _promoCountdownInterval = setInterval(tick, 1000);
}

function initPromoOnce() {
    if (_promoInitialized) return;
    _promoInitialized = true;

    // Subtab navigation with robust ID matching
    document.querySelectorAll('.promo-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.promo-tab-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.promo-tab-content').forEach(c => c.classList.remove('active'));
            btn.classList.add('active');
            const targetId = btn.dataset.tab;
            let content = document.getElementById(targetId);
            if (!content && !targetId.startsWith('tab-')) {
                content = document.getElementById('tab-' + targetId);
            }
            if (content) {
                content.classList.add('active');
                if (targetId.includes('inbox')) {
                    loadPromoInbox();
                } else if (targetId.includes('dm-server')) {
                    loadPromoDmServers();
                }
            }
        });
    });

    // Master Campaign Controls
    document.getElementById('btn-promo-start')?.addEventListener('click', async () => {
        try {
            const res = await fetch('/api/promo/start', { method: 'POST' }).then(r => r.json());
            window.showToast?.('🚀 Kampanye promosi berhasil dimulai!', 'success');
            loadPromoStatus();
        } catch (err) {
            window.showToast?.('Gagal memulai promosi: ' + err.message, 'error');
        }
    });

    document.getElementById('btn-promo-pause')?.addEventListener('click', async () => {
        try {
            const res = await fetch('/api/promo/pause', { method: 'POST' }).then(r => r.json());
            window.showToast?.('⏸️ Kampanye promosi dijeda.', 'warning');
            loadPromoStatus();
        } catch (err) {
            window.showToast?.('Gagal menjeda promosi: ' + err.message, 'error');
        }
    });

    document.getElementById('btn-promo-stop')?.addEventListener('click', async () => {
        try {
            const res = await fetch('/api/promo/stop', { method: 'POST' }).then(r => r.json());
            window.showToast?.('⏹️ Kampanye promosi dihentikan.', 'info');
            loadPromoStatus();
        } catch (err) {
            window.showToast?.('Gagal menghentikan promosi: ' + err.message, 'error');
        }
    });

    document.getElementById('btn-promo-refresh')?.addEventListener('click', () => {
        loadPromo();
        window.showToast?.('Status promosi dimuat ulang', 'info');
    });

    // Modal Triggers - Akun Token
    document.getElementById('btn-promo-modal-token')?.addEventListener('click', () => {
        const tVal = document.getElementById('promo-input-token-val');
        const tName = document.getElementById('promo-input-token-name');
        if (tVal) tVal.value = '';
        if (tName) tName.value = '';
        window.openModal?.('modal-promo-add-token');
    });

    document.getElementById('btn-promo-import-token')?.addEventListener('click', () => {
        importPromoTokens();
    });

    // Form Add Token
    document.getElementById('form-promo-add-token')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const token = document.getElementById('promo-input-token-val')?.value.trim();
        const name = document.getElementById('promo-input-token-name')?.value.trim();
        if (!token) return;

        const btn = document.getElementById('btn-save-promo-token');
        if (btn) btn.disabled = true;

        try {
            const res = await fetch('/api/promo/tokens', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, name })
            }).then(r => r.json());

            if (res.success) {
                window.showToast?.(`Akun token berhasil ditambahkan! Menghubungkan...`, 'success');
                window.closeModal?.('modal-promo-add-token');
                loadPromoTokens();
                loadPromoStatus();
            } else {
                window.showToast?.('Gagal: ' + (res.error || 'Token tidak valid'), 'error');
            }
        } catch (err) {
            window.showToast?.('Error: ' + err.message, 'error');
        } finally {
            if (btn) btn.disabled = false;
        }
    });

    // Toggle token password visibility
    document.getElementById('btn-toggle-promo-token')?.addEventListener('click', () => {
        const inp = document.getElementById('promo-input-token-val');
        const icon = document.getElementById('btn-toggle-promo-token');
        if (inp) {
            const isPwd = inp.type === 'password';
            inp.type = isPwd ? 'text' : 'password';
            if (icon) icon.className = isPwd ? 'bx bx-hide' : 'bx bx-show';
        }
    });

    // Modal Triggers - Target Server DM
    document.getElementById('btn-promo-modal-dm-server')?.addEventListener('click', () => {
        const sId = document.getElementById('promo-dm-server-input-id');
        const sName = document.getElementById('promo-dm-server-input-name');
        if (sId) sId.value = '';
        if (sName) sName.value = '';
        window.openModal?.('modal-promo-add-dm-server');
    });

    document.getElementById('btn-promo-scan-dm-servers')?.addEventListener('click', () => {
        scanPromoDmServers();
    });

    // Form Add Target Channel
    document.getElementById('btn-promo-modal-target')?.addEventListener('click', () => {
        const chId = document.getElementById('promo-target-chid');
        const chName = document.getElementById('promo-target-chname');
        const guildName = document.getElementById('promo-target-guildname');
        const notes = document.getElementById('promo-target-notes');
        if (chId) chId.value = '';
        if (chName) chName.value = '';
        if (guildName) guildName.value = '';
        if (notes) notes.value = '';
        window.openModal?.('modal-promo-add-target');
    });

    document.getElementById('form-promo-add-target')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const channelId = document.getElementById('promo-target-chid')?.value.trim();
        const channelName = document.getElementById('promo-target-chname')?.value.trim();
        const guildName = document.getElementById('promo-target-guildname')?.value.trim();
        const notes = document.getElementById('promo-target-notes')?.value.trim();

        try {
            const res = await fetch('/api/promo/targets', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ channelId, channelName, guildName, notes })
            }).then(r => r.json());

            if (res.success) {
                window.showToast?.(`Target channel #${channelName || channelId} ditambahkan!`, 'success');
                window.closeModal?.('modal-promo-add-target');
                loadPromoTargets();
                loadPromoStatus();
            } else {
                window.showToast?.('Gagal: ' + (res.error || 'Error'), 'error');
            }
        } catch (err) {
            window.showToast?.('Error: ' + err.message, 'error');
        }
    });

    document.getElementById('btn-promo-modal-discover')?.addEventListener('click', () => {
        window.openModal?.('modal-promo-discover');
        runChannelDiscovery();
    });

    document.getElementById('btn-promo-test-open')?.addEventListener('click', () => {
        populateTestSendModal();
        window.openModal?.('modal-promo-test-send');
    });

    // Form Anti-Ban & Safeguard Settings
    document.getElementById('form-promo-settings')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const payload = {
            campaignMode: document.getElementById('setting-campaignMode')?.value || 'DM_MEMBER',
            dmBatchMinUsers: parseInt(document.getElementById('setting-dmBatchMinUsers')?.value) || 3,
            dmBatchMaxUsers: parseInt(document.getElementById('setting-dmBatchMaxUsers')?.value) || 5,
            dmDelayMinSec: parseInt(document.getElementById('setting-dmDelayMinSec')?.value) || 25,
            dmDelayMaxSec: parseInt(document.getElementById('setting-dmDelayMaxSec')?.value) || 45,
            dmAccountCooldownMin: parseInt(document.getElementById('setting-dmAccountCooldownMin')?.value) || 3,
            dmAccountCooldownMax: parseInt(document.getElementById('setting-dmAccountCooldownMax')?.value) || 5,
            hourlyLimitPerToken: parseInt(document.getElementById('setting-hourlyLimitPerToken')?.value) || 10,
            dailyLimitPerToken: parseInt(document.getElementById('setting-dailyLimitPerToken')?.value) || 40,
            simulateTyping: document.getElementById('setting-simulateTyping')?.checked !== false,
            workingHoursEnabled: document.getElementById('setting-workingHoursEnabled')?.checked || false,
            workingHoursStart: parseInt(document.getElementById('setting-workingHoursStart')?.value) || 8,
            workingHoursEnd: parseInt(document.getElementById('setting-workingHoursEnd')?.value) || 23,
            notifyOnServerCompleted: document.getElementById('setting-notifyOnServerCompleted')?.checked !== false,
            notifyOnAccountLimit: document.getElementById('setting-notifyOnAccountLimit')?.checked !== false,
            notifyOnIncomingDm: document.getElementById('setting-notifyOnIncomingDm')?.checked !== false
        };

        try {
            const res = await fetch('/api/promo/settings', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            }).then(r => r.json());

            if (res.success) {
                window.showToast?.('🛡️ Pengaturan anti-ban & strategi DM tersimpan!', 'success');
                loadPromoStatus();
            } else {
                window.showToast?.('Gagal menyimpan: ' + (res.error || 'Error'), 'error');
            }
        } catch (err) {
            window.showToast?.('Error: ' + err.message, 'error');
        }
    });

    document.getElementById('setting-workingHoursEnabled')?.addEventListener('change', (e) => {
        const grid = document.getElementById('promo-working-hours-grid');
        if (grid) grid.style.display = e.target.checked ? 'grid' : 'none';
    });

    // Tag Inserters for Spintax tester
    document.querySelectorAll('.tag-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            const tag = chip.dataset.tag;
            const textarea = document.getElementById('promo-spintax-input');
            if (textarea && tag) {
                const start = textarea.selectionStart;
                const end = textarea.selectionEnd;
                const text = textarea.value;
                textarea.value = text.substring(0, start) + tag + text.substring(end);
                textarea.focus();
                textarea.selectionStart = textarea.selectionEnd = start + tag.length;
                window.generateRandomSpintaxVariation?.(false);
            }
        });
    });

    // Auto-update live Discord preview on typing (debounced)
    let _previewDebounceTimer = null;
    document.getElementById('promo-spintax-input')?.addEventListener('input', () => {
        clearTimeout(_previewDebounceTimer);
        _previewDebounceTimer = setTimeout(() => {
            window.generateRandomSpintaxVariation?.(false);
        }, 300);
    });

    // Spintax Tester Button
    document.getElementById('btn-promo-test-spintax')?.addEventListener('click', () => {
        window.generateRandomSpintaxVariation?.(true);
    });

    // Add New Template Button
    document.getElementById('btn-promo-new-template')?.addEventListener('click', () => {
        window.newPromoTemplate?.();
    });

    // Test Send Form Submit
    document.getElementById('form-promo-test-send')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const tokenId = document.getElementById('promo-test-token-select')?.value;
        const channelId = document.getElementById('promo-test-target-select')?.value;
        const templateId = document.getElementById('promo-test-template-select')?.value;

        const btn = document.getElementById('btn-submit-test-promo');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Mengirim...";
        }

        try {
            const res = await fetch('/api/promo/test-send', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tokenId, channelId, templateId })
            }).then(r => r.json());

            if (res.success) {
                window.showToast?.(`✅ Pesan tes terkirim ke #${res.channelName} (${res.guildName}) via ${res.account}!`, 'success');
                window.closeModal?.('modal-promo-test-send');
                loadPromoStatus();
                loadPromoLogs();
            } else {
                window.showToast?.('Gagal kirim tes: ' + (res.error || 'Error'), 'error');
            }
        } catch (err) {
            window.showToast?.('Error: ' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = "<i class='bx bx-send'></i> Kirim Sekarang";
            }
        }
    });

    // Clear Logs Button
    document.getElementById('btn-promo-clear-logs')?.addEventListener('click', async () => {
        if (!confirm('Bersihkan semua riwayat log promosi?')) return;
        try {
            await fetch('/api/promo/logs/clear', { method: 'POST' });
            window.showToast?.('Riwayat log dibersihkan', 'info');
            loadPromoLogs();
        } catch (_) {}
    });

    // Log Filter
    document.getElementById('promo-log-filter')?.addEventListener('change', () => {
        loadPromoLogs();
    });
}

async function loadPromo() {
    initPromoOnce();
    await Promise.all([
        loadPromoStatus(),
        loadPromoTokens(),
        loadPromoDmServers(),
        loadPromoInbox(),
        loadPromoTargets(),
        loadPromoTemplates(),
        loadPromoSettings(),
        loadPromoLogs()
    ]);
}

async function loadPromoStatus() {
    try {
        const data = await fetch('/api/promo/status').then(r => r.json());

        // Update Pill Badge
        const pill = document.getElementById('promo-status-pill');
        const badge = document.getElementById('promo-status-badge');
        const statStatus = document.getElementById('promo-stat-status');

        const isRunning = data.status === 'RUNNING';
        const isPaused = data.status === 'PAUSED';

        if (pill) {
            pill.className = `promo-status-badge ${data.status.toLowerCase()}`;
            const icon = isRunning ? 'bx-broadcast' : (isPaused ? 'bx-pause-circle' : 'bx-stop-circle');
            pill.innerHTML = `<i class='bx ${icon}'></i> <span>${data.status}</span>`;
        }

        if (badge) {
            badge.style.display = isRunning ? 'inline-block' : 'none';
            badge.textContent = isRunning ? 'RUNNING' : data.status;
            badge.style.background = isRunning ? '#10b981' : '#f59e0b';
        }

        if (statStatus) {
            statStatus.textContent = data.status;
            statStatus.style.color = isRunning ? '#10b981' : (isPaused ? '#f59e0b' : '#ef4444');
        }

        const modeEl = document.getElementById('promo-stat-mode');
        if (modeEl) {
            const isDmMode = data.settings?.campaignMode === 'DM' || data.settings?.campaignMode === 'DM_MEMBER';
            modeEl.innerHTML = isDmMode
                ? `<i class='bx bx-user-voice'></i> Auto DM (3-5 users/batch)`
                : `<i class='bx bx-broadcast'></i> Channel Post Mode`;
        }

        // Stats: Akun Token
        const tokensEl = document.getElementById('promo-stat-tokens');
        if (tokensEl) tokensEl.textContent = `${data.activeTokens} / ${data.totalTokens}`;
        const tokensSub = document.getElementById('promo-stat-tokens-sub');
        if (tokensSub) tokensSub.innerHTML = `<i class='bx bx-check-circle'></i> ${data.activeTokens} akun online & siap`;

        // Stats: Target Server DM
        const serversEl = document.getElementById('promo-stat-servers');
        if (serversEl) serversEl.textContent = data.activeDmServers ?? data.activeTargets ?? 0;
        const serversSub = document.getElementById('promo-stat-servers-sub');
        if (serversSub) serversSub.innerHTML = `<i class='bx bx-bullseye'></i> ${data.activeDmServers ?? 0} dari ${data.totalDmServers ?? 0} server aktif`;

        // Stats: Pesan Terkirim
        const sentEl = document.getElementById('promo-stat-sent');
        if (sentEl) sentEl.textContent = data.stats.totalSent || 0;
        const rateEl = document.getElementById('promo-stat-rate');
        if (rateEl) rateEl.innerHTML = `<i class='bx bx-check-double'></i> Hari ini: ${data.stats.todaySent || 0} DM`;

        const nextAcc = document.getElementById('promo-next-account');
        if (nextAcc) nextAcc.textContent = data.currentAccountTag || '-';
        const nextTarget = document.getElementById('promo-next-target');
        if (nextTarget) nextTarget.textContent = data.currentTargetName || '-';

        startPromoCountdown(data.nextExecutionAt);
    } catch (_) {}
}

// ─── Akun Token Pool ──────────────────────────────────────────

async function loadPromoTokens() {
    try {
        const tokens = await fetch('/api/promo/tokens').then(r => r.json());
        _cachedPromoTokens = tokens || [];
        const container = document.getElementById('promo-tokens-container');
        const badgeCount = document.getElementById('badge-promo-tokens');
        if (badgeCount) badgeCount.textContent = _cachedPromoTokens.length;

        if (!container) return;
        if (!_cachedPromoTokens.length) {
            container.innerHTML = `
                <div style="grid-column: 1/-1; text-align:center; padding:36px; background:rgba(255,255,255,0.02); border:1px dashed var(--border-color); border-radius:12px;">
                    <i class='bx bx-key' style="font-size:2.4rem; color:var(--text-secondary); margin-bottom:8px; display:block;"></i>
                    <div style="font-weight:600; margin-bottom:4px;">Belum Ada Akun Token Promo</div>
                    <p style="font-size:0.85rem; color:var(--text-secondary); margin-bottom:14px;">Tambahkan akun token Discord Anda atau import langsung dari token mirror yang sudah berjalan.</p>
                    <button class="btn-primary" onclick="window.openModal('modal-promo-add-token')">
                        <i class='bx bx-plus'></i> Tambah Token Sekarang
                    </button>
                </div>
            `;
            return;
        }

        container.innerHTML = _cachedPromoTokens.map(t => {
            const isReady = t.status === 'READY';
            const isError = t.status === 'ERROR' || t.status === 'INVALID_TOKEN' || t.status === 'BANNED';
            const isRateLimited = t.status === 'RATE_LIMITED' || t.status === 'COOLDOWN';

            let statusColor = '#94a3b8';
            if (isReady) statusColor = '#10b981';
            else if (isRateLimited) statusColor = '#f59e0b';
            else if (isError) statusColor = '#ef4444';

            const hourlyLimit = 10;
            const dailyLimit = 40;
            const hourlyPct = Math.min(Math.round(((t.hourlyCount || 0) / hourlyLimit) * 100), 100);
            const dailyPct = Math.min(Math.round(((t.dailyCount || 0) / dailyLimit) * 100), 100);

            const avatarSrc = t.avatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(t.username || t.name || 'Bot')}&background=0ea5e9&color=fff`;

            return `
                <div class="promo-token-card">
                    <div class="promo-token-header">
                        <img src="${avatarSrc}" class="promo-avatar" onerror="this.src='https://ui-avatars.com/api/?name=Discord&background=334155&color=fff'">
                        <div class="promo-token-meta">
                            <div class="promo-token-tag" title="${escapeHtml(t.tag || t.name)}">${escapeHtml(t.tag || t.name)}</div>
                            <div class="promo-token-sub">${escapeHtml(t.maskedToken || '••••••••')} (${t.guildCount || 0} server)</div>
                        </div>
                        <span class="badge" style="background:${statusColor}22; color:${statusColor}; border:1px solid ${statusColor}44; font-size:0.75rem;">
                            ${t.status}
                        </span>
                    </div>

                    <div class="promo-quota-box">
                        <div class="promo-quota-row">
                            <span>Kuota 1 Jam:</span>
                            <b>${t.hourlyCount || 0} / ${hourlyLimit}</b>
                        </div>
                        <div class="promo-quota-bar">
                            <div class="promo-quota-fill ${hourlyPct > 80 ? 'warn' : ''}" style="width:${hourlyPct}%"></div>
                        </div>

                        <div class="promo-quota-row" style="margin-top:4px;">
                            <span>Kuota Hari Ini:</span>
                            <b>${t.dailyCount || 0} / ${dailyLimit}</b>
                        </div>
                        <div class="promo-quota-bar">
                            <div class="promo-quota-fill ${dailyPct > 80 ? 'warn' : ''}" style="width:${dailyPct}%"></div>
                        </div>
                    </div>

                    ${t.errorMsg ? `<div style="font-size:0.75rem; color:#ef4444; background:rgba(239,68,68,0.1); padding:6px 8px; border-radius:6px;">⚠️ ${escapeHtml(t.errorMsg)}</div>` : ''}

                    <div style="display:flex; justify-content:space-between; align-items:center; padding-top:6px; border-top:1px solid var(--border-color);">
                        <label class="switch" style="transform:scale(0.85);" title="Aktifkan/Nonaktifkan akun">
                            <input type="checkbox" ${t.enabled ? 'checked' : ''} onchange="window.togglePromoToken('${t.id}', this.checked)">
                            <span class="slider round"></span>
                        </label>
                        <div style="display:flex; gap:6px;">
                            <button class="btn-danger-soft" style="padding:4px 8px; font-size:0.78rem;" onclick="window.deletePromoToken('${t.id}', '${escapeHtml(t.tag || t.name)}')">
                                <i class='bx bx-trash'></i> Hapus
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    } catch (_) {}
}

async function togglePromoToken(id, enabled) {
    try {
        await fetch(`/api/promo/tokens/${id}/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled })
        });
        window.showToast?.(`Status akun diperbarui`, 'info');
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function deletePromoToken(id, tag) {
    if (!confirm(`Hapus token "${tag}" dari pool marketing?`)) return;
    try {
        await fetch(`/api/promo/tokens/${id}`, { method: 'DELETE' });
        window.showToast?.('Akun token dihapus', 'warning');
        loadPromoTokens();
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function importPromoTokens() {
    try {
        const res = await fetch('/api/promo/tokens/import', { method: 'POST' }).then(r => r.json());
        if (res.success) {
            window.showToast?.(`📥 ${res.added} akun token berhasil diimpor dari Mirror Bot! Total: ${res.total}`, 'success');
            loadPromoTokens();
            loadPromoStatus();
        } else {
            window.showToast?.('Gagal mengimpor token: ' + (res.error || 'Unknown'), 'error');
        }
    } catch (err) {
        window.showToast?.('Gagal mengimpor: ' + err.message, 'error');
    }
}

// ─── Target Server Discord (Auto DM Member) ───────────────────

async function loadPromoDmServers() {
    try {
        const servers = await fetch('/api/promo/dm-servers').then(r => r.json());
        _cachedPromoDmServers = servers || [];
        const container = document.getElementById('promo-dm-servers-container');
        const badgeCount = document.getElementById('badge-promo-dm-servers');
        if (badgeCount) badgeCount.textContent = _cachedPromoDmServers.length;

        if (!container) return;
        if (!_cachedPromoDmServers.length) {
            container.innerHTML = `
                <div style="grid-column: 1/-1; text-align:center; padding:36px; background:rgba(255,255,255,0.02); border:1px dashed var(--border-color); border-radius:12px;">
                    <i class='bx bx-bullseye' style="font-size:2.4rem; color:#38bdf8; margin-bottom:8px; display:block;"></i>
                    <div style="font-weight:600; margin-bottom:4px;">Belum Ada Target Server DM</div>
                    <p style="font-size:0.85rem; color:var(--text-secondary); margin-bottom:14px;">Tambahkan server Discord yang ingin Anda promosikan secara langsung ke DM para anggotanya.</p>
                    <div style="display:flex; justify-content:center; gap:10px;">
                        <button class="btn-ghost" onclick="window.scanPromoDmServers()">
                            <i class='bx bx-radar'></i> Pindai dari Akun (Scan)
                        </button>
                        <button class="btn-primary" onclick="window.openModal('modal-promo-add-dm-server')">
                            <i class='bx bx-plus'></i> Tambah Server Manual
                        </button>
                    </div>
                </div>
            `;
            return;
        }

        container.innerHTML = _cachedPromoDmServers.map(s => {
            const isCompleted = s.status === 'COMPLETED';
            const isRunning = s.status === 'RUNNING';
            const isScraping = s.status === 'SCRAPING';

            let statusBg = 'rgba(148,163,184,0.15)';
            let statusColor = '#94a3b8';
            if (isCompleted) { statusBg = 'rgba(16,185,129,0.15)'; statusColor = '#10b981'; }
            else if (isRunning) { statusBg = 'rgba(56,189,248,0.15)'; statusColor = '#38bdf8'; }
            else if (isScraping) { statusBg = 'rgba(245,158,11,0.15)'; statusColor = '#f59e0b'; }

            const total = s.memberCount || 0;
            const sent = s.dmSentCount || 0;
            const skipped = s.skippedCount || 0;
            const queue = s.queueCount ?? (total - sent - skipped > 0 ? total - sent - skipped : 0);
            const progressPct = total > 0 ? Math.min(100, Math.round(((sent + skipped) / total) * 100)) : 0;

            return `
                <div class="promo-server-card">
                    <div class="promo-server-header">
                        <div>
                            <div class="promo-server-name" title="${escapeHtml(s.guildName)}">
                                <i class='bx bxl-discord' style="color:#5865F2;"></i> ${escapeHtml(s.guildName)}
                            </div>
                            <div class="promo-server-sub">Guild ID: <code>${escapeHtml(s.guildId)}</code></div>
                        </div>
                        <span class="badge" style="background:${statusBg}; color:${statusColor}; border:1px solid ${statusColor}44; font-size:0.75rem;">
                            ${isScraping ? "<i class='bx bx-loader-alt bx-spin'></i> SCRAPING" : s.status}
                        </span>
                    </div>

                    <div style="margin: 12px 0 6px;">
                        <div style="display:flex; justify-content:space-between; font-size:0.78rem; color:var(--text-secondary); margin-bottom:4px;">
                            <span>Progress DM Member</span>
                            <b>${progressPct}% (${sent + skipped}/${total})</b>
                        </div>
                        <div class="promo-progress-bar">
                            <div class="promo-progress-fill" style="width: ${progressPct}%;"></div>
                        </div>
                    </div>

                    <div class="promo-server-metrics">
                        <div class="promo-metric-item">
                            <div class="promo-metric-val">${total}</div>
                            <div class="promo-metric-label">Total Member</div>
                        </div>
                        <div class="promo-metric-item">
                            <div class="promo-metric-val" style="color:#f59e0b;">${queue}</div>
                            <div class="promo-metric-label">Sisa Antrean</div>
                        </div>
                        <div class="promo-metric-item">
                            <div class="promo-metric-val" style="color:#10b981;">${sent}</div>
                            <div class="promo-metric-label">DM Terkirim</div>
                        </div>
                        <div class="promo-metric-item">
                            <div class="promo-metric-val" style="color:#94a3b8;">${skipped}</div>
                            <div class="promo-metric-label">DM Tertutup</div>
                        </div>
                    </div>

                    <div class="promo-server-footer">
                        <label class="switch" style="transform:scale(0.85);" title="Aktifkan target server ini">
                            <input type="checkbox" ${s.enabled ? 'checked' : ''} onchange="window.togglePromoDmServer('${s.id}', this.checked)">
                            <span class="slider round"></span>
                        </label>
                        <div style="display:flex; gap:6px;">
                            <button class="btn-ghost" style="padding:4px 10px; font-size:0.78rem;" title="Perbarui daftar member dari server" onclick="window.scrapePromoDmServer('${s.id}')">
                                <i class='bx bx-refresh'></i> Scrape
                            </button>
                            <button class="btn-danger-soft" style="padding:4px 8px; font-size:0.78rem;" onclick="window.deletePromoDmServer('${s.id}', '${escapeHtml(s.guildName)}')">
                                <i class='bx bx-trash'></i>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }).join('');
    } catch (_) {}
}

async function savePromoDmServer(e) {
    if (e) e.preventDefault();
    const guildId = document.getElementById('promo-dm-server-input-id')?.value.trim();
    const guildName = document.getElementById('promo-dm-server-input-name')?.value.trim();

    if (!guildId) {
        window.showToast?.('Guild / Server ID harus diisi!', 'warning');
        return;
    }

    const btn = document.getElementById('btn-save-promo-dm-server');
    if (btn) btn.disabled = true;

    try {
        const res = await fetch('/api/promo/dm-servers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId, guildName })
        }).then(r => r.json());

        if (res.success) {
            window.showToast?.(`✅ Server ${res.server?.guildName || guildId} berhasil ditambahkan! Memulai scraping member...`, 'success');
            window.closeModal?.('modal-promo-add-dm-server');
            loadPromoDmServers();
            loadPromoStatus();
        } else {
            window.showToast?.('Gagal: ' + (res.error || 'Server tidak dapat diakses token'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function deletePromoDmServer(serverId, guildName) {
    if (!confirm(`Hapus server "${guildName || serverId}" dari daftar target promosi DM?`)) return;
    try {
        await fetch(`/api/promo/dm-servers/${serverId}`, { method: 'DELETE' });
        window.showToast?.('Server target dihapus', 'warning');
        loadPromoDmServers();
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function togglePromoDmServer(serverId, enabled) {
    try {
        await fetch(`/api/promo/dm-servers/${serverId}/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled })
        });
        window.showToast?.('Status target server diperbarui', 'info');
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function scrapePromoDmServer(serverId) {
    window.showToast?.('🔍 Memulai scraping member dari server...', 'info');
    try {
        const res = await fetch(`/api/promo/dm-servers/${serverId}/scrape`, { method: 'POST' }).then(r => r.json());
        if (res.success) {
            window.showToast?.(`✅ Berhasil mengambil ${res.memberCount} member! Siap di-DM.`, 'success');
            loadPromoDmServers();
            loadPromoStatus();
        } else {
            window.showToast?.('Gagal scrape: ' + (res.error || 'Unknown error'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function scanPromoDmServers() {
    window.openModal?.('modal-promo-scan-dm-servers');
    const container = document.getElementById('promo-scan-dm-servers-list');
    if (container) {
        container.innerHTML = `
            <div style="text-align:center; padding:36px; color:var(--text-secondary);">
                <i class='bx bx-loader-alt bx-spin' style="font-size:2rem; color:#38bdf8; display:block; margin-bottom:10px;"></i>
                Memindai seluruh server yang telah dimasuki akun token promo...
            </div>
        `;
    }

    try {
        const res = await fetch('/api/promo/dm-servers/scan', { method: 'POST' }).then(r => r.json());
        if (res.success && Array.isArray(res.guilds)) {
            if (!res.guilds.length) {
                if (container) {
                    container.innerHTML = `
                        <div style="text-align:center; padding:32px; color:var(--text-secondary);">
                            <i class='bx bx-info-circle' style="font-size:2.2rem; color:#38bdf8; display:block; margin-bottom:8px;"></i>
                            <b>Tidak ada server ditemukan.</b>
                            <p style="font-size:0.85rem; margin-top:6px; color:var(--text-secondary);">Pastikan minimal 1 akun token promo sudah berstatus READY (online) dan sudah bergabung ke server Discord target.</p>
                        </div>
                    `;
                }
                return;
            }

            if (container) {
                container.innerHTML = res.guilds.map(g => {
                    const sId = String(g.id || g.guildId || '');
                    const sName = g.name || g.guildName || 'Discord Server';
                    const memberCount = g.memberCount || g.approximate_member_count || 0;
                    const iconUrl = g.iconUrl || g.icon || `https://ui-avatars.com/api/?name=${encodeURIComponent(sName)}&background=1e293b&color=38bdf8`;
                    const isAdded = g.alreadyAdded || (_cachedPromoDmServers || []).some(s => s && s.guildId === sId);

                    const safeName = escapeHtml(sName).replace(/'/g, "\\'");
                    const safeIcon = encodeURIComponent(iconUrl || '');
                    const btnHtml = isAdded
                        ? `<button class="btn-ghost" disabled style="padding:6px 12px; font-size:0.8rem; color:#10b981; border:1px solid rgba(16,185,129,0.3);"><i class='bx bx-check'></i> Sudah Ada</button>`
                        : `<button class="btn-primary" style="padding:6px 14px; font-size:0.8rem;" onclick="window.addPromoDmServerFromScan('${sId}', '${safeName}', ${memberCount}, decodeURIComponent('${safeIcon}'))"><i class='bx bx-plus'></i> Tambahkan</button>`;

                    const tokensList = Array.isArray(g.joinedTokens) && g.joinedTokens.length
                        ? `<span style="font-size:0.75rem; color:#38bdf8;">• via ${escapeHtml(g.joinedTokens.join(', '))}</span>`
                        : '';

                    return `
                        <div style="display:flex; justify-content:space-between; align-items:center; padding:12px 14px; background:rgba(255,255,255,0.03); border:1px solid var(--border-color); border-radius:10px;">
                            <div style="display:flex; align-items:center; gap:12px;">
                                <img src="${iconUrl}" style="width:40px; height:40px; border-radius:10px; object-fit:cover;" onerror="this.src='https://ui-avatars.com/api/?name=DC&background=334155&color=fff'">
                                <div>
                                    <div style="font-weight:700; font-size:0.92rem; color:#fff;">${escapeHtml(sName)}</div>
                                    <div style="font-size:0.78rem; color:var(--text-secondary); display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:2px;">
                                        <span>ID: <code>${sId}</code></span>
                                        ${memberCount ? `<span>• ~${memberCount} member</span>` : ''}
                                        ${tokensList}
                                    </div>
                                </div>
                            </div>
                            <div>${btnHtml}</div>
                        </div>
                    `;
                }).join('');
            }
        } else {
            if (container) {
                container.innerHTML = `<div style="text-align:center; padding:30px; color:#ef4444;">Gagal memindai: ${res.error || 'Unknown error'}</div>`;
            }
        }
    } catch (err) {
        if (container) {
            container.innerHTML = `<div style="text-align:center; padding:30px; color:#ef4444;">Error: ${err.message}</div>`;
        }
    }
}

async function addPromoDmServerFromScan(guildId, guildName, memberCount, iconUrl) {
    if (!guildId || guildId === 'undefined' || guildId === 'null') {
        window.showToast?.('Server ID tidak valid!', 'error');
        return;
    }

    try {
        const res = await fetch('/api/promo/dm-servers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ guildId, guildName, memberCount, icon: iconUrl })
        }).then(r => r.json());

        if (res.success) {
            window.showToast?.(`✅ Server "${guildName}" ditambahkan ke antrean DM!`, 'success');
            loadPromoDmServers();
            loadPromoStatus();
            scanPromoDmServers(); // Refresh scan list
        } else {
            window.showToast?.('Gagal: ' + (res.error || 'Error'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

// ─── Shared Live DM Inbox Hub ─────────────────────────────────

async function loadPromoInbox() {
    try {
        const inbox = await fetch('/api/promo/inbox').then(r => r.json());
        const convs = Object.values(inbox.conversations || {});
        // Urutkan dari percakapan terbaru
        convs.sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0));
        _cachedPromoInbox = convs;

        // Hitung total unread
        const totalUnread = convs.reduce((acc, c) => acc + (c.unreadCount || 0), 0);
        const badgeEl = document.getElementById('badge-promo-inbox');
        if (badgeEl) {
            badgeEl.textContent = totalUnread;
            badgeEl.style.display = totalUnread > 0 ? 'inline-block' : 'none';
        }

        renderPromoInboxList();

        // Refresh thread aktif jika sedang dibuka
        if (_activePromoConvId) {
            const activeConv = _cachedPromoInbox.find(c => c.id === _activePromoConvId);
            if (activeConv) {
                renderPromoChatMessages(activeConv.messages || []);
            }
        }
    } catch (_) {}
}

function renderPromoInboxList(filterText = '') {
    const container = document.getElementById('promo-inbox-list');
    if (!container) return;

    let list = _cachedPromoInbox;
    if (filterText && filterText.trim()) {
        const q = filterText.toLowerCase();
        list = list.filter(c =>
            (c.userName && c.userName.toLowerCase().includes(q)) ||
            (c.accountTag && c.accountTag.toLowerCase().includes(q)) ||
            (c.userId && c.userId.includes(q))
        );
    }

    if (!list.length) {
        container.innerHTML = `
            <div style="text-align:center; padding:40px 16px; color:var(--text-secondary); font-size:0.85rem;">
                <i class='bx bx-message-square-dots' style="font-size:2rem; display:block; margin-bottom:8px; opacity:0.5;"></i>
                ${filterText ? 'Tidak ada hasil percakapan' : 'Belum ada obrolan DM masuk'}
            </div>
        `;
        return;
    }

    container.innerHTML = list.map(c => {
        const isActive = c.id === _activePromoConvId ? 'active' : '';
        const unreadBadge = (c.unreadCount || 0) > 0
            ? `<span class="promo-conv-unread">${c.unreadCount}</span>`
            : '';

        const timeStr = c.lastMessageAt ? new Date(c.lastMessageAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '';
        const avatarSrc = c.userAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(c.userName || 'User')}&background=0ea5e9&color=fff`;

        return `
            <div class="promo-conv-item ${isActive}" onclick="window.selectPromoConversation('${c.id}')">
                <img src="${avatarSrc}" class="promo-conv-avatar" onerror="this.src='https://ui-avatars.com/api/?name=User&background=334155&color=fff'">
                <div class="promo-conv-info">
                    <div class="promo-conv-top">
                        <span class="promo-conv-name" title="${escapeHtml(c.userName)}">${escapeHtml(c.userName || 'Discord Member')}</span>
                        <span class="promo-conv-time">${timeStr}</span>
                    </div>
                    <div style="margin-bottom:2px;">
                        <span class="promo-conv-via-badge">via ${escapeHtml(c.accountTag || 'Akun Promo')}</span>
                    </div>
                    <div class="promo-conv-preview" title="${escapeHtml(c.lastMessage || '')}">${escapeHtml(c.lastMessage || '-')}</div>
                </div>
                ${unreadBadge}
            </div>
        `;
    }).join('');
}

function filterPromoInbox(query) {
    renderPromoInboxList(query);
}

async function selectPromoConversation(convId) {
    _activePromoConvId = convId;
    renderPromoInboxList(); // Update active highlight

    try {
        const conv = await fetch(`/api/promo/inbox/${convId}`).then(r => r.json());
        if (!conv || conv.error) {
            window.showToast?.('Gagal memuat percakapan', 'error');
            return;
        }

        const emptyView = document.getElementById('promo-chat-main-empty');
        const activeView = document.getElementById('promo-chat-main-active');
        if (emptyView) emptyView.style.display = 'none';
        if (activeView) activeView.style.display = 'flex';

        // Header info
        const nameEl = document.getElementById('promo-chat-header-name');
        const idEl = document.getElementById('promo-chat-header-id');
        const viaEl = document.getElementById('promo-chat-header-via');
        const avatarEl = document.getElementById('promo-chat-header-avatar');

        if (nameEl) nameEl.textContent = conv.userName || 'Discord User';
        if (idEl) idEl.textContent = `User ID: ${conv.userId}`;
        if (viaEl) viaEl.textContent = `via ${conv.accountTag || 'Akun Promo'}`;
        if (avatarEl) {
            avatarEl.src = conv.userAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(conv.userName || 'User')}&background=0ea5e9&color=fff`;
        }

        renderPromoChatMessages(conv.messages || []);

        // Focus reply textarea
        const replyInp = document.getElementById('promo-reply-input');
        if (replyInp) {
            replyInp.focus();
        }

        // Tandai dibaca jika sebelumnya ada unread
        if ((conv.unreadCount || 0) > 0) {
            markPromoActiveChatRead(false);
        }
    } catch (err) {
        window.showToast?.('Error memuat obrolan: ' + err.message, 'error');
    }
}

function renderPromoChatMessages(messages) {
    const container = document.getElementById('promo-chat-messages');
    if (!container) return;

    if (!messages || !messages.length) {
        container.innerHTML = `
            <div style="text-align:center; padding:30px; color:var(--text-secondary); font-size:0.85rem;">
                Belum ada pesan dalam percakapan ini
            </div>
        `;
        return;
    }

    container.innerHTML = messages.map(m => {
        const isOut = m.direction === 'outgoing';
        const bubbleClass = isOut ? 'outgoing' : 'incoming';
        const senderTag = isOut ? `(Admin via ${escapeHtml(m.senderTag || 'Bot')})` : escapeHtml(m.authorName || 'Member');
        const timeStr = m.timestamp ? new Date(m.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) : '';

        return `
            <div class="chat-msg-bubble ${bubbleClass}">
                <div class="chat-msg-sender">${senderTag}</div>
                <div class="chat-msg-text">${escapeHtml(m.content)}</div>
                <div class="chat-msg-time">${timeStr}</div>
            </div>
        `;
    }).join('');

    // Auto scroll ke paling bawah
    container.scrollTop = container.scrollHeight;
}

async function sendPromoDmReply(e) {
    if (e) e.preventDefault();
    if (!_activePromoConvId) {
        window.showToast?.('Pilih percakapan terlebih dahulu!', 'warning');
        return;
    }

    const input = document.getElementById('promo-reply-input');
    const content = input?.value.trim();
    if (!content) return;

    const btn = document.getElementById('btn-promo-send-reply');
    if (btn) btn.disabled = true;

    try {
        const res = await fetch(`/api/promo/inbox/${_activePromoConvId}/reply`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content })
        }).then(r => r.json());

        if (res.success) {
            if (input) input.value = '';
            window.showToast?.('Pesan balasan terkirim ke member!', 'success');

            // Tambahkan bubble langsung secara optimistik
            const container = document.getElementById('promo-chat-messages');
            if (container) {
                const bubble = document.createElement('div');
                bubble.className = 'chat-msg-bubble outgoing';
                bubble.innerHTML = `
                    <div class="chat-msg-sender">(Admin via ${escapeHtml(res.sentVia || 'Bot')})</div>
                    <div class="chat-msg-text">${escapeHtml(content)}</div>
                    <div class="chat-msg-time">${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</div>
                `;
                container.appendChild(bubble);
                container.scrollTop = container.scrollHeight;
            }

            loadPromoInbox();
        } else {
            window.showToast?.('Gagal membalas pesan: ' + (res.error || 'Error'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
        if (input) input.focus();
    }
}

async function markPromoActiveChatRead(showNotify = true) {
    if (!_activePromoConvId) return;
    try {
        await fetch(`/api/promo/inbox/${_activePromoConvId}/mark-read`, { method: 'POST' });
        if (showNotify) window.showToast?.('Percakapan ditandai sudah dibaca', 'info');
        loadPromoInbox();
    } catch (_) {}
}

async function deletePromoActiveChat() {
    if (!_activePromoConvId) return;
    if (!confirm('Hapus riwayat percakapan ini dari Inbox?')) return;

    try {
        await fetch(`/api/promo/inbox/${_activePromoConvId}`, { method: 'DELETE' });
        window.showToast?.('Percakapan dihapus', 'info');
        _activePromoConvId = null;

        const emptyView = document.getElementById('promo-chat-main-empty');
        const activeView = document.getElementById('promo-chat-main-active');
        if (emptyView) emptyView.style.display = 'flex';
        if (activeView) activeView.style.display = 'none';

        loadPromoInbox();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

function refreshPromoInbox() {
    loadPromoInbox();
    window.showToast?.('Inbox DM dimuat ulang', 'info');
}

// ─── Target Channel & Spintax ─────────────────────────────────

async function loadPromoTargets() {
    try {
        const targets = await fetch('/api/promo/targets').then(r => r.json());
        _cachedPromoTargets = targets || [];
        const tbody = document.getElementById('promo-targets-tbody');
        const badgeCount = document.getElementById('badge-promo-targets');
        if (badgeCount) badgeCount.textContent = _cachedPromoTargets.length;

        if (!tbody) return;
        if (!_cachedPromoTargets.length) {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; padding:32px; color:var(--text-secondary);">Belum ada target channel. Klik "Temukan Channel Otomatis" atau "Tambah Target Manual".</td></tr>`;
            return;
        }

        const now = Date.now();
        const cooldownMin = 120;
        const cooldownMs = cooldownMin * 60 * 1000;

        tbody.innerHTML = _cachedPromoTargets.map(t => {
            const timeSinceLast = now - (t.lastSentAt || 0);
            const inCooldown = timeSinceLast < cooldownMs && t.lastSentAt > 0;
            const remainingMin = Math.ceil((cooldownMs - timeSinceLast) / 60000);

            const cooldownHtml = inCooldown
                ? `<span class="badge" style="background:rgba(245,158,11,0.15); color:#f59e0b; border:1px solid rgba(245,158,11,0.3);"><i class='bx bx-time'></i> Cooldown ${remainingMin}m</span>`
                : `<span class="badge" style="background:rgba(16,185,129,0.15); color:#10b981; border:1px solid rgba(16,185,129,0.3);"><i class='bx bx-check'></i> Siap Kirim</span>`;

            return `
                <tr>
                    <td><b>${escapeHtml(t.guildName || 'Discord Server')}</b></td>
                    <td><span style="color:#38bdf8;">#${escapeHtml(t.channelName || t.channelId)}</span></td>
                    <td><code>${escapeHtml(t.channelId)}</code></td>
                    <td>${cooldownHtml}</td>
                    <td><b>${t.totalSent || 0}</b> pesan</td>
                    <td>
                        <label class="switch" style="transform:scale(0.85);">
                            <input type="checkbox" ${t.enabled ? 'checked' : ''} onchange="window.togglePromoTarget('${t.id}', this.checked)">
                            <span class="slider round"></span>
                        </label>
                    </td>
                    <td>
                        <button class="btn-danger-soft" style="padding:4px 8px; font-size:0.75rem;" onclick="window.deletePromoTarget('${t.id}', '${escapeHtml(t.channelName || t.channelId)}')">
                            <i class='bx bx-trash'></i>
                        </button>
                    </td>
                </tr>
            `;
        }).join('');
    } catch (_) {}
}

async function togglePromoTarget(id, enabled) {
    try {
        await fetch(`/api/promo/targets/${id}/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled })
        });
        window.showToast?.('Status target channel diperbarui', 'info');
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function deletePromoTarget(id, name) {
    if (!confirm(`Hapus target channel #${name}?`)) return;
    try {
        await fetch(`/api/promo/targets/${id}`, { method: 'DELETE' });
        window.showToast?.('Target channel dihapus', 'warning');
        loadPromoTargets();
        loadPromoStatus();
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

// ─── Template & Spintax Simulator Engine ────────────────────

function resolveSpintaxClient(str) {
    if (!str || typeof str !== 'string') return '';
    let result = str;
    const regex = /\{([^{}]+)\}/g;
    let iteration = 0;
    while (regex.test(result) && iteration < 20) {
        result = result.replace(regex, (match, choices) => {
            if (!choices.includes('|')) return match;
            const options = choices.split('|');
            return options[Math.floor(Math.random() * options.length)];
        });
        iteration++;
    }

    const now = new Date();
    const timeStr = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB';
    const dateStr = now.toLocaleDateString('id-ID');
    const randomCode = '#MK-' + Math.random().toString(36).substring(2, 6).toUpperCase();
    const emojis = ['🚀', '🔥', '💎', '📈', '⚡', '🎯', '✨', '🏆', '💡', '⭐', '💰', '👑'];
    const randomEmoji = emojis[Math.floor(Math.random() * emojis.length)];

    result = result
        .replace(/\{username\}/gi, 'kawan')
        .replace(/\{server\}/gi, 'Komunitas Trader VIP')
        .replace(/\{channel\}/gi, 'vip-signals')
        .replace(/\{time\}/gi, timeStr)
        .replace(/\{date\}/gi, dateStr)
        .replace(/\{random_code\}/gi, randomCode)
        .replace(/\{random_emoji\}/gi, randomEmoji);

    return result;
}

function formatDiscordPreview(text) {
    if (!text) return 'Ketik teks di atas untuk melihat pratinjau pesan Discord.';
    let html = escapeHtml(text);
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');
    html = html.replace(/__(.*?)__/g, '<u>$1</u>');
    html = html.replace(/~~(.*?)~~/g, '<del>$1</del>');
    html = html.replace(/`([^`]+)`/g, '<code style="background:rgba(0,0,0,0.3); padding:2px 4px; border-radius:4px; font-family:\'JetBrains Mono\',monospace; font-size:0.85em;">$1</code>');
    html = html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" style="color:#00aff4; text-decoration:underline;">$1</a>');
    html = html.replace(/\n/g, '<br>');
    return html;
}

function generateRandomSpintaxVariation(showToastAlert = false) {
    const textarea = document.getElementById('promo-spintax-input');
    const outputEl = document.getElementById('promo-spintax-output');
    const timeEl = document.getElementById('promo-preview-time');
    if (!textarea || !outputEl) return;

    const raw = textarea.value || '';
    if (!raw.trim()) {
        outputEl.innerHTML = '<span style="color:var(--text-secondary); font-style:italic;">Ketik teks di atas untuk melihat pratinjau pesan Discord.</span>';
        return;
    }

    const resolved = resolveSpintaxClient(raw);
    outputEl.innerHTML = formatDiscordPreview(resolved);

    if (timeEl) {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        timeEl.textContent = `Hari ini pukul ${hh}:${mm}`;
    }

    if (showToastAlert) {
        window.showToast?.('🎲 Variasi Spintax diacak ulang!', 'info');
    }
}

function selectTemplateForEditing(id, showToastMsg = false) {
    const tpl = (_cachedPromoTemplates || []).find(t => t.id === id);
    if (!tpl) return;

    _editingTemplateId = tpl.id;

    const nameInput = document.getElementById('promo-template-name-input');
    const textInput = document.getElementById('promo-spintax-input');
    const badgeStatus = document.getElementById('promo-template-status-badge');
    const saveBtnText = document.getElementById('btn-promo-save-template-text');

    if (nameInput) nameInput.value = tpl.name || '';
    if (textInput) textInput.value = tpl.content || '';

    if (badgeStatus) {
        badgeStatus.innerHTML = `<i class='bx bx-edit-alt'></i> Mengedit: ${escapeHtml(tpl.name)}`;
        badgeStatus.style.background = 'rgba(56,189,248,0.15)';
        badgeStatus.style.color = '#38bdf8';
    }

    if (saveBtnText) {
        saveBtnText.textContent = 'Simpan Perubahan Teks';
    }

    document.querySelectorAll('.promo-template-card').forEach(el => {
        if (el.dataset.id === id) {
            el.classList.add('active-template');
            el.style.border = '2px solid #38bdf8';
            el.style.background = 'rgba(56, 189, 248, 0.08)';
        } else {
            el.classList.remove('active-template');
            el.style.border = '1px solid var(--border-color)';
            el.style.background = 'rgba(255,255,255,0.03)';
        }
    });

    generateRandomSpintaxVariation(false);

    if (showToastMsg) {
        window.showToast?.(`Template "${tpl.name}" dimuat ke editor`, 'info');
    }
}

function newPromoTemplate() {
    _editingTemplateId = null;

    const nameInput = document.getElementById('promo-template-name-input');
    const textInput = document.getElementById('promo-spintax-input');
    const badgeStatus = document.getElementById('promo-template-status-badge');
    const saveBtnText = document.getElementById('btn-promo-save-template-text');

    const nextIndex = (_cachedPromoTemplates?.length || 0) + 1;
    if (nameInput) {
        nameInput.value = `Template Promosi #${nextIndex}`;
        nameInput.focus();
    }

    if (textInput && !textInput.value.trim()) {
        textInput.value = "{Halo|Hai|Permisi} kak {username}! 🔥\n\n{Mau dapat akses sinyal trading VIP real-time tanpa delay?|Lagi cari komunitas trading dengan akurasi tinggi?}\nJoin channel kami sekarang!\n\n📌 Benefit:\n- Sinyal 24/7 real-time\n- Mirror Discord & Telegram cepat\n- Edukasi & analisis mentor\n\n👉 Info & join: https://t.me/yourlink_here\n{Salam profit!|Good luck!}";
    }

    if (badgeStatus) {
        badgeStatus.innerHTML = "<i class='bx bx-plus-circle'></i> Template Baru (Belum Disimpan)";
        badgeStatus.style.background = 'rgba(16,185,129,0.15)';
        badgeStatus.style.color = '#10b981';
    }

    if (saveBtnText) {
        saveBtnText.textContent = 'Simpan Sebagai Template Baru';
    }

    document.querySelectorAll('.promo-template-card').forEach(el => {
        el.classList.remove('active-template');
        el.style.border = '1px solid var(--border-color)';
        el.style.background = 'rgba(255,255,255,0.03)';
    });

    generateRandomSpintaxVariation(false);
    window.showToast?.('Mode buat template baru aktif. Masukkan nama & teks lalu klik Simpan.', 'info');
}

async function saveCurrentPromoTemplate() {
    const nameInput = document.getElementById('promo-template-name-input');
    const textInput = document.getElementById('promo-spintax-input');
    const saveBtn = document.getElementById('btn-promo-save-template');

    const name = nameInput ? nameInput.value.trim() : '';
    const content = textInput ? textInput.value.trim() : '';

    if (!name) {
        window.showToast?.('Nama template promosi wajib diisi!', 'warning');
        nameInput?.focus();
        return;
    }
    if (!content) {
        window.showToast?.('Isi teks promosi tidak boleh kosong!', 'warning');
        textInput?.focus();
        return;
    }

    if (saveBtn) {
        saveBtn.disabled = true;
        saveBtn.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Menyimpan...";
    }

    try {
        if (_editingTemplateId) {
            const res = await fetch(`/api/promo/templates/${_editingTemplateId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, content })
            }).then(r => r.json());

            if (res.success) {
                window.showToast?.(`✅ Teks template "${name}" berhasil disimpan!`, 'success');
                await loadPromoTemplates();
                selectTemplateForEditing(_editingTemplateId, false);
            } else {
                window.showToast?.('Gagal menyimpan: ' + (res.error || 'Unknown error'), 'error');
            }
        } else {
            const res = await fetch('/api/promo/templates', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name, content })
            }).then(r => r.json());

            if (res.success && res.template) {
                _editingTemplateId = res.template.id;
                window.showToast?.(`✅ Template "${name}" berhasil dibuat & disimpan!`, 'success');
                await loadPromoTemplates();
                selectTemplateForEditing(_editingTemplateId, false);
            } else {
                window.showToast?.('Gagal membuat template: ' + (res.error || 'Unknown error'), 'error');
            }
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    } finally {
        if (saveBtn) {
            saveBtn.disabled = false;
            saveBtn.innerHTML = "<i class='bx bx-save'></i> <span id='btn-promo-save-template-text'>Simpan Perubahan Teks</span>";
        }
    }
}

async function savePromoTemplateAsNew() {
    const nameInput = document.getElementById('promo-template-name-input');
    const textInput = document.getElementById('promo-spintax-input');
    const content = textInput ? textInput.value.trim() : '';

    if (!content) {
        window.showToast?.('Isi teks promosi tidak boleh kosong!', 'warning');
        textInput?.focus();
        return;
    }

    const currentName = nameInput ? nameInput.value.trim() : 'Template Promosi';
    const suggestedName = currentName.includes('(Copy)') ? currentName : `${currentName} (Copy)`;
    const newName = prompt('Masukkan nama untuk template baru ini:', suggestedName);
    if (!newName || !newName.trim()) return;

    try {
        const res = await fetch('/api/promo/templates', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: newName.trim(), content })
        }).then(r => r.json());

        if (res.success && res.template) {
            _editingTemplateId = res.template.id;
            window.showToast?.(`✅ Template baru "${newName.trim()}" berhasil disimpan!`, 'success');
            await loadPromoTemplates();
            selectTemplateForEditing(_editingTemplateId, false);
        } else {
            window.showToast?.('Gagal menyimpan: ' + (res.error || 'Unknown error'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

async function loadPromoTemplates() {
    try {
        const templates = await fetch('/api/promo/templates').then(r => r.json());
        _cachedPromoTemplates = Array.isArray(templates) ? templates : [];
        const container = document.getElementById('promo-templates-list');
        const badgeCount = document.getElementById('badge-promo-templates');
        if (badgeCount) badgeCount.textContent = _cachedPromoTemplates.length;

        if (!container) return;
        if (!_cachedPromoTemplates.length) {
            container.innerHTML = `
                <div style="text-align:center; padding:28px 16px; color:var(--text-secondary); background:rgba(255,255,255,0.02); border:1px dashed var(--border-color); border-radius:10px;">
                    <i class='bx bx-file-blank' style="font-size:2rem; color:var(--text-secondary); display:block; margin-bottom:6px;"></i>
                    Belum ada template promosi. Klik "Buat Template Baru" untuk menambahkan.
                </div>
            `;
            return;
        }

        if (!_editingTemplateId || !_cachedPromoTemplates.some(t => t.id === _editingTemplateId)) {
            _editingTemplateId = _cachedPromoTemplates[0].id;
        }

        container.innerHTML = _cachedPromoTemplates.map(tpl => {
            const isActive = tpl.id === _editingTemplateId;
            const previewSnippet = tpl.content.substring(0, 110) + (tpl.content.length > 110 ? '...' : '');
            const borderStyle = isActive ? 'border: 2px solid #38bdf8; background: rgba(56, 189, 248, 0.08);' : 'border: 1px solid var(--border-color); background: rgba(255,255,255,0.03);';
            const activeIndicator = isActive ? `<span class="badge" style="background:#38bdf8; color:#0f172a; font-weight:700; font-size:0.7rem;"><i class='bx bx-check'></i> Sedang Diedit</span>` : '';

            return `
                <div class="promo-template-card ${isActive ? 'active-template' : ''}" data-id="${tpl.id}" style="${borderStyle} border-radius:10px; padding:12px 14px; display:flex; flex-direction:column; gap:8px; cursor:pointer; transition:all 0.2s;" onclick="window.selectTemplateForEditing('${tpl.id}', true)">
                    <div style="display:flex; justify-content:space-between; align-items:center;">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <span style="font-weight:700; font-size:0.92rem; color:var(--text-primary);">${escapeHtml(tpl.name)}</span>
                            ${activeIndicator}
                        </div>
                        <div style="display:flex; gap:6px; align-items:center;">
                            <span class="badge" style="background:rgba(168,85,247,0.15); color:#c084fc; font-size:0.75rem;">
                                Dipakai: ${tpl.useCount || 0}x
                            </span>
                            <button class="btn-icon" style="width:28px; height:28px; font-size:0.85rem;" title="Edit Teks Template" onclick="event.stopPropagation(); window.selectTemplateForEditing('${tpl.id}', true)">
                                <i class='bx bx-edit-alt'></i>
                            </button>
                            <button class="btn-icon" style="width:28px; height:28px; font-size:0.85rem; color:#ef4444;" title="Hapus Template" onclick="event.stopPropagation(); window.deletePromoTemplate('${tpl.id}', '${escapeHtml(tpl.name)}')">
                                <i class='bx bx-trash'></i>
                            </button>
                        </div>
                    </div>
                    <div style="font-size:0.82rem; color:var(--text-secondary); line-height:1.4; white-space:pre-wrap; font-family:'JetBrains Mono', monospace; background:rgba(0,0,0,0.25); padding:8px 10px; border-radius:6px; pointer-events:none;">${escapeHtml(previewSnippet)}</div>
                </div>
            `;
        }).join('');

        const activeTpl = _cachedPromoTemplates.find(t => t.id === _editingTemplateId);
        if (activeTpl) {
            const nameInput = document.getElementById('promo-template-name-input');
            const textInput = document.getElementById('promo-spintax-input');
            if (nameInput && !nameInput.value) nameInput.value = activeTpl.name;
            if (textInput && !textInput.value) textInput.value = activeTpl.content;
            generateRandomSpintaxVariation(false);
        }
    } catch (_) {}
}

function loadTemplateToSimulator(id) {
    selectTemplateForEditing(id, true);
}

async function deletePromoTemplate(id, name) {
    if ((_cachedPromoTemplates || []).length <= 1) {
        window.showToast?.('Minimal harus ada 1 template promosi!', 'warning');
        return;
    }
    if (!confirm(`Hapus template "${name}"?`)) return;
    try {
        const res = await fetch(`/api/promo/templates/${id}`, { method: 'DELETE' }).then(r => r.json());
        if (res.success) {
            window.showToast?.('Template berhasil dihapus', 'warning');
            if (_editingTemplateId === id) {
                _editingTemplateId = null;
            }
            await loadPromoTemplates();
        } else {
            window.showToast?.('Gagal menghapus: ' + (res.error || 'Error'), 'error');
        }
    } catch (err) {
        window.showToast?.('Error: ' + err.message, 'error');
    }
}

// ─── Pengaturan Anti-Ban & Safeguard ──────────────────────────

async function loadPromoSettings() {
    try {
        const s = await fetch('/api/promo/settings').then(r => r.json());
        if (!s) return;

        if (document.getElementById('setting-campaignMode')) {
            document.getElementById('setting-campaignMode').value = s.campaignMode || 'DM_MEMBER';
        }
        if (document.getElementById('setting-dmBatchMinUsers')) {
            document.getElementById('setting-dmBatchMinUsers').value = s.dmBatchMinUsers || 3;
        }
        if (document.getElementById('setting-dmBatchMaxUsers')) {
            document.getElementById('setting-dmBatchMaxUsers').value = s.dmBatchMaxUsers || 5;
        }
        if (document.getElementById('setting-dmDelayMinSec')) {
            document.getElementById('setting-dmDelayMinSec').value = s.dmDelayMinSec || 25;
        }
        if (document.getElementById('setting-dmDelayMaxSec')) {
            document.getElementById('setting-dmDelayMaxSec').value = s.dmDelayMaxSec || 45;
        }
        if (document.getElementById('setting-dmAccountCooldownMin')) {
            document.getElementById('setting-dmAccountCooldownMin').value = s.dmAccountCooldownMin || 3;
        }
        if (document.getElementById('setting-dmAccountCooldownMax')) {
            document.getElementById('setting-dmAccountCooldownMax').value = s.dmAccountCooldownMax || 5;
        }

        if (document.getElementById('setting-hourlyLimitPerToken')) {
            document.getElementById('setting-hourlyLimitPerToken').value = s.hourlyLimitPerToken || 10;
        }
        if (document.getElementById('setting-dailyLimitPerToken')) {
            document.getElementById('setting-dailyLimitPerToken').value = s.dailyLimitPerToken || 40;
        }

        if (document.getElementById('setting-simulateTyping')) {
            document.getElementById('setting-simulateTyping').checked = s.simulateTyping !== false;
        }

        if (document.getElementById('setting-workingHoursEnabled')) {
            document.getElementById('setting-workingHoursEnabled').checked = !!s.workingHoursEnabled;
            const grid = document.getElementById('promo-working-hours-grid');
            if (grid) grid.style.display = s.workingHoursEnabled ? 'grid' : 'none';
        }
        if (document.getElementById('setting-workingHoursStart')) {
            document.getElementById('setting-workingHoursStart').value = s.workingHoursStart || 8;
        }
        if (document.getElementById('setting-workingHoursEnd')) {
            document.getElementById('setting-workingHoursEnd').value = s.workingHoursEnd || 23;
        }

        if (document.getElementById('setting-notifyOnServerCompleted')) {
            document.getElementById('setting-notifyOnServerCompleted').checked = s.notifyOnServerCompleted !== false;
        }
        if (document.getElementById('setting-notifyOnAccountLimit')) {
            document.getElementById('setting-notifyOnAccountLimit').checked = s.notifyOnAccountLimit !== false;
        }
        if (document.getElementById('setting-notifyOnIncomingDm')) {
            document.getElementById('setting-notifyOnIncomingDm').checked = s.notifyOnIncomingDm !== false;
        }
    } catch (_) {}
}

// ─── Riwayat Log Promosi ──────────────────────────────────────

async function loadPromoLogs() {
    try {
        const logs = await fetch('/api/promo/logs').then(r => r.json());
        const tbody = document.getElementById('promo-logs-tbody');
        const filterVal = document.getElementById('promo-log-filter')?.value || 'ALL';

        if (!tbody) return;
        if (!logs || !logs.length) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Belum ada riwayat pengiriman promosi.</td></tr>`;
            return;
        }

        const filtered = filterVal === 'ALL' ? logs : logs.filter(l => l.status === filterVal);

        if (!filtered.length) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Tidak ada log dengan filter ${filterVal}.</td></tr>`;
            return;
        }

        tbody.innerHTML = filtered.map(l => {
            let statusBadge = '<span class="badge" style="background:#10b98122; color:#10b981;">SUKSES</span>';
            if (l.status === 'RATE_LIMITED') statusBadge = '<span class="badge" style="background:#f59e0b22; color:#f59e0b;">RATE LIMIT</span>';
            else if (l.status === 'FAILED') statusBadge = '<span class="badge" style="background:#ef444422; color:#ef4444;">GAGAL</span>';
            else if (l.status === 'SKIPPED') statusBadge = '<span class="badge" style="background:#64748b22; color:#94a3b8;">LEWATI</span>';

            const targetDisplay = l.recipientTag
                ? `DM: <b>${escapeHtml(l.recipientTag)}</b> (${escapeHtml(l.guildName || 'Server')})`
                : `<b>${escapeHtml(l.guildName || '-')}</b> <span style="color:#38bdf8;">#${escapeHtml(l.channelName || l.channelId)}</span>`;

            return `
                <tr>
                    <td style="white-space:nowrap; font-family:'JetBrains Mono', monospace; font-size:0.8rem;">${l.timeStr}</td>
                    <td>${statusBadge}</td>
                    <td><b>${escapeHtml(l.tokenTag || '-')}</b></td>
                    <td>${targetDisplay}</td>
                    <td style="max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:0.8rem; color:var(--text-secondary);" title="${escapeHtml(l.messagePreview || '')}">
                        ${escapeHtml(l.messagePreview || '-')}
                    </td>
                    <td style="font-size:0.78rem; color:var(--text-secondary);">${escapeHtml(l.note || '')}</td>
                </tr>
            `;
        }).join('');
    } catch (_) {}
}

// ─── Auto-Discovery Scanner & Test Send ────────────────────────

async function runChannelDiscovery() {
    const tbody = document.getElementById('promo-discover-tbody');
    const countEl = document.getElementById('promo-discover-count');
    const addAllBtn = document.getElementById('btn-promo-discover-add-all');

    if (tbody) tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);"><i class='bx bx-loader-alt bx-spin' style="font-size:1.5rem; display:block; margin-bottom:8px;"></i> Memindai seluruh server yang dapat diakses...</td></tr>`;

    try {
        const res = await fetch('/api/promo/targets/discover', { method: 'POST' }).then(r => r.json());
        if (res.success && Array.isArray(res.channels)) {
            _discoveredChannelsList = res.channels;
            if (countEl) countEl.textContent = `Ditemukan ${_discoveredChannelsList.length} channel yang memiliki izin kirim pesan`;
            if (addAllBtn) addAllBtn.style.display = _discoveredChannelsList.length ? 'inline-flex' : 'none';

            if (!_discoveredChannelsList.length) {
                tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Tidak ada channel yang ditemukan. Pastikan akun token sudah masuk server tujuan.</td></tr>`;
                return;
            }

            tbody.innerHTML = _discoveredChannelsList.map((ch, idx) => {
                const checked = !ch.alreadyAdded && !ch.isRestrictedName ? 'checked' : '';
                const disabled = ch.alreadyAdded ? 'disabled' : '';
                const statusTag = ch.alreadyAdded
                    ? '<span class="badge" style="background:#64748b22; color:#94a3b8;">Sudah Ada</span>'
                    : (ch.isRestrictedName ? '<span class="badge" style="background:#f59e0b22; color:#f59e0b;">Rules/Mod</span>' : '<span class="badge" style="background:#10b98122; color:#10b981;">Tersedia</span>');

                return `
                    <tr>
                        <td><input type="checkbox" class="cb-discover-item" data-idx="${idx}" ${checked} ${disabled}></td>
                        <td><b>${escapeHtml(ch.guildName)}</b></td>
                        <td><span style="color:#38bdf8;">#${escapeHtml(ch.channelName)}</span></td>
                        <td><code>${escapeHtml(ch.channelId)}</code></td>
                        <td style="font-size:0.8rem; color:var(--text-secondary);">${escapeHtml(ch.foundViaAccount)}</td>
                        <td>${statusTag}</td>
                    </tr>
                `;
            }).join('');

            document.getElementById('promo-discover-select-all')?.addEventListener('change', (e) => {
                document.querySelectorAll('.cb-discover-item:not(:disabled)').forEach(cb => cb.checked = e.target.checked);
            });

            const btnDiscoverSubmit = document.getElementById('btn-promo-discover-submit');
            if (btnDiscoverSubmit) {
                btnDiscoverSubmit.onclick = async () => {
                    const selectedCheckboxes = document.querySelectorAll('.cb-discover-item:checked:not(:disabled)');
                    if (!selectedCheckboxes.length) {
                        window.showToast?.('Pilih setidaknya satu channel!', 'warning');
                        return;
                    }

                    let addedCount = 0;
                    for (const cb of selectedCheckboxes) {
                        const item = _discoveredChannelsList[parseInt(cb.dataset.idx)];
                        if (item) {
                            try {
                                await fetch('/api/promo/targets', {
                                    method: 'POST',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({
                                        channelId: item.channelId,
                                        channelName: item.channelName,
                                        guildName: item.guildName,
                                        notes: `Auto-discovered via ${item.foundViaAccount}`
                                    })
                                });
                                addedCount++;
                            } catch (_) {}
                        }
                    }

                    window.showToast?.(`✅ ${addedCount} channel berhasil ditambahkan ke daftar target!`, 'success');
                    window.closeModal?.('modal-promo-discover');
                    loadPromoTargets();
                    loadPromoStatus();
                };
            }
        } else {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:#ef4444;">Gagal memindai: ${res.error || 'Unknown error'}</td></tr>`;
        }
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:#ef4444;">Error: ${err.message}</td></tr>`;
    }
}

function populateTestSendModal() {
    const selToken = document.getElementById('promo-test-token-select');
    const selTarget = document.getElementById('promo-test-target-select');
    const selTemplate = document.getElementById('promo-test-template-select');

    if (selToken) {
        selToken.innerHTML = _cachedPromoTokens.filter(t => t.enabled).map(t =>
            `<option value="${t.id}">${escapeHtml(t.tag || t.name)} (${t.status})</option>`
        ).join('') || '<option value="">Tidak ada akun aktif</option>';
    }

    if (selTarget) {
        selTarget.innerHTML = _cachedPromoTargets.filter(t => t.enabled).map(t =>
            `<option value="${t.channelId}">${escapeHtml(t.guildName)} ➔ #${escapeHtml(t.channelName)}</option>`
        ).join('') || '<option value="">Tidak ada target channel aktif</option>';
    }

    if (selTemplate) {
        selTemplate.innerHTML = _cachedPromoTemplates.filter(t => t.enabled).map(t =>
            `<option value="${t.id}">${escapeHtml(t.name)}</option>`
        ).join('') || '<option value="">Tidak ada template aktif</option>';
    }
}

// ─── Attach All Functions to Window (Bulletproof Global Scope) ───
window.loadPromo = loadPromo;
window.initPromoOnce = initPromoOnce;
window.loadPromoStatus = loadPromoStatus;
window.loadPromoTokens = loadPromoTokens;
window.importPromoTokens = importPromoTokens;
window.togglePromoToken = togglePromoToken;
window.deletePromoToken = deletePromoToken;

window.loadPromoDmServers = loadPromoDmServers;
window.savePromoDmServer = savePromoDmServer;
window.deletePromoDmServer = deletePromoDmServer;
window.togglePromoDmServer = togglePromoDmServer;
window.scrapePromoDmServer = scrapePromoDmServer;
window.scanPromoDmServers = scanPromoDmServers;
window.addPromoDmServerFromScan = addPromoDmServerFromScan;

window.loadPromoInbox = loadPromoInbox;
window.renderPromoInboxList = renderPromoInboxList;
window.filterPromoInbox = filterPromoInbox;
window.selectPromoConversation = selectPromoConversation;
window.sendPromoDmReply = sendPromoDmReply;
window.markPromoActiveChatRead = markPromoActiveChatRead;
window.deletePromoActiveChat = deletePromoActiveChat;
window.refreshPromoInbox = refreshPromoInbox;

window.loadPromoTargets = loadPromoTargets;
window.togglePromoTarget = togglePromoTarget;
window.deletePromoTarget = deletePromoTarget;
window.loadPromoTemplates = loadPromoTemplates;
window.selectTemplateForEditing = selectTemplateForEditing;
window.newPromoTemplate = newPromoTemplate;
window.saveCurrentPromoTemplate = saveCurrentPromoTemplate;
window.savePromoTemplateAsNew = savePromoTemplateAsNew;
window.generateRandomSpintaxVariation = generateRandomSpintaxVariation;
window.loadTemplateToSimulator = loadTemplateToSimulator;
window.deletePromoTemplate = deletePromoTemplate;
window.loadPromoSettings = loadPromoSettings;
window.loadPromoLogs = loadPromoLogs;
window.runChannelDiscovery = runChannelDiscovery;
window.populateTestSendModal = populateTestSendModal;

// Auto-run if promo section is initially active
document.addEventListener('DOMContentLoaded', () => {
    const promoSection = document.getElementById('section-promo');
    if (promoSection && promoSection.classList.contains('active')) {
        loadPromo();
    }
});




// Auto-refresh tab channel setiap 30 detik agar selalu terupdate 24 jam
setInterval(() => {
    /* nexus_channels_tab_refresher */
    const secCh = document.getElementById('section-channels');
    if (secCh && !secCh.classList.contains('hidden') && (secCh.classList.contains('active') || secCh.style.display !== 'none')) {
        loadChannels();
    }
}, 30000);
