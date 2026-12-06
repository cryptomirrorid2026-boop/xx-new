// ============================================================
//   PUBLIC / HISTORY.JS
//   Frontend: History Forward (tarik & forward pesan lama)
// ============================================================

(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const toast = (msg, type) => {
        if (typeof window.showToast === 'function') window.showToast(msg, type || 'success');
    };

    let currentJobId = null;
    let pollTimer = null;
    let scannedChannel = null;

    // ── Load saat tab dibuka ──────────────────────────────────
    window.loadHistory = function () {
        refreshState();
        startPolling();
    };

    function startPolling() {
        stopPolling();
        pollTimer = setInterval(refreshState, 2000);
    }

    function stopPolling() {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    // ── Delay slider label ────────────────────────────────────
    const delaySlider = $('history-delay');
    if (delaySlider) {
        delaySlider.addEventListener('input', () => {
            $('history-delay-label').textContent = (delaySlider.value / 1000).toFixed(1) + ' detik';
        });
    }

    // ── Scan channel ──────────────────────────────────────────
    const btnScan = $('btn-history-scan');
    if (btnScan) {
        btnScan.addEventListener('click', async () => {
            const channelId = $('history-source-id').value.trim();
            if (!channelId) return toast('Masukkan ID Channel sumber dulu', 'error');

            btnScan.disabled = true;
            btnScan.innerHTML = "<i class='bx bx-loader-alt bx-spin'></i> Scanning...";
            const resultBox = $('history-scan-result');

            try {
                const res = await fetch('/api/history/scan', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ channelId }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Gagal scan channel');

                scannedChannel = data;
                resultBox.style.display = 'block';
                resultBox.style.borderColor = 'rgba(16,185,129,0.4)';
                resultBox.style.background = 'rgba(16,185,129,0.08)';
                const lastMsg = data.lastMessageAt
                    ? new Date(data.lastMessageAt).toLocaleString('id-ID', { hour12: false })
                    : '—';
                resultBox.innerHTML =
                    `<i class='bx bx-check-circle' style='color:#10b981;'></i> <b>Ditemukan!</b><br>` +
                    `📢 Server: <b>${esc(data.guildName)}</b><br>` +
                    `#️⃣ Channel: <b>#${esc(data.channelName)}</b>${data.isThread ? ' <span style="color:#f59e0b;">(thread)</span>' : ''}<br>` +
                    `🕐 Pesan terakhir: ${lastMsg}`;
                toast(`Channel #${data.channelName} ditemukan!`, 'success');
            } catch (err) {
                scannedChannel = null;
                resultBox.style.display = 'block';
                resultBox.style.borderColor = 'rgba(239,68,68,0.4)';
                resultBox.style.background = 'rgba(239,68,68,0.08)';
                resultBox.innerHTML = `<i class='bx bx-error-circle' style='color:#ef4444;'></i> <b>Gagal:</b> ${esc(err.message)}`;
                toast(err.message, 'error');
            } finally {
                btnScan.disabled = false;
                btnScan.innerHTML = "<i class='bx bx-search-alt'></i> Scan";
            }
        });
    }

    // ── Start job ─────────────────────────────────────────────
    const btnStart = $('btn-history-start');
    if (btnStart) {
        btnStart.addEventListener('click', async () => {
            const sourceChannelId = $('history-source-id').value.trim();
            const webhookUrl = $('history-webhook-url').value.trim();
            const threadId = $('history-thread-id').value.trim();
            const autoPing = $('history-auto-ping').value.trim();
            const stripInvites = $('history-strip-invites').checked;
            const timestampMode = $('history-ts-mode')?.value || 'subtext';
            const limit = parseInt($('history-limit').value, 10);
            const delayMs = parseInt($('history-delay').value, 10);

            if (!sourceChannelId) return toast('ID Channel sumber wajib diisi', 'error');
            if (!webhookUrl) return toast('Webhook URL tujuan wajib diisi', 'error');
            if (!webhookUrl.includes('discord.com/api/webhooks/')) return toast('Format Webhook URL tidak valid', 'error');

            const label = scannedChannel ? `#${scannedChannel.channelName} (${scannedChannel.guildName})` : sourceChannelId;
            if (!confirm(`Mulai forward ${limit === 0 ? 'SEMUA' : limit} pesan dari ${label}?\n\nPesan akan dikirim berurutan dari yang paling lama ke channel tujuan.`)) return;

            btnStart.disabled = true;
            try {
                const res = await fetch('/api/history/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        sourceChannelId, webhookUrl, threadId, autoPing, stripInvites,
                        timestampMode, limit, delayMs,
                        targetLabel: label,
                    }),
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Gagal memulai job');

                currentJobId = data.jobId;
                toast('History forward dimulai! Mengambil pesan...', 'success');
                startPolling();
                refreshState();
            } catch (err) {
                toast(err.message, 'error');
            } finally {
                btnStart.disabled = false;
            }
        });
    }

    // ── Pause / Resume / Stop ─────────────────────────────────
    const btnPause = $('btn-history-pause');
    const btnResume = $('btn-history-resume');
    const btnStop = $('btn-history-stop');

    if (btnPause) btnPause.addEventListener('click', () => jobAction('pause'));
    if (btnResume) btnResume.addEventListener('click', () => jobAction('resume'));
    if (btnStop) btnStop.addEventListener('click', () => {
        if (!confirm('Hentikan job ini? Pesan yang sudah terkirim tidak akan dihapus.')) return;
        jobAction('stop');
    });

    async function jobAction(action) {
        if (!currentJobId) return;
        try {
            const res = await fetch(`/api/history/${action}/${currentJobId}`, { method: 'POST' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Aksi gagal');
            refreshState();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // ── Refresh state dari server ─────────────────────────────
    async function refreshState() {
        try {
            const res = await fetch('/api/history/state');
            if (!res.ok) return;
            const data = await res.json();
            renderState(data);
        } catch (_) { /* abaikan error polling */ }
    }

    function renderState(data) {
        const active = data.active;
        const wrap = $('history-progress-wrap');
        const badge = $('history-active-badge');

        // Statistik
        if (active) {
            currentJobId = active.id;
            $('history-stat-sent').textContent = active.sent;
            $('history-stat-failed').textContent = active.failed;
            $('history-stat-skipped').textContent = active.skipped;
            $('history-stat-total').textContent = active.totalToSend || active.totalFetched;

            const total = active.totalToSend || active.totalFetched;
            const sendingPhase = active.totalToSend > 0;
            const done = sendingPhase ? (active.sent + active.failed + active.skipped) : 0;
            const pct = sendingPhase && total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

            wrap.style.display = 'block';
            $('history-progress-fill').style.width = pct + '%';
            $('history-progress-pct').textContent = pct + '%';

            let label = '';
            if (active.status === 'running') {
                label = total > 0
                    ? `📤 Forward ke ${esc(active.targetLabel)} — ${done}/${total}`
                    : `📥 Mengambil pesan... (${active.totalFetched} terambil)`;
            } else if (active.status === 'paused') {
                label = `⏸️ Dijeda — ${done}/${total}`;
            } else if (active.status === 'done') {
                label = `✅ Selesai — ${active.sent} terkirim`;
            } else if (active.status === 'stopped') {
                label = `⏹️ Dihentikan — ${active.sent} terkirim`;
            } else if (active.status === 'error') {
                label = `❌ Error: ${esc(active.error || 'tidak diketahui')}`;
            }
            $('history-progress-label').innerHTML = label;

            let sub = `Sumber: ${esc(active.sourceLabel)}`;
            if (active.currentText && active.status === 'running') sub += ` • Terakhir: "${esc(active.currentText)}"`;
            if (active.etaSeconds != null && active.status === 'running') sub += ` • ETA ±${formatDur(active.etaSeconds)}`;
            if (active.lastErrors && active.lastErrors.length > 0) {
                sub += `\n⚠️ ${active.lastErrors[active.lastErrors.length - 1]}`;
            }
            $('history-progress-sub').innerText = sub;

            // Tombol
            const running = active.status === 'running';
            const paused = active.status === 'paused';
            const finished = ['done', 'stopped', 'error'].includes(active.status);

            btnPause && (btnPause.style.display = running ? '' : 'none');
            btnResume && (btnResume.style.display = paused ? '' : 'none');
            btnStop && (btnStop.style.display = (running || paused) ? '' : 'none');
            badge && (badge.style.display = finished ? 'none' : '');
        } else {
            wrap.style.display = 'none';
            badge && (badge.style.display = 'none');
            btnPause && (btnPause.style.display = 'none');
            btnResume && (btnResume.style.display = 'none');
            btnStop && (btnStop.style.display = 'none');
        }

        // Riwayat job
        renderJobsList(data.recent || []);
    }

    function renderJobsList(jobs) {
        const list = $('history-jobs-list');
        if (!list) return;
        if (jobs.length === 0) {
            list.innerHTML = '<div style="text-align:center; color:#64748b; padding:20px; font-size:0.85rem;">Belum ada job. Mulai forward pertama kamu!</div>';
            return;
        }

        const statusMap = {
            running: { icon: 'bx-loader-alt bx-spin', color: '#38bdf8', text: 'Berjalan' },
            paused: { icon: 'bx-pause-circle', color: '#f59e0b', text: 'Dijeda' },
            done: { icon: 'bx-check-circle', color: '#10b981', text: 'Selesai' },
            stopped: { icon: 'bx-stop-circle', color: '#f97316', text: 'Dihentikan' },
            error: { icon: 'bx-error-circle', color: '#ef4444', text: 'Error' },
        };

        list.innerHTML = jobs.map(j => {
            const s = statusMap[j.status] || statusMap.done;
            const time = new Date(j.createdAt).toLocaleString('id-ID', { hour12: false });
            const errLine = (j.lastErrors && j.lastErrors.length > 0)
                ? `<div style="margin-top:4px; color:#f87171; font-size:0.7rem;">⚠️ ${esc(j.lastErrors[j.lastErrors.length - 1])}</div>` : '';
            const retryBtn = j.canRetry
                ? `<button type="button" onclick="retryHistoryJob('${j.id}')" style="margin-top:6px; padding:4px 10px; font-size:0.72rem; background:rgba(16,185,129,0.15); color:#34d399; border:1px solid rgba(16,185,129,0.35); border-radius:6px; cursor:pointer;">
                        <i class='bx bx-refresh'></i> Retry ${j.failed} pesan gagal
                   </button>` : '';
            return `
                <div style="padding:10px 12px; background:rgba(255,255,255,0.03); border:1px solid rgba(255,255,255,0.07); border-radius:8px; font-size:0.8rem;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                        <span style="color:#e2e8f0; font-weight:600; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            <i class='bx ${s.icon}' style="color:${s.color};"></i> ${esc(j.sourceLabel)}
                        </span>
                        <span style="color:${s.color}; font-size:0.72rem; white-space:nowrap; font-weight:600;">${s.text}</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; margin-top:4px; color:#64748b; font-size:0.72rem;">
                        <span>✅ ${j.sent} &nbsp; ❌ ${j.failed} &nbsp; ⏭️ ${j.skipped} &nbsp; 📦 ${j.totalToSend || j.totalFetched}</span>
                        <span>${time}</span>
                    </div>
                    ${errLine}
                    ${retryBtn}
                </div>`;
        }).join('');
    }

    // Retry pesan gagal (dipanggil dari tombol di daftar job)
    window.retryHistoryJob = async function (jobId) {
        try {
            const res = await fetch(`/api/history/retry/${jobId}`, { method: 'POST' });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Retry gagal');
            currentJobId = jobId;
            toast(`Retry ${data.retryCount} pesan gagal dimulai!`, 'success');
            refreshState();
        } catch (err) {
            toast(err.message, 'error');
        }
    };

    function formatDur(sec) {
        if (sec < 60) return sec + ' detik';
        if (sec < 3600) return Math.round(sec / 60) + ' menit';
        return (sec / 3600).toFixed(1) + ' jam';
    }

    function esc(s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    // Berhenti polling saat pindah tab
    document.querySelectorAll('.nav-links a').forEach(link => {
        link.addEventListener('click', () => {
            if (link.getAttribute('data-target') !== 'history') stopPolling();
        });
    });
})();
