'use strict';
/* ============================================================
   MULTI-BOT SERVER BLASTER — public/blaster.js
   Kontroler Dashboard untuk pengiriman multi-bot official
   (teks & gambar acak ke seluruh channel tanpa delay) +
   penghapusan cepat selektif tanpa delay.
   ============================================================ */

(function () {
    const API = '/api/blaster';
    let _blasterInitialized = false;
    let _blasterState = null;
    let _officialBots = [];
    let _scannedGuilds = [];
    let _pollTimer = null;
    let _editingTextId = null;

    function esc(str) {
        if (!str && str !== 0) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function toast(msg, type = 'success') {
        if (typeof window.showToast === 'function') {
            window.showToast(msg, type);
        }
    }

    function updateSidebarBadge(count) {
        const badge = document.getElementById('blaster-active-badge');
        const btnDelAll = document.getElementById('btn-blast-delete-all');
        const statActive = document.getElementById('blast-stat-active-msgs');
        if (badge) {
            if (count > 0) {
                badge.textContent = count > 999 ? '999+' : String(count);
                badge.style.display = 'inline-block';
            } else {
                badge.style.display = 'none';
            }
        }
        if (btnDelAll) {
            btnDelAll.innerHTML = `<i class='bx bx-trash-alt'></i> <span>Hapus Semua Hasil (${count} Pesan)</span>`;
            btnDelAll.disabled = Boolean(_blasterState?.runtime?.isDeleting) || count === 0;
        }
        if (statActive) {
            statActive.textContent = String(count);
        }
    }

    function collectSettingsPayload() {
        const guildInput = document.getElementById('blast-guild-id-input');
        const useAllEl = document.getElementById('blast-use-all-channels');
        const textCountEl = document.getElementById('blast-text-count');
        const imageCountEl = document.getElementById('blast-image-count');
        const imageModeEl = document.getElementById('blast-image-mode');
        const spintaxEl = document.getElementById('blast-use-spintax');

        const selectedBotIds = [];
        document.querySelectorAll('.blast-bot-checkbox').forEach(cb => {
            if (cb.checked) selectedBotIds.push(cb.value);
        });

        const allBotCheckboxes = document.querySelectorAll('.blast-bot-checkbox');
        // Jika semua bot valid dicentang, simpan [] (berarti semua bot aktif) atau array spesifik
        const normalizedBotIds = (allBotCheckboxes.length > 0 && selectedBotIds.length === allBotCheckboxes.length)
            ? []
            : selectedBotIds;

        const selectedChannelIds = [];
        document.querySelectorAll('.blast-channel-checkbox').forEach(cb => {
            if (cb.checked) selectedChannelIds.push(cb.value);
        });

        return {
            guildId: guildInput ? guildInput.value.trim() : '',
            selectedBotIds: normalizedBotIds,
            useAllChannels: useAllEl ? useAllEl.checked : true,
            selectedChannelIds,
            textCount: textCountEl ? Math.max(0, parseInt(textCountEl.value, 10) || 0) : 0,
            imageCount: imageCountEl ? Math.max(0, parseInt(imageCountEl.value, 10) || 0) : 0,
            imageMode: imageModeEl ? imageModeEl.value : 'pure',
            useSpintax: spintaxEl ? spintaxEl.checked : true,
        };
    }

    async function saveBlasterSettings(silent = false) {
        const payload = collectSettingsPayload();
        const r = await fetch(`${API}/settings`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const d = await r.json();
        if (!r.ok || !d.success) {
            throw new Error(d.error || 'Gagal menyimpan pengaturan');
        }
        if (_blasterState) _blasterState.config = d.config;
        if (!silent) toast('Pengaturan Multi-Bot Blaster disimpan!', 'success');
        return d.config;
    }

    function renderBotsGrid() {
        const container = document.getElementById('blast-bots-list');
        const statBots = document.getElementById('blast-stat-bots');
        if (!container) return;

        const validCount = _officialBots.filter(b => b.valid).length;
        if (statBots) statBots.textContent = `${validCount} / ${_officialBots.length}`;

        if (!_officialBots.length) {
            container.innerHTML = `
                <div style="padding:18px; text-align:center; color:var(--text-secondary); border:1px dashed var(--border-color); border-radius:10px; font-size:0.86rem;">
                    Belum ada Official Bot Token. Klik <b>"+ Kelola Official Bots"</b> di atas untuk menambahkan minimal 1 bot token resmi.
                </div>`;
            return;
        }

        const selectedSet = new Set(_blasterState?.config?.selectedBotIds || []);
        const selectAllDefault = selectedSet.size === 0;

        container.innerHTML = _officialBots.map((b, i) => {
            const checked = b.valid && (selectAllDefault || selectedSet.has(b.id));
            return `
                <label class="blast-bot-chip ${b.valid ? '' : 'invalid'}">
                    <input type="checkbox" class="blast-bot-checkbox" value="${esc(b.id || '')}" ${checked ? 'checked' : ''} ${b.valid ? '' : 'disabled'}>
                    ${b.avatar
                        ? `<img src="${esc(b.avatar)}" alt="">`
                        : `<i class='bx bxl-discord' style="font-size:1.3rem; color:#5865f2;"></i>`}
                    <div class="blast-bot-meta">
                        <strong>${esc(b.username || `Bot #${i + 1}`)}</strong>
                        <span>${b.valid ? '🟢 Ready' : '🔴 Error'}</span>
                    </div>
                </label>`;
        }).join('');
    }

    function renderChannelsGrid() {
        const container = document.getElementById('blast-channels-grid');
        const useAllEl = document.getElementById('blast-use-all-channels');
        const manualToolbar = document.getElementById('blast-channels-manual-bar');
        const statCh = document.getElementById('blast-stat-channels');
        if (!container || !_blasterState) return;

        const cfg = _blasterState.config;
        const channels = cfg.scannedChannels || [];
        const useAll = useAllEl ? useAllEl.checked : Boolean(cfg.useAllChannels);
        const selectedSet = new Set(cfg.selectedChannelIds || []);
        const searchTerm = (document.getElementById('blast-channel-search')?.value || '').trim().toLowerCase();

        if (manualToolbar) {
            manualToolbar.style.display = useAll ? 'none' : 'flex';
        }
        if (statCh) {
            statCh.textContent = useAll
                ? (channels.length ? `${channels.length} (Semua)` : 'Auto-Scan')
                : String(selectedSet.size);
        }

        if (!channels.length) {
            container.innerHTML = `
                <div style="padding:18px; text-align:center; color:var(--text-secondary); font-size:0.84rem;">
                    Belum ada channel di-scan. Pilih atau masukkan ID Server lalu klik <b>Scan Channel Server</b>.
                </div>`;
            return;
        }

        const filtered = searchTerm
            ? channels.filter(c => c.name.toLowerCase().includes(searchTerm) || (c.categoryName || '').toLowerCase().includes(searchTerm) || c.id.includes(searchTerm))
            : channels;

        if (!filtered.length) {
            container.innerHTML = `<div style="padding:14px; text-align:center; color:var(--text-secondary); font-size:0.84rem;">Tidak ada channel yang cocok dengan pencarian "${esc(searchTerm)}".</div>`;
            return;
        }

        // Group by category
        const groups = new Map();
        for (const ch of filtered) {
            const cat = ch.categoryName || 'Tanpa Kategori';
            if (!groups.has(cat)) groups.set(cat, []);
            groups.get(cat).push(ch);
        }

        let html = '';
        for (const [catName, list] of groups.entries()) {
            html += `<div class="blast-ch-group">
                <div class="blast-ch-group-title"><i class='bx bx-folder'></i> ${esc(catName)} <span>(${list.length})</span></div>
                <div class="blast-ch-items">`;
            for (const ch of list) {
                const isChecked = useAll || selectedSet.has(ch.id);
                html += `
                    <label class="blast-ch-chip ${useAll ? 'auto-mode' : ''}" title="${esc(ch.id)}">
                        <input type="checkbox" class="blast-channel-checkbox" value="${esc(ch.id)}" ${isChecked ? 'checked' : ''} ${useAll ? 'disabled' : ''}>
                        <span>#${esc(ch.name)}</span>
                    </label>`;
            }
            html += `</div></div>`;
        }
        container.innerHTML = html;
    }

    function renderTextsList() {
        const container = document.getElementById('blast-texts-list');
        const badge = document.getElementById('blast-texts-badge');
        const statTexts = document.getElementById('blast-stat-texts');
        if (!container || !_blasterState) return;

        const texts = _blasterState.config.texts || [];
        const activeCount = texts.filter(t => t.enabled).length;
        if (badge) badge.textContent = `${activeCount} Aktif / ${texts.length} Total`;
        if (statTexts) statTexts.textContent = String(activeCount);

        if (!texts.length) {
            container.innerHTML = `
                <div style="padding:28px; text-align:center; color:var(--text-secondary); font-size:0.86rem;">
                    Belum ada template teks. Tambahkan template teks di atas (bisa 1 pesan atau banyak sekaligus).
                </div>`;
            return;
        }

        container.innerHTML = texts.map((t, idx) => `
            <div class="blast-text-item ${t.enabled ? '' : 'disabled'}" data-id="${esc(t.id)}">
                <div class="blast-text-num">#${idx + 1}</div>
                <div class="blast-text-body">
                    ${_editingTextId === t.id
                        ? `<textarea class="form-control blast-edit-text-area" data-id="${esc(t.id)}" rows="3">${esc(t.content)}</textarea>
                           <div style="display:flex; gap:6px; margin-top:6px;">
                               <button type="button" class="btn-success btn-sm blast-btn-save-edit" data-id="${esc(t.id)}" style="padding:4px 10px; font-size:0.78rem;"><i class='bx bx-check'></i> Simpan</button>
                               <button type="button" class="btn-ghost btn-sm blast-btn-cancel-edit" style="padding:4px 10px; font-size:0.78rem;">Batal</button>
                           </div>`
                        : `<div class="blast-text-preview">${esc(t.content)}</div>`
                    }
                </div>
                <div class="blast-text-actions">
                    <label class="switch" title="Aktif/Nonaktif">
                        <input type="checkbox" class="blast-toggle-text" data-id="${esc(t.id)}" ${t.enabled ? 'checked' : ''}>
                        <span class="slider round"></span>
                    </label>
                    <button type="button" class="btn-icon blast-btn-edit-text" data-id="${esc(t.id)}" title="Edit Teks" style="width:30px; height:30px;"><i class='bx bx-edit-alt'></i></button>
                    <button type="button" class="btn-danger btn-sm blast-btn-del-text" data-id="${esc(t.id)}" title="Hapus" style="padding:5px 8px;"><i class='bx bx-trash'></i></button>
                </div>
            </div>`).join('');
    }

    function renderImagesGrid() {
        const container = document.getElementById('blast-images-grid');
        const badge = document.getElementById('blast-images-badge');
        const statImgs = document.getElementById('blast-stat-images');
        if (!container || !_blasterState) return;

        const images = _blasterState.config.images || [];
        const activeCount = images.filter(i => i.enabled).length;
        if (badge) badge.textContent = `${activeCount} Aktif / ${images.length} Total`;
        if (statImgs) statImgs.textContent = String(activeCount);

        if (!images.length) {
            container.innerHTML = `
                <div style="grid-column:1/-1; padding:28px; text-align:center; color:var(--text-secondary); font-size:0.86rem;">
                    Belum ada template gambar. Unggah banyak gambar sekaligus di area atas atau tambahkan lewat URL.
                </div>`;
            return;
        }

        container.innerHTML = images.map(img => `
            <div class="blast-img-card ${img.enabled ? '' : 'disabled'}" data-id="${esc(img.id)}">
                <div class="blast-img-thumb-wrap">
                    <img src="${esc(img.url)}" alt="${esc(img.originalName)}" loading="lazy" onerror="this.style.opacity='0.3';">
                    <label class="switch blast-img-switch" title="Aktif/Nonaktif">
                        <input type="checkbox" class="blast-toggle-img" data-id="${esc(img.id)}" ${img.enabled ? 'checked' : ''}>
                        <span class="slider round"></span>
                    </label>
                    <button type="button" class="blast-img-del blast-btn-del-img" data-id="${esc(img.id)}" title="Hapus Gambar"><i class='bx bx-x'></i></button>
                </div>
                <div class="blast-img-meta">
                    <div class="blast-img-name" title="${esc(img.originalName)}">${esc(img.originalName)}</div>
                    <div style="display:flex; gap:4px; margin-top:4px;">
                        <input type="text" class="form-control blast-img-caption-input" data-id="${esc(img.id)}" value="${esc(img.caption || '')}" placeholder="Caption opsional..." style="padding:4px 8px; font-size:0.75rem;">
                        <button type="button" class="btn-secondary btn-sm blast-btn-save-img-caption" data-id="${esc(img.id)}" title="Simpan Caption" style="padding:4px 7px;"><i class='bx bx-save'></i></button>
                    </div>
                </div>
            </div>`).join('');
    }

    function renderBatchesAndLogs() {
        const batchesBody = document.getElementById('blast-batches-tbody');
        const logsBody = document.getElementById('blast-logs-list');
        if (!_blasterState) return;

        if (batchesBody) {
            const batches = _blasterState.batches || [];
            if (!batches.length) {
                batchesBody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:22px; color:var(--text-secondary);">Belum ada riwayat pengiriman.</td></tr>`;
            } else {
                batchesBody.innerHTML = batches.slice(0, 20).map(b => {
                    const t = new Date(b.startedAt).toLocaleString('id-ID', { hour12: false });
                    const dur = ((b.durationMs || 0) / 1000).toFixed(2) + 's';
                    return `
                        <tr>
                            <td style="font-size:0.8rem;">${esc(t)}</td>
                            <td style="font-size:0.82rem;"><strong>${esc(b.guildName || b.guildId)}</strong></td>
                            <td style="font-size:0.82rem;">
                                <span style="color:#38bdf8;">${b.sentText} teks</span> +
                                <span style="color:#a855f7;">${b.sentImage} gambar</span>
                                ${b.failed > 0 ? `<span style="color:#f87171;">(${b.failed} gagal)</span>` : ''}
                            </td>
                            <td style="font-family:monospace; font-size:0.82rem;">⚡ ${dur}</td>
                            <td>
                                ${b.activeCount > 0
                                    ? `<span class="tag" style="background:rgba(16,185,129,0.12); color:#10b981;">${b.activeCount} Aktif</span>`
                                    : `<span class="tag" style="background:rgba(148,163,184,0.12); color:#94a3b8;">Sudah Dihapus</span>`
                                }
                            </td>
                            <td>
                                ${b.activeCount > 0
                                    ? `<button type="button" class="btn-danger btn-sm blast-btn-del-batch" data-batch="${esc(b.batchId)}" style="padding:4px 10px; font-size:0.78rem;"><i class='bx bx-trash'></i> Hapus (${b.activeCount})</button>`
                                    : `<span style="color:var(--text-secondary); font-size:0.78rem;">—</span>`
                                }
                            </td>
                        </tr>`;
                }).join('');
            }
        }

        if (logsBody) {
            const logs = _blasterState.logs || [];
            if (!logs.length) {
                logsBody.innerHTML = `<div style="padding:20px; text-align:center; color:var(--text-secondary); font-size:0.85rem;">Belum ada log aktivitas blaster.</div>`;
            } else {
                logsBody.innerHTML = logs.slice(0, 35).map(l => {
                    const color = l.status === 'SUCCESS' ? '#10b981' : (l.status === 'DELETED' ? '#f59e0b' : '#38bdf8');
                    return `
                        <div class="blast-log-row">
                            <span class="blast-log-time">${esc(l.time)}</span>
                            <span class="blast-log-badge" style="color:${color};">[${esc(l.status)}]</span>
                            <span class="blast-log-msg"><b>${esc(l.summary)}</b> ${l.detail ? `<small style="color:var(--text-secondary);">— ${esc(l.detail)}</small>` : ''}</span>
                        </div>`;
                }).join('');
            }
        }
    }

    function renderRuntimeProgress() {
        const rt = _blasterState?.runtime || {};
        const btnSend = document.getElementById('btn-blast-send');
        const btnAbort = document.getElementById('btn-blast-abort');
        const wrap = document.getElementById('blast-progress-wrap');
        const fill = document.getElementById('blast-progress-fill');
        const label = document.getElementById('blast-progress-label');
        const pctEl = document.getElementById('blast-progress-pct');

        if (btnSend) {
            btnSend.disabled = Boolean(rt.isRunning || rt.isDeleting);
            btnSend.innerHTML = rt.isRunning
                ? `<i class='bx bx-loader-alt bx-spin'></i> <span>Mengirim Tanpa Delay...</span>`
                : `<i class='bx bx-rocket'></i> <span>Kirim Sekarang (Tanpa Delay)</span>`;
        }
        if (btnAbort) {
            btnAbort.style.display = rt.isRunning ? 'inline-flex' : 'none';
        }
        if (wrap) {
            if (rt.isRunning && rt.progress) {
                wrap.style.display = 'block';
                const p = rt.progress;
                const pct = p.total > 0 ? Math.min(100, Math.round(((p.sent + p.failed) / p.total) * 100)) : 0;
                if (fill) fill.style.width = `${pct}%`;
                if (pctEl) pctEl.textContent = `${pct}%`;
                if (label) {
                    label.textContent = `⚡ Mengirim paralel via ${p.botsCount} Bot ke ${p.channelsCount} Channel — ${p.sent}/${p.total} terkirim (${p.sentText} teks, ${p.sentImage} gambar)`;
                }
            } else {
                wrap.style.display = 'none';
            }
        }
    }

    function applyConfigToInputs() {
        if (!_blasterState) return;
        const cfg = _blasterState.config;
        const guildInp = document.getElementById('blast-guild-id-input');
        const useAllEl = document.getElementById('blast-use-all-channels');
        const textCntEl = document.getElementById('blast-text-count');
        const imgCntEl = document.getElementById('blast-image-count');
        const imgModeEl = document.getElementById('blast-image-mode');
        const spintaxEl = document.getElementById('blast-use-spintax');

        if (guildInp && !guildInp.matches(':focus')) guildInp.value = cfg.guildId || '';
        if (useAllEl) useAllEl.checked = cfg.useAllChannels !== false;
        if (textCntEl && !textCntEl.matches(':focus')) textCntEl.value = cfg.textCount ?? 10;
        if (imgCntEl && !imgCntEl.matches(':focus')) imgCntEl.value = cfg.imageCount ?? 5;
        if (imgModeEl) imgModeEl.value = cfg.imageMode || 'pure';
        if (spintaxEl) spintaxEl.checked = cfg.useSpintax !== false;
    }

    function renderAll() {
        applyConfigToInputs();
        renderBotsGrid();
        renderChannelsGrid();
        renderTextsList();
        renderImagesGrid();
        renderBatchesAndLogs();
        renderRuntimeProgress();
        updateSidebarBadge(_blasterState?.runtime?.activeMessageCount || 0);
    }

    async function loadBlasterState() {
        try {
            const [stateRes, botsRes] = await Promise.all([
                fetch(`${API}/state`).then(r => r.json()),
                fetch(`${API}/bots`).then(r => r.json()),
            ]);
            _blasterState = stateRes;
            _officialBots = Array.isArray(botsRes) ? botsRes : [];
            renderAll();

            if (_blasterState?.runtime?.isRunning) startRunningPoll();
            else stopRunningPoll();
        } catch (err) {
            console.error('Failed to load blaster state:', err);
        }
    }

    function startRunningPoll() {
        if (_pollTimer) return;
        _pollTimer = setInterval(() => {
            loadBlasterState();
        }, 900);
    }

    function stopRunningPoll() {
        if (_pollTimer) {
            clearInterval(_pollTimer);
            _pollTimer = null;
        }
    }

    async function handleScanGuilds() {
        const btn = document.getElementById('btn-blast-scan-guilds');
        const sel = document.getElementById('blast-guild-select');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Scanning...`;
        }
        try {
            const d = await fetch(`${API}/guilds`).then(r => r.json());
            if (!d.success) throw new Error(d.error || 'Gagal scan server');
            _scannedGuilds = d.guilds || [];
            if (sel) {
                if (!_scannedGuilds.length) {
                    sel.innerHTML = `<option value="">-- Tidak ada server ditemukan di Bot Pool --</option>`;
                } else {
                    sel.innerHTML = `<option value="">-- Pilih Server (${_scannedGuilds.length} tersedia) --</option>` +
                        _scannedGuilds.map(g => `<option value="${esc(g.id)}" ${g.id === _blasterState?.config?.guildId ? 'selected' : ''}>${esc(g.name)} (${g.bots.length} bot) [${esc(g.id)}]</option>`).join('');
                }
            }
            toast(`Ditemukan ${_scannedGuilds.length} server dari Official Bots!`, 'success');
        } catch (err) {
            toast('Gagal scan server: ' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class='bx bx-radar'></i> <span>Scan Server</span>`;
            }
        }
    }

    async function handleScanChannels(overrideGuildId = null) {
        const inp = document.getElementById('blast-guild-id-input');
        const guildId = overrideGuildId || inp?.value?.trim();
        if (!guildId) {
            toast('Pilih atau masukkan Server (Guild ID) terlebih dahulu!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-blast-scan-channels');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Scanning...`;
        }
        try {
            const r = await fetch(`${API}/channels/scan`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ guildId }),
            });
            const d = await r.json();
            if (!r.ok || !d.success) throw new Error(d.error || 'Gagal scan channel');
            await loadBlasterState();
            toast(`Berhasil scan ${d.channels.length} channel di "${d.guildName || guildId}"!`, 'success');
        } catch (err) {
            toast('Gagal scan channel: ' + err.message, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = `<i class='bx bx-list-check'></i> <span>Scan Channel Server</span>`;
            }
        }
    }

    async function handleUploadImageFiles(fileList) {
        if (!fileList || !fileList.length) return;
        const form = new FormData();
        for (const f of fileList) {
            form.append('images', f);
        }
        const capInp = document.getElementById('blast-image-upload-caption');
        if (capInp && capInp.value.trim()) {
            form.append('caption', capInp.value.trim());
        }

        const dropLabel = document.getElementById('blast-dropzone-text');
        const oldHtml = dropLabel ? dropLabel.innerHTML : '';
        if (dropLabel) dropLabel.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> Mengunggah ${fileList.length} gambar...`;

        try {
            const r = await fetch(`${API}/images`, { method: 'POST', body: form });
            const d = await r.json();
            if (!r.ok || !d.success) throw new Error(d.error || 'Upload gagal');
            toast(`✅ ${d.addedCount} gambar berhasil ditambahkan!`, 'success');
            if (capInp) capInp.value = '';
            const fileInp = document.getElementById('blast-image-file-input');
            if (fileInp) fileInp.value = '';
            await loadBlasterState();
        } catch (err) {
            toast('Gagal upload gambar: ' + err.message, 'error');
        } finally {
            if (dropLabel) dropLabel.innerHTML = oldHtml;
        }
    }

    async function handleSendBlast() {
        try {
            await saveBlasterSettings(true);
        } catch (err) {
            toast(err.message, 'error');
            return;
        }

        const cfg = _blasterState?.config || {};
        if (!cfg.guildId) {
            toast('Pilih atau masukkan Server Target terlebih dahulu!', 'warning');
            return;
        }

        if (_blasterState) {
            _blasterState.runtime.isRunning = true;
            renderRuntimeProgress();
        }
        startRunningPoll();
        toast('🚀 Memulai kirim cepat tanpa delay via Multi-Bot!', 'info');

        try {
            const r = await fetch(`${API}/send`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(collectSettingsPayload()),
            });
            const d = await r.json();
            if (!r.ok || !d.success) throw new Error(d.error || 'Blast gagal');
            const b = d.batch;
            toast(`✅ Selesai dalam ${(b.durationMs / 1000).toFixed(2)}s: ${b.sentText} teks + ${b.sentImage} gambar terkirim!`, 'success');
        } catch (err) {
            toast('❌ Gagal kirim: ' + err.message, 'error');
        } finally {
            stopRunningPoll();
            await loadBlasterState();
        }
    }

    async function handleDeleteMessages(batchId = null) {
        const count = batchId
            ? (_blasterState?.batches?.find(b => b.batchId === batchId)?.activeCount || 0)
            : (_blasterState?.runtime?.activeMessageCount || 0);

        if (count === 0) {
            toast('Tidak ada pesan hasil blaster yang perlu dihapus.', 'info');
            return;
        }

        const msgConfirm = batchId
            ? `Hapus cepat ${count} pesan dari batch ini tanpa delay?\n\n⚠️ AMAN: Hanya pesan yang dikirim oleh Blaster yang dihapus, chat lain di channel tidak disentuh.`
            : `Hapus cepat SEMUA ${count} pesan hasil blaster tanpa delay?\n\n⚠️ AMAN: Hanya pesan yang dikirim oleh Multi-Bot Blaster yang dihapus, chat asli lain di channel tidak disentuh.`;

        if (!confirm(msgConfirm)) return;

        const btnAll = document.getElementById('btn-blast-delete-all');
        if (btnAll) {
            btnAll.disabled = true;
            btnAll.innerHTML = `<i class='bx bx-loader-alt bx-spin'></i> <span>Menghapus Tanpa Delay...</span>`;
        }

        try {
            const r = await fetch(`${API}/delete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ batchId }),
            });
            const d = await r.json();
            if (!r.ok || !d.success) throw new Error(d.error || 'Hapus gagal');
            toast(`⚡ Dihapus ${d.deleted} pesan dalam ${(d.durationMs / 1000).toFixed(2)}s!`, 'success');
        } catch (err) {
            toast('❌ Gagal hapus: ' + err.message, 'error');
        } finally {
            await loadBlasterState();
        }
    }

    function initBlasterOnce() {
        if (_blasterInitialized) return;
        _blasterInitialized = true;

        // Manage Official Bots button -> reuse Bot Pool modal
        document.getElementById('btn-blast-manage-bots')?.addEventListener('click', () => {
            document.getElementById('btn-open-botpool')?.click();
        });
        document.getElementById('btn-blast-refresh-bots')?.addEventListener('click', loadBlasterState);

        // Refresh blaster state when Bot Pool modal changes or closes
        const modalBotpool = document.getElementById('modal-botpool');
        if (modalBotpool && typeof MutationObserver !== 'undefined') {
            let wasOpen = modalBotpool.classList.contains('show');
            new MutationObserver(() => {
                const isOpen = modalBotpool.classList.contains('show');
                if (wasOpen && !isOpen) loadBlasterState();
                wasOpen = isOpen;
            }).observe(modalBotpool, { attributes: true, attributeFilter: ['class'] });
        }

        // Guild selector & scanners
        document.getElementById('btn-blast-scan-guilds')?.addEventListener('click', handleScanGuilds);
        document.getElementById('blast-guild-select')?.addEventListener('change', (e) => {
            const val = e.target.value;
            if (val) {
                const inp = document.getElementById('blast-guild-id-input');
                if (inp) inp.value = val;
                handleScanChannels(val);
            }
        });
        document.getElementById('btn-blast-scan-channels')?.addEventListener('click', () => handleScanChannels());

        // Channel All vs Manual toggle & helpers
        document.getElementById('blast-use-all-channels')?.addEventListener('change', (e) => {
            if (_blasterState) _blasterState.config.useAllChannels = e.target.checked;
            renderChannelsGrid();
        });
        document.getElementById('blast-channel-search')?.addEventListener('input', renderChannelsGrid);
        document.getElementById('btn-blast-ch-select-all')?.addEventListener('click', () => {
            document.querySelectorAll('.blast-channel-checkbox').forEach(cb => { cb.checked = true; });
            saveBlasterSettings(true).then(renderChannelsGrid);
        });
        document.getElementById('btn-blast-ch-clear-all')?.addEventListener('click', () => {
            document.querySelectorAll('.blast-channel-checkbox').forEach(cb => { cb.checked = false; });
            saveBlasterSettings(true).then(renderChannelsGrid);
        });

        // Settings & Action bar
        document.getElementById('btn-blast-save-settings')?.addEventListener('click', async () => {
            try { await saveBlasterSettings(false); renderAll(); } catch (err) { toast(err.message, 'error'); }
        });
        document.getElementById('btn-blast-send')?.addEventListener('click', handleSendBlast);
        document.getElementById('btn-blast-abort')?.addEventListener('click', async () => {
            await fetch(`${API}/abort`, { method: 'POST' });
            toast('Menghentikan proses kirim...', 'warning');
        });
        document.getElementById('btn-blast-delete-all')?.addEventListener('click', () => handleDeleteMessages(null));

        // Text bank CRUD
        document.getElementById('btn-blast-add-texts')?.addEventListener('click', async () => {
            const inp = document.getElementById('blast-text-input');
            const rawText = inp?.value?.trim();
            if (!rawText) { toast('Tulis minimal 1 template teks terlebih dahulu.', 'warning'); return; }
            try {
                const r = await fetch(`${API}/texts/bulk`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ rawText, delimiter: 'auto' }),
                });
                const d = await r.json();
                if (!r.ok || !d.success) throw new Error(d.error || 'Gagal tambah teks');
                inp.value = '';
                toast(`✅ ${d.addedCount} template teks ditambahkan!`, 'success');
                await loadBlasterState();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        document.getElementById('btn-blast-clear-texts')?.addEventListener('click', async () => {
            if (!(_blasterState?.config?.texts?.length)) return;
            if (!confirm('Hapus SEMUA template teks dari bank?')) return;
            await fetch(`${API}/texts`, { method: 'DELETE' });
            toast('Semua template teks dihapus', 'success');
            loadBlasterState();
        });

        document.getElementById('blast-texts-list')?.addEventListener('click', async (e) => {
            const delBtn = e.target.closest('.blast-btn-del-text');
            if (delBtn) {
                await fetch(`${API}/texts/${encodeURIComponent(delBtn.dataset.id)}`, { method: 'DELETE' });
                loadBlasterState();
                return;
            }
            const editBtn = e.target.closest('.blast-btn-edit-text');
            if (editBtn) {
                _editingTextId = editBtn.dataset.id;
                renderTextsList();
                return;
            }
            const cancelBtn = e.target.closest('.blast-btn-cancel-edit');
            if (cancelBtn) {
                _editingTextId = null;
                renderTextsList();
                return;
            }
            const saveEditBtn = e.target.closest('.blast-btn-save-edit');
            if (saveEditBtn) {
                const id = saveEditBtn.dataset.id;
                const area = document.querySelector(`.blast-edit-text-area[data-id="${CSS.escape(id)}"]`);
                const content = area?.value?.trim();
                if (!content) { toast('Teks tidak boleh kosong', 'warning'); return; }
                await fetch(`${API}/texts/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ content }),
                });
                _editingTextId = null;
                toast('Template teks diperbarui', 'success');
                loadBlasterState();
            }
        });

        document.getElementById('blast-texts-list')?.addEventListener('change', async (e) => {
            if (e.target.classList.contains('blast-toggle-text')) {
                const id = e.target.dataset.id;
                await fetch(`${API}/texts/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: e.target.checked }),
                });
                loadBlasterState();
            }
        });

        // Image bank Upload (Click + Drag & Drop + URL)
        const dropzone = document.getElementById('blast-image-dropzone');
        const fileInp = document.getElementById('blast-image-file-input');
        if (dropzone && fileInp) {
            dropzone.addEventListener('click', () => fileInp.click());
            fileInp.addEventListener('change', () => handleUploadImageFiles(fileInp.files));
            dropzone.addEventListener('dragover', (e) => {
                e.preventDefault();
                dropzone.classList.add('dragover');
            });
            dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
            dropzone.addEventListener('drop', (e) => {
                e.preventDefault();
                dropzone.classList.remove('dragover');
                if (e.dataTransfer?.files?.length) {
                    handleUploadImageFiles(e.dataTransfer.files);
                }
            });
        }

        document.getElementById('btn-blast-add-image-url')?.addEventListener('click', async () => {
            const inp = document.getElementById('blast-image-url-input');
            const urls = inp?.value?.trim();
            if (!urls) { toast('Masukkan minimal 1 URL gambar.', 'warning'); return; }
            const caption = document.getElementById('blast-image-upload-caption')?.value?.trim() || '';
            try {
                const r = await fetch(`${API}/images/url`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ urls, caption }),
                });
                const d = await r.json();
                if (!r.ok || !d.success) throw new Error(d.error || 'Gagal tambah URL gambar');
                inp.value = '';
                toast(`✅ ${d.addedCount} URL gambar ditambahkan!`, 'success');
                await loadBlasterState();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        document.getElementById('btn-blast-clear-images')?.addEventListener('click', async () => {
            if (!(_blasterState?.config?.images?.length)) return;
            if (!confirm('Hapus SEMUA gambar dari Bank Gambar?')) return;
            await fetch(`${API}/images`, { method: 'DELETE' });
            toast('Semua gambar dihapus', 'success');
            loadBlasterState();
        });

        document.getElementById('blast-images-grid')?.addEventListener('click', async (e) => {
            const delBtn = e.target.closest('.blast-btn-del-img');
            if (delBtn) {
                await fetch(`${API}/images/${encodeURIComponent(delBtn.dataset.id)}`, { method: 'DELETE' });
                loadBlasterState();
                return;
            }
            const saveCapBtn = e.target.closest('.blast-btn-save-img-caption');
            if (saveCapBtn) {
                const id = saveCapBtn.dataset.id;
                const capEl = document.querySelector(`.blast-img-caption-input[data-id="${CSS.escape(id)}"]`);
                await fetch(`${API}/images/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ caption: capEl?.value || '' }),
                });
                toast('Caption gambar disimpan', 'success');
                loadBlasterState();
            }
        });

        document.getElementById('blast-images-grid')?.addEventListener('change', async (e) => {
            if (e.target.classList.contains('blast-toggle-img')) {
                const id = e.target.dataset.id;
                await fetch(`${API}/images/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ enabled: e.target.checked }),
                });
                loadBlasterState();
            }
        });

        // Batch per-row delete
        document.getElementById('blast-batches-tbody')?.addEventListener('click', (e) => {
            const btn = e.target.closest('.blast-btn-del-batch');
            if (btn) handleDeleteMessages(btn.dataset.batch);
        });

        // SSE live updates
        window.addEventListener('nexus-sse', (e) => {
            const ev = e.detail;
            if (!ev) return;
            if (ev.type === 'blaster_progress' && ev.message && typeof ev.message === 'object') {
                if (_blasterState) {
                    _blasterState.runtime.isRunning = true;
                    _blasterState.runtime.progress = ev.message;
                    renderRuntimeProgress();
                }
            } else if (ev.type === 'blaster_done' || ev.type === 'blaster_deleted') {
                loadBlasterState();
            }
        });
    }

    function loadBlaster() {
        initBlasterOnce();
        loadBlasterState();
    }

    window.loadBlaster = loadBlaster;

    document.addEventListener('DOMContentLoaded', () => {
        initBlasterOnce();
        // Ambil badge jumlah pesan aktif di latar belakang (hanya jika auth tidak menahan / setelah siap)
        setTimeout(() => {
            fetch(`${API}/state`).then(r => r.ok ? r.json() : null).then(d => {
                if (d?.runtime) updateSidebarBadge(d.runtime.activeMessageCount || 0);
            }).catch(() => {});
        }, 700);
    });
})();
