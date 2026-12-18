// ============================================================
//   UTILS / HISTORYFORWARDMANAGER.JS
//   Forward massal pesan histori dari channel Discord (source)
//   ke channel Discord tujuan (webhook) — tampilan identik
//   seperti pesan aslinya (profile masking + reply quote).
//
//   Pesan dikirim BERURUTAN dari yang paling LAMA ke yang
//   paling BARU sesuai waktu asli pengiriman.
//
//   v2 — Perbaikan:
//   - Waktu asli pesan ditampilkan di dalam pesan (subtext /
//     username) karena Discord tidak bisa backdate webhook
//   - Fix axios maxBodyLength (gambar > 10MB sebelumnya gagal)
//   - Pesan > 2000 karakter dipecah jadi beberapa pesan
//   - File dipecah per-grup (max 10 file / 24 MB per pesan)
//   - Username disanitasi (kata terlarang Discord)
//   - Pesan sistem (join/pin/boost) dilewati, bukan gagal
//   - Retry 429 membangun ulang FormData (fix stream habis)
//   - Alasan kegagalan dicatat & bisa di-retry dari dashboard
// ============================================================

'use strict';

const axios    = require('axios');
const FormData = require('form-data');

const logger              = require('./logger');
const discordRegistry     = require('./discordRegistry');
const channelStore        = require('./channelStore');
const { processDiscordMedia } = require('../handlers/mediaHandler');

// Lazy require untuk menghindari circular dependency
// (messageHandler → channelStore → telegramManager)
let _mh = null;
function messageHandler() {
  if (!_mh) _mh = require('../handlers/messageHandler');
  return _mh;
}

const DISCORD_FETCH_BATCH   = 100;               // max per fetch API Discord
const MAX_CONTENT_LEN       = 1900;              // margin aman dari limit 2000
const MAX_FILES_PER_MSG     = 10;
const MAX_BYTES_PER_MSG     = 24 * 1024 * 1024;  // margin aman dari limit 25 MB

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── Helpers ────────────────────────────────────────────────

// Discord menolak username webhook yang mengandung kata tertentu
function sanitizeWebhookUsername(name) {
  let n = String(name || 'User');
  n = n.replace(/discord/gi, 'dіscord')   // і = Cyrillic (U+0456), tampak sama
       .replace(/clyde/gi,    'clydе');   // е = Cyrillic (U+0435)
  n = n.trim();
  if (!n) n = 'User';
  return n.substring(0, 80);
}

// Format waktu asli seperti tampilan Discord: "12/4/26, 7:33 PM"
function formatOriginalTime(ts) {
  try {
    return new Date(ts).toLocaleString('en-US', {
      timeZone: 'Asia/Jakarta',
      month: 'numeric', day: 'numeric', year: '2-digit',
      hour: 'numeric', minute: '2-digit', hour12: true,
    });
  } catch {
    return new Date(ts).toLocaleString();
  }
}

// Pecah teks panjang menjadi potongan <= maxLen (utamakan potong di newline/spasi)
function splitText(text, maxLen = MAX_CONTENT_LEN) {
  if (!text) return [];
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.5) cut = remaining.lastIndexOf(' ', maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n+/, '');
  }
  if (remaining.trim() !== '' || chunks.length === 0) chunks.push(remaining);
  return chunks.filter(c => c !== '');
}

// Kelompokkan file agar tiap pesan <= 10 file dan <= 24 MB
function chunkFiles(files) {
  const groups = [];
  let cur = [], bytes = 0;
  for (const f of files) {
    const size = f.attachment?.length || 0;
    if (cur.length >= MAX_FILES_PER_MSG || bytes + size > MAX_BYTES_PER_MSG) {
      groups.push(cur);
      cur = []; bytes = 0;
    }
    cur.push(f);
    bytes += size;
  }
  if (cur.length) groups.push(cur);
  return groups;
}

// Hanya pesan biasa & reply yang boleh diforward (selain itu pesan sistem)
function isForwardableType(message) {
  const t = message.type;
  return t === undefined || t === null || t === 0 || t === 19 || t === 'DEFAULT' || t === 'REPLY';
}

class HistoryForwardManager {
  constructor() {
    this.pushEvent = null;
    this.jobs = new Map(); // jobId -> job state
    this.activeJobId = null;
    this._jobSeq = 0;
  }

  setPushEventFn(fn) { this.pushEvent = fn; }

  _emit(type, message) {
    try { this.pushEvent && this.pushEvent(type, message); } catch (_) {}
  }

  // ──────────────────────────────────────────────────────────
  //  SCAN — ambil info channel + cek akses baca
  // ──────────────────────────────────────────────────────────
  async scanChannel(channelId) {
    const channel = await discordRegistry.findChannel(String(channelId).trim());
    if (!channel) {
      throw new Error('Channel tidak ditemukan. Pastikan ID benar & salah satu akun Discord punya akses.');
    }
    const isText = typeof channel.isTextBased === 'function'
      ? channel.isTextBased()
      : (channel.type === 0 || channel.type === 5 || channel.type === 10 || channel.type === 11 || channel.type === 12);
    if (!isText) throw new Error('Channel bukan channel teks.');

    // Ambil 1 pesan terakhir untuk cek akses baca
    let lastMessage = null;
    try {
      const batch = await channel.messages.fetch({ limit: 1 });
      lastMessage = batch.first() || null;
    } catch (err) {
      throw new Error(`Tidak bisa membaca pesan: ${err.message?.substring(0, 120)}`);
    }

    const guildName = channel.guild?.name || '(DM / tidak diketahui)';
    const chanName  = channel.name || channelId;
    return {
      channelId: channel.id,
      channelName: chanName,
      guildId: channel.guild?.id || null,
      guildName,
      isThread: typeof channel.isThread === 'function' ? channel.isThread() : false,
      lastMessageAt: lastMessage ? new Date(lastMessage.createdTimestamp).toISOString() : null,
      channelCreatedAt: channel.createdAt ? channel.createdAt.toISOString() : null,
    };
  }

  // ──────────────────────────────────────────────────────────
  //  JOB MANAGEMENT
  // ──────────────────────────────────────────────────────────
  getState() {
    const active = this.activeJobId ? this.jobs.get(this.activeJobId) : null;
    const recent = Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20)
      .map(j => this._publicJob(j));
    return {
      active: active ? this._publicJob(active) : null,
      recent,
    };
  }

  _publicJob(job) {
    const finished = ['done', 'stopped', 'error'].includes(job.status);
    return {
      id: job.id,
      sourceChannelId: job.sourceChannelId,
      sourceLabel: job.sourceLabel,
      targetLabel: job.targetLabel,
      status: job.status, // 'running' | 'paused' | 'stopped' | 'done' | 'error'
      totalFetched: job.totalPlanned || (job.messages?.length ?? 0) || job.fetchCount || 0,
      totalToSend: job.totalPlanned || 0,
      sent: job.sent,
      failed: job.failed,
      skipped: job.skipped,
      currentText: job.currentText || '',
      error: job.error || null,
      lastErrors: job.lastErrors || [],
      canRetry: finished && (job.failedIds?.length || 0) > 0,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      etaSeconds: this._estimateEta(job),
    };
  }

  _estimateEta(job) {
    if (job.status !== 'running' || job.sent < 3) return null;
    const elapsed = Date.now() - job.startedAt;
    const processed = job.sent + job.failed + job.skipped;
    const remaining = (job.totalPlanned || 0) - processed;
    if (remaining <= 0) return 0;
    const perMsg = elapsed / Math.max(1, processed);
    return Math.round((remaining * perMsg) / 1000);
  }

  getJob(id) {
    const job = this.jobs.get(id);
    return job ? this._publicJob(job) : null;
  }

  pauseJob(id) {
    const job = this._requireJob(id);
    if (job.status !== 'running') return { success: false, error: 'Job tidak sedang berjalan' };
    job.status = 'paused';
    this._emit('warning', `⏸️ History forward <b>${job.sourceLabel}</b> dijeda (${job.sent} terkirim)`);
    return { success: true };
  }

  resumeJob(id) {
    const job = this._requireJob(id);
    if (job.status !== 'paused') return { success: false, error: 'Job tidak sedang dijeda' };
    job.status = 'running';
    this._emit('info', `▶️ History forward <b>${job.sourceLabel}</b> dilanjutkan`);
    return { success: true };
  }

  stopJob(id) {
    const job = this._requireJob(id);
    if (job.status === 'done' || job.status === 'stopped') return { success: false, error: 'Job sudah selesai' };
    job.stopRequested = true;
    if (job.status === 'paused') job.status = 'running'; // bangunkan loop agar berhenti
    return { success: true };
  }

  _requireJob(id) {
    const job = this.jobs.get(id);
    if (!job) throw new Error('Job tidak ditemukan');
    return job;
  }

  // ──────────────────────────────────────────────────────────
  //  START — fetch histori lalu kirim berurutan
  // ──────────────────────────────────────────────────────────
  /**
   * @param {object} opts
   *   sourceChannelId {string}  — ID channel Discord sumber
   *   webhookUrl      {string}  — URL webhook Discord tujuan
   *   threadId        {string?} — thread id tujuan (opsional)
   *   limit           {number}  — jumlah pesan (0 = semua)
   *   delayMs         {number}  — jeda antar kirim (default 1000)
   *   stripInvites    {bool}    — hapus link invite (default true)
   *   timestampMode   {string}  — 'subtext' | 'username' | 'both' | 'off'
   *   customUsername  {string?} — override nama webhook
   *   customAvatarUrl {string?} — override avatar webhook
   *   autoPing        {string?} — teks ping tambahan di akhir
   */
  async startJob(opts = {}) {
    this._assertIdle();

    const sourceChannelId = String(opts.sourceChannelId || '').trim();
    const webhookUrl      = String(opts.webhookUrl || '').trim();
    if (!sourceChannelId) throw new Error('sourceChannelId wajib diisi');
    if (!webhookUrl)      throw new Error('webhookUrl wajib diisi');
    if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/.test(webhookUrl)) {
      throw new Error('Format Webhook URL tidak valid');
    }

    const channel = await discordRegistry.findChannel(sourceChannelId);
    if (!channel) throw new Error('Channel sumber tidak ditemukan / tidak ada akses');

    // Batas aman: maks 3000 pesan per job (0/semua juga dibatasi) agar akun user tidak ter-flag scraping
    const HISTORY_SAFE_MAX = parseInt(process.env.HISTORY_SAFE_MAX || '3000', 10);
    let limit   = Math.max(0, parseInt(opts.limit ?? 500, 10) || 0);
    if (limit === 0 || limit > HISTORY_SAFE_MAX) limit = HISTORY_SAFE_MAX;
    const delayMs = Math.min(60000, Math.max(200, parseInt(opts.delayMs ?? 1000, 10) || 1000));

    const tsMode = ['subtext', 'username', 'both', 'off'].includes(opts.timestampMode)
      ? opts.timestampMode : 'subtext';

    const job = {
      id: `hf_${Date.now()}_${++this._jobSeq}`,
      sourceChannelId,
      sourceLabel: `#${channel.name || sourceChannelId} (${channel.guild?.name || '?'})`,
      targetLabel: opts.targetLabel || webhookUrl.substring(0, 60),
      webhookUrl,
      threadId: opts.threadId ? String(opts.threadId).trim() : null,
      stripInvites: opts.stripInvites !== false,
      timestampMode: tsMode,
      customUsername: opts.customUsername || null,
      customAvatarUrl: opts.customAvatarUrl || null,
      autoPing: opts.autoPing || '',
      delayMs,
      messages: [],
      fetchCount: 0,
      totalPlanned: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
      failedIds: [],
      lastErrors: [],
      status: 'running',
      stopRequested: false,
      currentText: '',
      error: null,
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
    };

    this.jobs.set(job.id, job);
    this.activeJobId = job.id;
    // Bersihkan job lama > 50
    if (this.jobs.size > 50) {
      const sorted = Array.from(this.jobs.keys());
      for (let i = 0; i < sorted.length - 50; i++) this.jobs.delete(sorted[i]);
    }

    // Jalankan async — jangan await di sini agar API langsung respons
    this._runJob(job, channel, limit).catch(err => {
      job.status = 'error';
      job.error = err.message;
      job.finishedAt = Date.now();
      this._emit('error', `❌ History forward <b>${job.sourceLabel}</b> gagal: ${err.message?.substring(0, 100)}`);
      logger.error('HistoryForward job error', err);
    });

    return { success: true, jobId: job.id };
  }

  _assertIdle() {
    if (this.activeJobId) {
      const active = this.jobs.get(this.activeJobId);
      if (active && (active.status === 'running' || active.status === 'paused')) {
        throw new Error('Masih ada job history yang berjalan. Stop dulu sebelum mulai baru.');
      }
    }
  }

  // ── FASE 1: FETCH SEMUA PESAN ─────────────────────────────
  async _runJob(job, channel, limit) {
    this._emit('info', `📥 Mengambil histori pesan dari <b>${job.sourceLabel}</b>...`);

    const collected = [];
    let beforeId = null;
    let fetchErr = null;

    while (!job.stopRequested) {
      let batch = null;

      // Fetch dengan retry jika kena rate limit
      for (let attempt = 0; attempt < 4 && !batch; attempt++) {
        try {
          batch = await channel.messages.fetch({ limit: DISCORD_FETCH_BATCH, before: beforeId || undefined });
        } catch (err) {
          const status = err.status || err.httpStatus || err.response?.status;
          if (status === 429) {
            // Kena rate limit = sinyal bahaya: tunggu 2x lebih lama dari yang diminta Discord + minimal 30 detik
            const wait = Math.max(30000, (err.retry_after || err.retryAfter || 3) * 2000);
            logger.warn(`HistoryForward: fetch rate limited, tunggu ${wait}ms`);
            await sleep(wait);
          } else {
            fetchErr = err;
            break;
          }
        }
      }
      if (!batch) {
        if (!fetchErr) fetchErr = new Error('Gagal fetch setelah retry berulang (rate limit)');
        break;
      }
      if (batch.size === 0) break;

      const arr = Array.from(batch.values());
      collected.push(...arr);
      beforeId = arr[arr.length - 1].id;

      job.fetchCount = collected.length; // update progress fetch
      if (limit > 0 && collected.length >= limit) break;

      // Jeda acak 3–6 detik antar fetch: menarik histori cepat dengan akun user = pola scraping
      // yang memicu Discord me-reset token. Lebih lambat tapi akun tetap aman.
      await sleep(3000 + Math.floor(Math.random() * 3000));
    }

    // Potong sesuai limit
    let messages = collected;
    if (limit > 0 && messages.length > limit) messages = messages.slice(0, limit);

    // URUTKAN: paling LAMA dulu → paling BARU terakhir (sesuai waktu asli)
    messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    job.messages = messages;
    job.totalPlanned = messages.length;

    if (messages.length === 0) {
      job.status = fetchErr ? 'error' : 'done';
      job.error = fetchErr ? `Gagal fetch: ${fetchErr.message}` : null;
      job.finishedAt = Date.now();
      if (this.activeJobId === job.id) this.activeJobId = null;
      this._emit('warning', `⚠️ Tidak ada pesan ditemukan di <b>${job.sourceLabel}</b>`);
      return;
    }

    if (fetchErr) {
      this._emit('warning', `⚠️ Fetch terhenti di tengah (${fetchErr.message?.substring(0, 60)}). Melanjutkan dengan <b>${messages.length}</b> pesan yang sudah terambil.`);
    } else {
      this._emit('success', `📦 <b>${messages.length}</b> pesan berhasil diambil dari <b>${job.sourceLabel}</b>. Mulai forward...`);
    }

    await this._runSendPhase(job);
  }

  // ── FASE 2: FORWARD BERURUTAN ─────────────────────────────
  async _runSendPhase(job) {
    job.startedAt = Date.now();
    job.status = 'running';
    job.stopRequested = false;

    const messages = job.messages;

    for (let i = 0; i < messages.length; i++) {
      if (job.stopRequested) break;

      // Handle pause
      while (job.status === 'paused' && !job.stopRequested) {
        await sleep(500);
      }
      if (job.stopRequested) break;

      const msg = messages[i];
      job.currentText = (msg.content || '').replace(/\s+/g, ' ').substring(0, 80);

      // Lewati pesan sistem (join, pin, boost, dll) — bukan dihitung gagal
      if (!isForwardableType(msg)) {
        job.skipped++;
        continue;
      }

      // Lewati pesan kosong total (tanpa teks, lampiran, embed, stiker)
      const hasContent = (msg.content && msg.content.trim() !== '');
      const hasAttach  = msg.attachments && msg.attachments.size > 0;
      const hasEmbeds  = msg.embeds && msg.embeds.length > 0;
      const hasSticker = msg.stickers && msg.stickers.size > 0;
      if (!hasContent && !hasAttach && !hasEmbeds && !hasSticker) {
        job.skipped++;
        continue;
      }

      try {
        await this._sendOneMessage(job, msg);
        job.sent++;
      } catch (err) {
        job.failed++;
        job.failedIds.push(msg.id);
        const reason = (err.message || 'unknown').replace(/[<>]/g, '').substring(0, 160);
        if (!job.lastErrors.includes(reason)) job.lastErrors.push(reason);
        if (job.lastErrors.length > 5) job.lastErrors.shift();
        if (job.failed <= 3) {
          this._emit('error', `⚠️ HistoryForward: 1 pesan gagal — ${reason}`);
        }
        logger.warn(`HistoryForward: gagal kirim msg ${msg.id}: ${reason}`);
      }

      // Jeda antar pesan
      await sleep(job.delayMs);
    }

    if (job.stopRequested) {
      job.status = 'stopped';
      this._emit('warning', `⏹️ History forward <b>${job.sourceLabel}</b> dihentikan (${job.sent} terkirim, ${job.failed} gagal, ${job.skipped} dilewati)`);
    } else {
      job.status = 'done';
      const extra = job.failed > 0 ? ' Klik 🔁 Retry Gagal di riwayat job untuk kirim ulang yang gagal.' : '';
      this._emit('success', `✅ History forward <b>${job.sourceLabel}</b> SELESAI: ${job.sent} terkirim, ${job.failed} gagal, ${job.skipped} dilewati.${extra}`);
    }
    job.finishedAt = Date.now();
    job.currentText = '';
    job.messages = []; // bebaskan memori (failedIds tetap disimpan untuk retry)
    if (this.activeJobId === job.id) this.activeJobId = null;
  }

  // ── RETRY pesan yang gagal ────────────────────────────────
  async retryFailed(jobId) {
    this._assertIdle();
    const job = this._requireJob(jobId);
    if (job.status === 'running' || job.status === 'paused') {
      throw new Error('Job masih berjalan');
    }
    if (!job.failedIds?.length) throw new Error('Tidak ada pesan gagal untuk di-retry');

    const channel = await discordRegistry.findChannel(job.sourceChannelId);
    if (!channel) throw new Error('Channel sumber tidak ditemukan / tidak ada akses');

    this._emit('info', `🔁 Mengambil ulang <b>${job.failedIds.length}</b> pesan gagal dari <b>${job.sourceLabel}</b>...`);

    // Fetch ulang pesan gagal satu per satu berdasarkan ID
    const msgs = [];
    for (const id of job.failedIds) {
      try {
        const m = await channel.messages.fetch(id);
        if (m) msgs.push(m);
      } catch (_) {}
      await sleep(1500 + Math.floor(Math.random() * 1500));
    }

    if (msgs.length === 0) throw new Error('Semua pesan gagal tidak bisa diambil ulang (mungkin sudah dihapus)');

    msgs.sort((a, b) => a.createdTimestamp - b.createdTimestamp);

    // Reset counter untuk ronde retry
    job.messages = msgs;
    job.totalPlanned = msgs.length;
    job.sent = 0;
    job.failed = 0;
    job.skipped = 0;
    job.failedIds = [];
    job.lastErrors = [];
    job.error = null;
    job.status = 'running';
    job.stopRequested = false;
    job.startedAt = null;
    job.finishedAt = null;
    this.activeJobId = job.id;

    this._runSendPhase(job).catch(err => {
      job.status = 'error';
      job.error = err.message;
      job.finishedAt = Date.now();
      if (this.activeJobId === job.id) this.activeJobId = null;
      this._emit('error', `❌ Retry history forward gagal: ${err.message?.substring(0, 100)}`);
      logger.error('HistoryForward retry error', err);
    });

    return { success: true, jobId: job.id, retryCount: msgs.length };
  }

  // ──────────────────────────────────────────────────────────
  //  KIRIM SATU PESAN — format identik mirror DC→DC
  // ──────────────────────────────────────────────────────────
  async _sendOneMessage(job, message) {
    const mh = messageHandler();

    // ── Username & avatar (disanitasi agar tidak ditolak Discord)
    const rawName = job.customUsername || process.env.DC_TO_DC_CUSTOM_NAME
      || message.member?.displayName || message.author?.username || 'Nexus Mirror';
    let username = sanitizeWebhookUsername(rawName);
    const avatar = job.customAvatarUrl || process.env.DC_TO_DC_CUSTOM_AVATAR
      || message.author?.displayAvatarURL?.() || undefined;

    // ── Waktu asli pesan
    const timeStr = formatOriginalTime(message.createdTimestamp);
    if ((job.timestampMode === 'username' || job.timestampMode === 'both') && timeStr) {
      username = `${username} • ${timeStr}`.substring(0, 80);
    }

    // ── Content
    let content = message.content ? message.content.trim() : '';

    // Strip invite links
    if (job.stripInvites && content) {
      content = mh.stripDiscordInvites(content);
    }

    // Translate mentions (channel/role/user → nama di server tujuan)
    if (content !== '') {
      try {
        content = await mh.translateDcToDcMentions(message.client, content, message.guild, job.webhookUrl);
      } catch (_) { /* pakai teks asli jika translate gagal */ }
    }

    // Reply quote (jika pesan ini membalas pesan lain) — taruh paling atas
    let quoteHeader = '';
    if (message.reference?.messageId) {
      try {
        if (!message.referencedMessage && message.channel?.messages) {
          await message.fetchReference().catch(() => null);
        }
        quoteHeader = await mh.formatReplyQuote(message, null, null) || '';
      } catch (_) {}
    }

    // Auto-ping
    if (job.autoPing && job.autoPing.trim() !== '') {
      content = (content ? content + '\n\n' : '') + job.autoPing.trim();
    }

    // Header waktu asli (subtext kecil abu-abu, tampil native di Discord)
    const tsHeader = (job.timestampMode === 'subtext' || job.timestampMode === 'both') && timeStr
      ? `-# 🕐 ${timeStr}\n`
      : '';

    let fullText = quoteHeader + tsHeader + content;

    // ── Embeds (max 10 per pesan)
    let embeds = [];
    if (message.embeds?.length > 0) {
      embeds = message.embeds
        .filter(e => e.type === 'rich' || e.type === 'article')
        .slice(0, 10)
        .map(e => (e.toJSON ? e.toJSON() : e));
    }

    // ── Lampiran — pakai pipeline yang sama (crop/blur/watermark).
    //    Jika pemrosesan gagal, fallback ke URL aslinya agar pesan tetap terkirim.
    const files = [];
    if (message.attachments?.size > 0) {
      const targetChannelId = mh.getTargetChannelId(message.channel) || message.channelId;
      for (const a of message.attachments.values()) {
        try {
          const p = await processDiscordMedia(a, targetChannelId);
          if (typeof p === 'string') {
            fullText = (fullText ? fullText + '\n' : '') + p;
          } else {
            files.push(p);
          }
        } catch (mediaErr) {
          logger.warn(`HistoryForward: media gagal diproses, pakai URL (${a.name}): ${mediaErr.message?.substring(0, 80)}`);
          if (a.url) fullText = (fullText ? fullText + '\n' : '') + a.url;
        }
      }
    }

    // ── Stiker (tidak bisa dikirim via webhook sebagai stiker, kirim sebagai link gambar)
    if (message.stickers?.size > 0) {
      for (const st of message.stickers.values()) {
        const url = st.url || (st.id ? `https://media.discordapp.net/stickers/${st.id}.png` : null);
        if (url) fullText = (fullText ? fullText + '\n' : '') + url;
      }
    }

    // ── Susun bagian pesan: pecah teks panjang & kelompokkan file
    const textChunks = splitText(fullText);
    const fileGroups = chunkFiles(files);

    const parts = textChunks.map(t => ({ content: t }));
    if (parts.length === 0) parts.push({ content: '' });
    if (embeds.length > 0) parts[0].embeds = embeds;
    if (fileGroups.length > 0) {
      parts[parts.length - 1].files = fileGroups[0];
      for (let i = 1; i < fileGroups.length; i++) {
        parts.push({ content: '', files: fileGroups[i] });
      }
    }

    // ── Kirim semua bagian berurutan
    let lastId = null;
    for (const part of parts) {
      if (!part.content && !(part.embeds?.length > 0) && !(part.files?.length > 0)) continue;
      lastId = await this._postWebhook(job, part, username, avatar);
      // Jeda kecil antar bagian pesan yang sama
      if (parts.length > 1) await sleep(400);
    }
    return lastId;
  }

  // ── POST ke webhook dengan FormData BARU setiap attempt ──
  async _postWebhook(job, part, username, avatar) {
    const urlParams = new URLSearchParams();
    urlParams.append('wait', 'true');
    if (job.threadId) urlParams.append('thread_id', job.threadId);
    const postUrl = `${job.webhookUrl}${job.webhookUrl.includes('?') ? '&' : '?'}${urlParams.toString()}`;

    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        // PENTING: FormData dibuat ulang setiap attempt — stream tidak bisa dipakai 2x
        const formData = new FormData();
        const payload = {
          username,
          allowed_mentions: { parse: ['roles', 'users', 'everyone'] },
        };
        if (avatar) payload.avatar_url = avatar;
        if (part.content) payload.content = part.content;
        if (part.embeds?.length > 0) payload.embeds = part.embeds;
        if (part.files?.length > 0) {
          part.files.forEach((f, i) => {
            formData.append(`file${i}`, f.attachment, { filename: f.name });
          });
        }
        formData.append('payload_json', JSON.stringify(payload));

        const res = await axios.post(postUrl, formData, {
          headers: formData.getHeaders(),
          timeout: 45000,
          maxContentLength: Infinity,
          maxBodyLength: Infinity, // fix: default axios 10MB menyebabkan gambar besar gagal
        });
        return res.data?.id || null;
      } catch (err) {
        lastErr = err;
        const status = err.response?.status;
        if (status === 429) {
          const wait = (err.response.data?.retry_after || 2) * 1000;
          logger.warn(`HistoryForward: rate limited (429), tunggu ${wait}ms lalu coba lagi (${attempt + 1}/4)`);
          await sleep(wait);
          continue;
        }
        if (status >= 500 && attempt < 2) {
          await sleep(1500); // error server Discord → retry singkat
          continue;
        }
        // 400/401/403/404 → tidak berguna di-retry, lempar dengan detail
        const detail = err.response?.data
          ? JSON.stringify(err.response.data).substring(0, 200)
          : err.message;
        throw new Error(`HTTP ${status || '?'}: ${detail}`);
      }
    }
    throw lastErr || new Error('Gagal kirim webhook setelah retry');
  }
}

module.exports = new HistoryForwardManager();
