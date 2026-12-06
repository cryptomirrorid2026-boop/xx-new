// ============================================================
//   UTILS / HISTORYFORWARDMANAGER.JS
//   Forward massal pesan histori dari channel Discord (source)
//   ke channel Discord tujuan (webhook) — tampilan identik
//   seperti pesan aslinya (profile masking + reply quote).
//
//   Pesan dikirim BERURUTAN dari yang paling LAMA ke yang
//   paling BARU sesuai waktu asli pengiriman.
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

const MAX_WEBHOOK_FILE_BYTES = 25 * 1024 * 1024; // 25 MB Discord limit
const DISCORD_FETCH_BATCH    = 100;              // max per fetch API Discord

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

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
  //  SCAN — ambil info channel + hitung cepat pesan terakhir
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

    // Ambil 1 pesan terakhir untuk estimasi umur channel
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
    return {
      id: job.id,
      sourceChannelId: job.sourceChannelId,
      sourceLabel: job.sourceLabel,
      targetLabel: job.targetLabel,
      status: job.status, // 'running' | 'paused' | 'stopped' | 'done' | 'error'
      totalFetched: job.messages.length > 0 ? job.messages.length : (job.fetchCount || 0),
      totalToSend: job.messages.length,
      sent: job.sent,
      failed: job.failed,
      skipped: job.skipped,
      currentText: job.currentText || '',
      error: job.error || null,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      etaSeconds: this._estimateEta(job),
    };
  }

  _estimateEta(job) {
    if (job.status !== 'running' || job.sent < 3) return null;
    const elapsed = Date.now() - job.startedAt;
    const remaining = job.messages.length - job.sent - job.failed - job.skipped;
    if (remaining <= 0) return 0;
    const perMsg = elapsed / Math.max(1, job.sent + job.failed + job.skipped);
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
   *   customUsername  {string?} — override nama webhook
   *   customAvatarUrl {string?} — override avatar webhook
   *   autoPing        {string?} — teks ping tambahan di akhir
   */
  async startJob(opts = {}) {
    if (this.activeJobId) {
      const active = this.jobs.get(this.activeJobId);
      if (active && (active.status === 'running' || active.status === 'paused')) {
        throw new Error('Masih ada job history yang berjalan. Stop dulu sebelum mulai baru.');
      }
    }

    const sourceChannelId = String(opts.sourceChannelId || '').trim();
    const webhookUrl      = String(opts.webhookUrl || '').trim();
    if (!sourceChannelId) throw new Error('sourceChannelId wajib diisi');
    if (!webhookUrl)      throw new Error('webhookUrl wajib diisi');
    if (!/^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/.test(webhookUrl)) {
      throw new Error('Format Webhook URL tidak valid');
    }

    const channel = await discordRegistry.findChannel(sourceChannelId);
    if (!channel) throw new Error('Channel sumber tidak ditemukan / tidak ada akses');

    const limit   = Math.max(0, parseInt(opts.limit ?? 500, 10) || 0);
    const delayMs = Math.min(60000, Math.max(200, parseInt(opts.delayMs ?? 1000, 10) || 1000));

    const job = {
      id: `hf_${Date.now()}_${++this._jobSeq}`,
      sourceChannelId,
      sourceLabel: `#${channel.name || sourceChannelId} (${channel.guild?.name || '?'})`,
      targetLabel: opts.targetLabel || webhookUrl.substring(0, 60),
      webhookUrl,
      threadId: opts.threadId ? String(opts.threadId).trim() : null,
      stripInvites: opts.stripInvites !== false,
      customUsername: opts.customUsername || null,
      customAvatarUrl: opts.customAvatarUrl || null,
      autoPing: opts.autoPing || '',
      delayMs,
      messages: [],
      fetchCount: 0,
      sent: 0,
      failed: 0,
      skipped: 0,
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

  async _runJob(job, channel, limit) {
    this._emit('info', `📥 Mengambil histori pesan dari <b>${job.sourceLabel}</b>...`);

    // ── FASE 1: FETCH SEMUA PESAN ───────────────────────────
    const collected = [];
    let beforeId = null;
    let fetchErr = null;

    while (!job.stopRequested) {
      let batch;
      try {
        batch = await channel.messages.fetch({ limit: DISCORD_FETCH_BATCH, before: beforeId || undefined });
      } catch (err) {
        fetchErr = err;
        break;
      }
      if (!batch || batch.size === 0) break;

      const arr = Array.from(batch.values());
      collected.push(...arr);
      beforeId = arr[arr.length - 1].id;

      job.fetchCount = collected.length; // update progress fetch
      if (limit > 0 && collected.length >= limit) break;

      // jeda kecil antar fetch agar tidak kena rate limit fetch
      await sleep(600);
    }

    // Potong sesuai limit
    let messages = collected;
    if (limit > 0 && messages.length > limit) messages = messages.slice(0, limit);

    // URUTKAN: paling LAMA dulu → paling BARU terakhir (sesuai waktu asli)
    messages.sort((a, b) => a.createdTimestamp - b.createdTimestamp);
    job.messages = messages;

    if (messages.length === 0) {
      job.status = fetchErr ? 'error' : 'done';
      job.error = fetchErr ? `Gagal fetch: ${fetchErr.message}` : null;
      job.finishedAt = Date.now();
      this._emit('warning', `⚠️ Tidak ada pesan ditemukan di <b>${job.sourceLabel}</b>`);
      return;
    }

    this._emit('success', `📦 <b>${messages.length}</b> pesan berhasil diambil dari <b>${job.sourceLabel}</b>. Mulai forward...`);

    // ── FASE 2: FORWARD BERURUTAN ───────────────────────────
    job.startedAt = Date.now();

    for (let i = 0; i < messages.length; i++) {
      if (job.stopRequested) break;

      // Handle pause
      while (job.status === 'paused' && !job.stopRequested) {
        await sleep(500);
      }
      if (job.stopRequested) break;

      const msg = messages[i];
      job.currentText = (msg.content || '').replace(/\s+/g, ' ').substring(0, 80);

      try {
        // Skip pesan kosong total (tanpa teks, tanpa lampiran, tanpa embed)
        const hasContent = (msg.content && msg.content.trim() !== '');
        const hasAttach  = msg.attachments && msg.attachments.size > 0;
        const hasEmbeds  = msg.embeds && msg.embeds.length > 0;
        if (!hasContent && !hasAttach && !hasEmbeds) {
          job.skipped++;
          continue;
        }

        await this._sendOneMessage(job, msg);
        job.sent++;
      } catch (err) {
        job.failed++;
        logger.warn(`HistoryForward: gagal kirim msg ${msg.id}: ${err.message?.substring(0, 100)}`);
      }

      // Jeda antar pesan
      await sleep(job.delayMs);
    }

    if (job.stopRequested) {
      job.status = 'stopped';
      this._emit('warning', `⏹️ History forward <b>${job.sourceLabel}</b> dihentikan (${job.sent} terkirim, ${job.failed} gagal, ${job.skipped} dilewati)`);
    } else {
      job.status = 'done';
      this._emit('success', `✅ History forward <b>${job.sourceLabel}</b> SELESAI: ${job.sent} terkirim, ${job.failed} gagal, ${job.skipped} dilewati`);
    }
    job.finishedAt = Date.now();
    if (this.activeJobId === job.id) this.activeJobId = null;
  }

  // ──────────────────────────────────────────────────────────
  //  KIRIM SATU PESAN — format identik mirror DC→DC
  // ──────────────────────────────────────────────────────────
  async _sendOneMessage(job, message) {
    const customUsername = job.customUsername || process.env.DC_TO_DC_CUSTOM_NAME;
    const customAvatar   = job.customAvatarUrl || process.env.DC_TO_DC_CUSTOM_AVATAR;

    const payload = {
      username: (customUsername || message.member?.displayName || message.author?.username || 'Nexus Mirror').substring(0, 80),
      avatar_url: customAvatar || message.author?.displayAvatarURL(),
      allowed_mentions: { parse: ['roles', 'users', 'everyone'] },
    };

    let content = message.content ? message.content.trim() : '';

    // Strip invite links
    if (job.stripInvites && content) {
      content = messageHandler().stripDiscordInvites(content);
    }

    // Translate mentions (channel/role/user → nama di server tujuan)
    if (content !== '') {
      content = await messageHandler().translateDcToDcMentions(message.client, content, message.guild, job.webhookUrl);
    }

    // Reply quote (jika pesan ini membalas pesan lain)
    if (message.reference?.messageId) {
      try {
        // Pastikan referenced message tersedia; fetch jika perlu
        if (!message.referencedMessage && message.channel?.messages) {
          await message.fetchReference().catch(() => null);
        }
        const quoteHeader = await messageHandler().formatReplyQuote(message, null, null);
        if (quoteHeader) content = quoteHeader + content;
      } catch (_) {}
    }

    // Auto-ping
    if (job.autoPing && job.autoPing.trim() !== '') {
      content = (content ? content + '\n\n' : '') + job.autoPing.trim();
    }

    if (content !== '') payload.content = content;

    // Embeds
    if (message.embeds?.length > 0) {
      const validEmbeds = message.embeds
        .filter(e => e.type === 'rich' || e.type === 'article')
        .map(e => (e.toJSON ? e.toJSON() : e));
      if (validEmbeds.length > 0) payload.embeds = validEmbeds;
    }

    // Lampiran — pakai pipeline yang sama (crop/blur/watermark)
    const formData = new FormData();
    let hasFiles = false;

    if (message.attachments?.size > 0) {
      const attachArray = Array.from(message.attachments.values());
      const targetChannelId = messageHandler().getTargetChannelId(message.channel) || message.channelId;
      const processed = await Promise.all(
        attachArray.map(a => processDiscordMedia(a, targetChannelId))
      );
      processed.forEach((p, index) => {
        if (typeof p === 'string') {
          payload.content = (payload.content ? payload.content + '\n' : '') + p;
        } else {
          formData.append(`file${index}`, p.attachment, { filename: p.name });
          hasFiles = true;
        }
      });
    }

    formData.append('payload_json', JSON.stringify(payload));

    if (!payload.content && !(payload.embeds?.length > 0) && !hasFiles) {
      return; // tidak ada yang bisa dikirim
    }

    let postUrl = job.webhookUrl;
    const urlParams = new URLSearchParams();
    urlParams.append('wait', 'true');
    if (job.threadId) urlParams.append('thread_id', job.threadId);
    postUrl = `${postUrl}${postUrl.includes('?') ? '&' : '?'}${urlParams.toString()}`;

    // Retry maksimal 3x jika kena rate limit (429)
    let lastErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await axios.post(postUrl, formData, {
          headers: formData.getHeaders(),
          timeout: 30000,
        });
        return res.data?.id || null;
      } catch (err) {
        lastErr = err;
        if (err.response?.status === 429) {
          const retryAfter = (err.response.data?.retry_after || 2) * 1000;
          logger.warn(`HistoryForward: rate limited (429), tunggu ${retryAfter}ms lalu coba lagi (${attempt + 1}/3)`);
          await sleep(retryAfter);
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error('Gagal kirim webhook');
  }
}

module.exports = new HistoryForwardManager();
