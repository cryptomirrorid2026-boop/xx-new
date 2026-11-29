// ============================================================
//   UTILS / BOTBLASTERMANAGER.JS
//   Multi-Bot Official Server Broadcaster & Selective Instant Deleter
//   Fitur:
//     - Menggunakan banyak Official Discord Bot (via discordBotPool)
//     - Bank Template lengkap: banyak teks & banyak gambar (upload / URL)
//     - Mengatur jumlah pesan teks & pesan gambar yang dikirim ke server
//     - Setiap bot kirim random ke semua channel & konten berbeda-beda
//     - Eksekusi paralel kilat TANPA DELAY (zero artificial delay)
//     - Hapus cepat TANPA DELAY hanya pesan yang dikirim oleh blaster ini
//       (memanfaatkan Discord Bulk Delete 100 pesan/request + fallback paralel)
// ============================================================

'use strict';

const fs             = require('fs');
const path           = require('path');
const axios          = require('axios');
const logger         = require('./logger');
const discordBotPool = require('./discordBotPool');

const DATA_DIR     = path.join(__dirname, '..', 'data');
const IMAGES_DIR   = path.join(DATA_DIR, 'blast-images');
const CONFIG_FILE  = path.join(DATA_DIR, 'bot-blaster.json');
const HISTORY_FILE = path.join(DATA_DIR, 'bot-blast-history.json');

const DISCORD_EPOCH = 1420070400000n;
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000 - 120000; // Margin aman 2 menit

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function createNonRepeatingDeck(items) {
  let deck = shuffleArray(items);
  let idx = 0;
  let lastPickedId = null;

  return {
    next(avoidId = null) {
      if (items.length === 0) return null;
      if (items.length === 1) return items[0];

      if (idx >= deck.length) {
        deck = shuffleArray(items);
        idx = 0;
        const blockId = avoidId ?? lastPickedId;
        if (blockId && deck[0]?.id === blockId && deck.length > 1) {
          const swapIdx = 1 + Math.floor(Math.random() * (deck.length - 1));
          [deck[0], deck[swapIdx]] = [deck[swapIdx], deck[0]];
        }
      } else if (avoidId && deck[idx]?.id === avoidId && deck.length - idx > 1) {
        const swapIdx = idx + 1 + Math.floor(Math.random() * (deck.length - idx - 1));
        [deck[idx], deck[swapIdx]] = [deck[swapIdx], deck[idx]];
      }

      const item = deck[idx++];
      lastPickedId = item?.id ?? null;
      return item;
    }
  };
}

function parseSpintax(text) {
  if (!text || typeof text !== 'string') return '';
  const regex = /\{([^{}]+)\}/g;
  let out = text;
  for (let iter = 0; iter < 15; iter++) {
    const prev = out;
    out = out.replace(regex, (m, choices) => {
      if (!choices.includes('|')) return m;
      const opts = choices.split('|');
      return opts[Math.floor(Math.random() * opts.length)];
    });
    if (out === prev) break;
  }
  return out;
}

function getSnowflakeTimestamp(id) {
  try {
    return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
  } catch {
    return 0;
  }
}

function inferMimeType(filename) {
  const ext = path.extname(filename || '').toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/png';
}

class BotBlasterManager {
  constructor() {
    this.pushEventFn = null;
    this.isRunning = false;
    this.abortRequested = false;
    this.isDeleting = false;
    this.activeProgress = null;

    this.config = {
      guildId: '',
      guildName: '',
      selectedBotIds: [],     // kosong = gunakan semua bot resmi valid di pool
      selectedChannelIds: [], // daftar channel ID pilihan (jika useAllChannels = false)
      useAllChannels: true,
      textCount: 10,
      imageCount: 5,
      imageMode: 'pure',      // 'pure' | 'with_random_text' | 'with_caption'
      useSpintax: true,
      texts: [],              // [{ id, content, enabled, createdAt }]
      images: [],             // [{ id, type: 'file'|'url', filename, originalName, url, caption, enabled, createdAt }]
      scannedChannels: [],    // [{ id, name, type, parentId, categoryName, position }]
    };

    this.history = {
      activeMessages: [],     // [{ id, channelId, channelName, guildId, botId, botName, type, batchId, sentAt }]
      batches: [],            // [{ batchId, guildId, guildName, startedAt, finishedAt, durationMs, ... }]
      logs: [],
    };

    this._ensureDirs();
    this._load();
  }

  _ensureDirs() {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    if (!fs.existsSync(IMAGES_DIR)) fs.mkdirSync(IMAGES_DIR, { recursive: true });
  }

  _load() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
        this.config = {
          ...this.config,
          ...raw,
          selectedBotIds: Array.isArray(raw.selectedBotIds) ? raw.selectedBotIds : [],
          selectedChannelIds: Array.isArray(raw.selectedChannelIds) ? raw.selectedChannelIds : [],
          texts: Array.isArray(raw.texts) ? raw.texts : [],
          images: Array.isArray(raw.images) ? raw.images : [],
          scannedChannels: Array.isArray(raw.scannedChannels) ? raw.scannedChannels : [],
        };
      }
    } catch (err) {
      logger.warn('BotBlaster: gagal baca bot-blaster.json:', err.message);
    }

    try {
      if (fs.existsSync(HISTORY_FILE)) {
        const raw = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
        this.history = {
          activeMessages: Array.isArray(raw.activeMessages) ? raw.activeMessages : [],
          batches: Array.isArray(raw.batches) ? raw.batches : [],
          logs: Array.isArray(raw.logs) ? raw.logs : [],
        };
      }
    } catch (err) {
      logger.warn('BotBlaster: gagal baca bot-blast-history.json:', err.message);
    }
  }

  _saveConfig() {
    try {
      this._ensureDirs();
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), 'utf8');
    } catch (err) {
      logger.error('BotBlaster: gagal simpan bot-blaster.json:', err.message);
    }
  }

  _saveHistory() {
    try {
      this._ensureDirs();
      if (this.history.batches.length > 50) {
        this.history.batches = this.history.batches.slice(0, 50);
      }
      if (this.history.logs.length > 150) {
        this.history.logs = this.history.logs.slice(0, 150);
      }
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(this.history, null, 2), 'utf8');
    } catch (err) {
      logger.error('BotBlaster: gagal simpan bot-blast-history.json:', err.message);
    }
  }

  setPushEventFn(fn) {
    this.pushEventFn = fn;
  }

  _emit(type, message) {
    if (typeof this.pushEventFn === 'function') {
      try { this.pushEventFn(type, message); } catch (_) {}
    }
  }

  _addLog(status, summary, detail = '') {
    const entry = {
      id: 'blog_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      ts: Date.now(),
      time: new Date().toLocaleTimeString('id-ID', { hour12: false }),
      status,
      summary,
      detail,
    };
    this.history.logs.unshift(entry);
    if (this.history.logs.length > 150) {
      this.history.logs = this.history.logs.slice(0, 150);
    }
    return entry;
  }

  // ─── State & Settings ────────────────────────────────────────

  getState() {
    const activeByBatch = {};
    for (const m of this.history.activeMessages) {
      activeByBatch[m.batchId] = (activeByBatch[m.batchId] || 0) + 1;
    }

    const batches = this.history.batches.map(b => ({
      ...b,
      activeCount: activeByBatch[b.batchId] || 0,
    }));

    return {
      config: this.config,
      runtime: {
        isRunning: this.isRunning,
        isDeleting: this.isDeleting,
        progress: this.activeProgress,
        activeMessageCount: this.history.activeMessages.length,
      },
      batches,
      logs: this.history.logs.slice(0, 60),
    };
  }

  updateSettings(patch = {}) {
    if (patch.guildId !== undefined) this.config.guildId = String(patch.guildId || '').trim();
    if (patch.guildName !== undefined) this.config.guildName = String(patch.guildName || '').trim();
    if (Array.isArray(patch.selectedBotIds)) {
      this.config.selectedBotIds = patch.selectedBotIds.map(String).filter(Boolean);
    }
    if (Array.isArray(patch.selectedChannelIds)) {
      this.config.selectedChannelIds = patch.selectedChannelIds.map(String).filter(Boolean);
    }
    if (patch.useAllChannels !== undefined) this.config.useAllChannels = Boolean(patch.useAllChannels);
    if (patch.textCount !== undefined) this.config.textCount = Math.max(0, parseInt(patch.textCount) || 0);
    if (patch.imageCount !== undefined) this.config.imageCount = Math.max(0, parseInt(patch.imageCount) || 0);
    if (['pure', 'with_random_text', 'with_caption'].includes(patch.imageMode)) {
      this.config.imageMode = patch.imageMode;
    }
    if (patch.useSpintax !== undefined) this.config.useSpintax = Boolean(patch.useSpintax);

    this._saveConfig();
    return this.config;
  }

  // ─── Bots & Guild/Channel Discovery ──────────────────────────

  async listOfficialBots() {
    const bots = await discordBotPool.listBots();
    // Jangan pernah ekspos raw token ke frontend
    return bots.map(({ token, ...safe }) => safe);
  }

  async scanGuilds() {
    return await discordBotPool.getBotGuilds();
  }

  async scanGuildChannels(guildId) {
    const cleanGuildId = String(guildId || this.config.guildId || '').trim();
    if (!cleanGuildId) throw new Error('Guild / Server ID wajib diisi atau dipilih terlebih dahulu.');

    const rawChannels = await discordBotPool.getGuildChannelsAcrossBots(cleanGuildId);
    const categories = new Map();
    rawChannels.filter(c => c.type === 4).forEach(cat => {
      categories.set(cat.id, { name: cat.name, position: cat.position ?? 0 });
    });

    // Type 0 = GUILD_TEXT, Type 5 = GUILD_ANNOUNCEMENT
    const textChannels = rawChannels
      .filter(c => c.type === 0 || c.type === 5)
      .map(c => {
        const cat = c.parent_id ? categories.get(c.parent_id) : null;
        return {
          id: c.id,
          name: c.name,
          type: c.type,
          parentId: c.parent_id || null,
          categoryName: cat ? cat.name : 'Tanpa Kategori',
          categoryPosition: cat ? cat.position : -1,
          position: c.position ?? 0,
        };
      })
      .sort((a, b) => (a.categoryPosition - b.categoryPosition) || (a.position - b.position));

    // Simpan hasil scan & nama guild jika tersedia dari scanGuilds
    this.config.guildId = cleanGuildId;
    this.config.scannedChannels = textChannels;
    if (this.config.useAllChannels && this.config.selectedChannelIds.length === 0) {
      this.config.selectedChannelIds = textChannels.map(c => c.id);
    }

    try {
      const guilds = await discordBotPool.getBotGuilds();
      const matched = guilds.find(g => g.id === cleanGuildId);
      if (matched) this.config.guildName = matched.name;
    } catch (_) {}

    this._saveConfig();
    return {
      guildId: cleanGuildId,
      guildName: this.config.guildName,
      channels: textChannels,
    };
  }

  // ─── Bank Template Teks CRUD ─────────────────────────────────

  addText(content) {
    const clean = String(content || '').trim();
    if (!clean) throw new Error('Isi template teks tidak boleh kosong.');
    const item = {
      id: 'txt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      content: clean,
      enabled: true,
      createdAt: Date.now(),
    };
    this.config.texts.push(item);
    this._saveConfig();
    return item;
  }

  addBulkTexts(rawText, delimiter = 'auto') {
    const input = String(rawText || '').trim();
    if (!input) throw new Error('Teks bulk tidak boleh kosong.');

    let parts;
    if (delimiter === '---' || (delimiter === 'auto' && /\n\s*---\s*\n/.test(input))) {
      parts = input.split(/\r?\n\s*---\s*\r?\n/);
    } else {
      parts = input.split(/\r?\n/);
    }

    const added = [];
    for (const p of parts) {
      const clean = p.trim();
      if (!clean) continue;
      const item = {
        id: 'txt_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        content: clean,
        enabled: true,
        createdAt: Date.now(),
      };
      this.config.texts.push(item);
      added.push(item);
    }
    if (added.length === 0) throw new Error('Tidak ada teks valid ditemukan.');
    this._saveConfig();
    return added;
  }

  updateText(id, patch = {}) {
    const item = this.config.texts.find(t => t.id === id);
    if (!item) throw new Error('Template teks tidak ditemukan.');
    if (patch.content !== undefined) {
      const clean = String(patch.content).trim();
      if (!clean) throw new Error('Isi teks tidak boleh kosong.');
      item.content = clean;
    }
    if (patch.enabled !== undefined) item.enabled = Boolean(patch.enabled);
    this._saveConfig();
    return item;
  }

  removeText(id) {
    const before = this.config.texts.length;
    this.config.texts = this.config.texts.filter(t => t.id !== id);
    if (this.config.texts.length === before) return false;
    this._saveConfig();
    return true;
  }

  clearTexts() {
    this.config.texts = [];
    this._saveConfig();
    return true;
  }

  // ─── Bank Template Gambar CRUD ───────────────────────────────

  addUploadedImages(files = [], caption = '') {
    if (!Array.isArray(files) || files.length === 0) {
      throw new Error('Tidak ada file gambar yang diunggah.');
    }
    const added = [];
    for (const f of files) {
      const safeName = path.basename(f.filename);
      const item = {
        id: 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        type: 'file',
        filename: safeName,
        originalName: f.originalname || safeName,
        url: `/blast-images/${encodeURIComponent(safeName)}`,
        caption: String(caption || '').trim(),
        enabled: true,
        createdAt: Date.now(),
      };
      this.config.images.push(item);
      added.push(item);
    }
    this._saveConfig();
    return added;
  }

  addImageUrls(urlsRaw, caption = '') {
    const lines = String(urlsRaw || '').split(/[\r\n,]+/).map(s => s.trim()).filter(Boolean);
    if (lines.length === 0) throw new Error('Masukkan minimal 1 URL gambar yang valid.');
    const added = [];
    for (const u of lines) {
      if (!/^https?:\/\//i.test(u)) {
        throw new Error(`URL tidak valid: ${u}`);
      }
      const cleanName = path.basename(u.split('?')[0]) || 'image.png';
      const item = {
        id: 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        type: 'url',
        filename: cleanName,
        originalName: cleanName,
        url: u,
        caption: String(caption || '').trim(),
        enabled: true,
        createdAt: Date.now(),
      };
      this.config.images.push(item);
      added.push(item);
    }
    this._saveConfig();
    return added;
  }

  updateImage(id, patch = {}) {
    const item = this.config.images.find(i => i.id === id);
    if (!item) throw new Error('Template gambar tidak ditemukan.');
    if (patch.caption !== undefined) item.caption = String(patch.caption || '').trim();
    if (patch.enabled !== undefined) item.enabled = Boolean(patch.enabled);
    this._saveConfig();
    return item;
  }

  removeImage(id) {
    const idx = this.config.images.findIndex(i => i.id === id);
    if (idx === -1) return false;
    const [removed] = this.config.images.splice(idx, 1);
    if (removed.type === 'file' && removed.filename) {
      const fp = path.join(IMAGES_DIR, path.basename(removed.filename));
      if (fs.existsSync(fp)) {
        try { fs.unlinkSync(fp); } catch (_) {}
      }
    }
    this._saveConfig();
    return true;
  }

  clearImages() {
    for (const img of this.config.images) {
      if (img.type === 'file' && img.filename) {
        const fp = path.join(IMAGES_DIR, path.basename(img.filename));
        if (fs.existsSync(fp)) {
          try { fs.unlinkSync(fp); } catch (_) {}
        }
      }
    }
    this.config.images = [];
    this._saveConfig();
    return true;
  }

  // ─── Render Konten & Preload Buffer Gambar ───────────────────

  _renderTextContent(rawText, meta = {}) {
    let text = String(rawText || '');
    if (this.config.useSpintax) {
      text = parseSpintax(text);
    }
    const now = new Date();
    const randomCode = Math.random().toString(36).substring(2, 7).toUpperCase();
    return text
      .replace(/\{channel\}/gi, meta.channelName ? `#${meta.channelName}` : 'channel')
      .replace(/\{server\}/gi, meta.guildName || this.config.guildName || 'Server')
      .replace(/\{bot\}/gi, meta.botName || 'Bot')
      .replace(/\{time\}/gi, now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }))
      .replace(/\{date\}/gi, now.toLocaleDateString('id-ID'))
      .replace(/\{random\}/gi, randomCode)
      .substring(0, 2000);
  }

  async _preloadImageBuffers(images) {
    const loaded = [];
    await Promise.all(images.map(async (img) => {
      try {
        if (img.type === 'file' && img.filename) {
          const fp = path.join(IMAGES_DIR, path.basename(img.filename));
          if (!fs.existsSync(fp)) return;
          const buffer = await fs.promises.readFile(fp);
          loaded.push({
            ...img,
            buffer,
            sendFilename: img.originalName || img.filename,
            contentType: inferMimeType(img.filename),
          });
        } else if (img.type === 'url' && img.url) {
          const res = await axios.get(img.url, { responseType: 'arraybuffer', timeout: 15000 });
          const buffer = Buffer.from(res.data);
          const ct = res.headers['content-type'] || inferMimeType(img.url);
          loaded.push({
            ...img,
            buffer,
            sendFilename: img.originalName || 'image.png',
            contentType: ct,
          });
        }
      } catch (err) {
        logger.warn(`BotBlaster: gagal muat gambar ${img.originalName || img.url}:`, err.message);
      }
    }));
    return loaded;
  }

  // ─── Eksekusi Blast Kilat TANPA DELAY ────────────────────────

  abortBlast() {
    if (!this.isRunning) return false;
    this.abortRequested = true;
    this._emit('warning', '⏹️ Permintaan hentikan Multi-Bot Blaster diterima...');
    return true;
  }

  async executeBlast(overrides = {}) {
    if (this.isRunning) {
      throw new Error('Proses kirim Multi-Bot Blaster masih berjalan. Tunggu sebentar atau klik Hentikan.');
    }

    const guildId = String(overrides.guildId || this.config.guildId || '').trim();
    if (!guildId) {
      throw new Error('Server Target (Guild ID) belum dipilih! Pilih server lalu klik Scan Channel.');
    }

    const reqTextCount = Math.max(0, parseInt(overrides.textCount ?? this.config.textCount) || 0);
    const reqImageCount = Math.max(0, parseInt(overrides.imageCount ?? this.config.imageCount) || 0);
    const imageMode = overrides.imageMode || this.config.imageMode || 'pure';

    if (reqTextCount === 0 && reqImageCount === 0) {
      throw new Error('Jumlah chat teks dan gambar keduanya 0. Atur minimal salah satu > 0.');
    }

    const enabledTexts = this.config.texts.filter(t => t.enabled && String(t.content || '').trim());
    const enabledImages = this.config.images.filter(i => i.enabled);

    if (reqTextCount > 0 && enabledTexts.length === 0) {
      throw new Error('Anda meminta kirim pesan teks, tetapi Bank Template Teks masih kosong / nonaktif.');
    }
    if (reqImageCount > 0 && enabledImages.length === 0) {
      throw new Error('Anda meminta kirim pesan gambar, tetapi Bank Gambar masih kosong / nonaktif.');
    }

    this.isRunning = true;
    this.abortRequested = false;

    const startedAt = Date.now();
    const batchId = 'blast_' + startedAt.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    const activeRecorded = [];
    let historySavedCleanly = false;

    try {
      // 1. Validasi daftar bot resmi di pool & filter yang ada di server tujuan
      const allPoolBots = await discordBotPool.listBots();
      const validPoolBots = allPoolBots.filter(b => b.valid && b.token);
      if (validPoolBots.length === 0) {
        throw new Error('Belum ada Official Discord Bot token yang valid di Bot Pool!');
      }

      let candidateBots = validPoolBots;
      if (Array.isArray(this.config.selectedBotIds) && this.config.selectedBotIds.length > 0) {
        const picked = validPoolBots.filter(b => this.config.selectedBotIds.includes(b.id));
        if (picked.length > 0) candidateBots = picked;
      }

      // Filter otomatis hanya bot yang memang sudah terundang di guild target
      let participatingBots = candidateBots;
      try {
        const guilds = await discordBotPool.getBotGuilds();
        const targetGuild = guilds.find(g => g.id === guildId);
        if (targetGuild) {
          this.config.guildName = targetGuild.name;
          const guildBotIds = new Set(targetGuild.bots.map(x => x.id));
          const inGuild = candidateBots.filter(b => guildBotIds.has(b.id));
          if (inGuild.length > 0) {
            participatingBots = inGuild;
          } else {
            throw new Error(`Tidak ada Official Bot terpilih yang bergabung ke server "${targetGuild.name}" (${guildId}).`);
          }
        }
      } catch (err) {
        if (err.message.includes('Tidak ada Official Bot terpilih')) throw err;
      }

      // 2. Resolusi daftar channel target (semua text channel atau pilihan user)
      let targetChannels = [];
      if (this.config.useAllChannels || !Array.isArray(this.config.selectedChannelIds) || this.config.selectedChannelIds.length === 0) {
        const scan = await this.scanGuildChannels(guildId);
        targetChannels = scan.channels;
      } else {
        let available = this.config.scannedChannels;
        if (!available || available.length === 0) {
          const scan = await this.scanGuildChannels(guildId);
          available = scan.channels;
        }
        const byId = new Map(available.map(c => [c.id, c]));
        targetChannels = this.config.selectedChannelIds
          .map(id => byId.get(id) || { id, name: id, type: 0 });
      }

      if (targetChannels.length === 0) {
        throw new Error('Tidak ada text channel target yang tersedia di server ini.');
      }

      // 3. Preload buffer gambar ke RAM agar pengiriman 100% instan tanpa I/O disk
      let preloadedImages = [];
      if (reqImageCount > 0) {
        this._emit('info', `🖼️ Memuat ${enabledImages.length} template gambar ke memori...`);
        preloadedImages = await this._preloadImageBuffers(enabledImages);
        if (preloadedImages.length === 0) {
          throw new Error('Gagal memuat semua template gambar dari disk/URL.');
        }
      }

      // 4. Bangun daftar tugas dengan deck acak anti-kembar sehingga setiap bot kirim chat berbeda-beda
      const textDeck = createNonRepeatingDeck(enabledTexts);
      const imageDeck = createNonRepeatingDeck(preloadedImages);
      const tasks = [];

      for (let i = 0; i < reqTextCount; i++) {
        tasks.push({
          seq: i,
          kind: 'text',
          textTpl: textDeck.next(),
        });
      }
      for (let i = 0; i < reqImageCount; i++) {
        const imgTpl = imageDeck.next();
        const extraCaption = (imageMode === 'with_random_text' && enabledTexts.length > 0)
          ? textDeck.next()
          : null;
        tasks.push({
          seq: reqTextCount + i,
          kind: 'image',
          imgTpl,
          extraCaption,
        });
      }

      // Acak urutan teks & gambar lalu bagi merata ke semua bot resmi
      const shuffledTasks = shuffleArray(tasks);
      const totalRequested = shuffledTasks.length;

      this.activeProgress = {
        batchId,
        total: totalRequested,
        sent: 0,
        sentText: 0,
        sentImage: 0,
        failed: 0,
        botsCount: participatingBots.length,
        channelsCount: targetChannels.length,
      };
      this._emit('blaster_progress', this.activeProgress);
      this._emit('info', `🚀 Memulai Multi-Bot Blast TANPA DELAY: <b>${totalRequested} pesan</b> (${reqTextCount} teks, ${reqImageCount} gambar) via <b>${participatingBots.length} Bot Resmi</b> ke <b>${targetChannels.length} Channel</b>...`);

      // Bagi tugas merata (round-robin) ke setiap bot resmi agar SEMUA bot berpartisipasi seimbang
      const botQueues = participatingBots.map(() => []);
      shuffledTasks.forEach((t, idx) => {
        botQueues[idx % participatingBots.length].push(t);
      });
      const rescueQueue = [];
      const takeTaskForBot = (botIdx) => {
        if (botQueues[botIdx].length > 0) return botQueues[botIdx].shift();
        if (rescueQueue.length > 0) return rescueQueue.shift();
        return null;
      };

      const botStats = new Map();
      participatingBots.forEach(b => botStats.set(b.id, { id: b.id, username: b.username, sent: 0, failed: 0 }));

      // Bucket tracker agar request paralel otomatis menghindari bucket channel yang remaining=0
      const channelBucketCooldown = new Map(); // `${botId}:${channelId}` -> readyTimestampMs
      const blockedPairs = new Set();          // `${botId}:${channelId}`
      let flushCounter = 0;

      const pickChannelForBot = (botId, lastChannelId) => {
        const now = Date.now();
        const accessible = targetChannels.filter(ch => !blockedPairs.has(`${botId}:${ch.id}`));
        if (accessible.length === 0) return { channel: null, waitMs: 0 };

        // Utamakan channel yang tidak sedang cooldown bucket DAN bukan channel persis sebelumnya
        const readyDifferent = accessible.filter(ch => {
          const cd = channelBucketCooldown.get(`${botId}:${ch.id}`) || 0;
          return cd <= now && (accessible.length === 1 || ch.id !== lastChannelId);
        });
        if (readyDifferent.length > 0) {
          return { channel: readyDifferent[Math.floor(Math.random() * readyDifferent.length)], waitMs: 0 };
        }

        const readyAny = accessible.filter(ch => (channelBucketCooldown.get(`${botId}:${ch.id}`) || 0) <= now);
        if (readyAny.length > 0) {
          return { channel: readyAny[Math.floor(Math.random() * readyAny.length)], waitMs: 0 };
        }

        // Semua channel accessible untuk bot ini sedang penuh bucket -> hitung tunggu tersingkat dari Discord reset header
        let minCd = Infinity;
        let soonestChannel = accessible[0];
        for (const ch of accessible) {
          const cd = channelBucketCooldown.get(`${botId}:${ch.id}`) || 0;
          if (cd < minCd) {
            minCd = cd;
            soonestChannel = ch;
          }
        }
        return { channel: soonestChannel, waitMs: Math.max(0, minCd - now) };
      };

      const recordSent = (msgData, ch, bot, kind) => {
        const entry = {
          id: msgData.id,
          channelId: ch.id,
          channelName: ch.name || ch.id,
          guildId,
          botId: bot.id,
          botName: bot.username,
          type: kind,
          batchId,
          sentAt: Date.now(),
        };
        activeRecorded.push(entry);
        this.history.activeMessages.push(entry);

        const st = botStats.get(bot.id);
        if (st) st.sent++;
        this.activeProgress.sent++;
        if (kind === 'text') this.activeProgress.sentText++;
        else this.activeProgress.sentImage++;

        flushCounter++;
        if (flushCounter % 15 === 0) {
          this._saveHistory();
          this._emit('blaster_progress', this.activeProgress);
        }
      };

      // Jalankan seluruh Bot Resmi secara PARALEL penuh
      // Setiap bot memiliki concurrency paralel antar channel agar throughput maksimal tanpa delay
      const perBotConcurrency = Math.min(5, Math.max(1, targetChannels.length));

      await Promise.all(participatingBots.map(async (bot, botIdx) => {
        const runWorker = async () => {
          let lastChannelId = null;

          while (!this.abortRequested) {
            const task = takeTaskForBot(botIdx);
            if (!task) break;

            let attempts = 0;
            let delivered = false;
            const maxAttempts = Math.min(8, Math.max(3, targetChannels.length + 1));

            while (!delivered && attempts < maxAttempts && !this.abortRequested) {
              attempts++;
              const { channel: ch, waitMs } = pickChannelForBot(bot.id, lastChannelId);

              if (!ch) {
                // Bot ini tidak punya akses ke channel tersisa; pindahkan sisa tugasnya ke rescueQueue
                if (participatingBots.some(other => other.id !== bot.id && targetChannels.some(c => !blockedPairs.has(`${other.id}:${c.id}`)))) {
                  rescueQueue.push(task);
                  while (botQueues[botIdx].length > 0) {
                    rescueQueue.push(botQueues[botIdx].shift());
                  }
                  return;
                }
                break;
              }

              if (waitMs > 0) {
                await new Promise(r => setTimeout(r, Math.min(waitMs, 15000)));
                if (this.abortRequested) break;
              }

              lastChannelId = ch.id;
              const meta = {
                channelName: ch.name,
                guildName: this.config.guildName,
                botName: bot.username,
              };

              try {
                let res;
                if (task.kind === 'text') {
                  const content = this._renderTextContent(task.textTpl.content, meta);
                  res = await discordBotPool.sendChannelMessage(bot.token, ch.id, { content });
                } else {
                  let caption = '';
                  if (imageMode === 'with_random_text' && task.extraCaption) {
                    caption = this._renderTextContent(task.extraCaption.content, meta);
                  } else if (imageMode === 'with_caption' && task.imgTpl.caption) {
                    caption = this._renderTextContent(task.imgTpl.caption, meta);
                  }
                  res = await discordBotPool.sendChannelMessage(bot.token, ch.id, {
                    content: caption,
                    fileBuffer: task.imgTpl.buffer,
                    filename: task.imgTpl.sendFilename,
                    contentType: task.imgTpl.contentType,
                  });
                }

                // Update bucket state langsung dari header resmi Discord
                const rem = res.headers?.['x-ratelimit-remaining'];
                const resetAfter = parseFloat(res.headers?.['x-ratelimit-reset-after'] || '0');
                if (rem !== undefined && Number(rem) <= 0 && resetAfter > 0) {
                  channelBucketCooldown.set(`${bot.id}:${ch.id}`, Date.now() + Math.ceil(resetAfter * 1000) + 30);
                }

                recordSent(res.data, ch, bot, task.kind);
                delivered = true;
              } catch (err) {
                const status = err.response?.status;
                const code = err.response?.data?.code;
                if (status === 403 || status === 404 || [50001, 50013, 10003].includes(code)) {
                  // Bot tidak punya izin di channel ini — blokir pair & langsung coba channel/bot lain tanpa delay
                  blockedPairs.add(`${bot.id}:${ch.id}`);
                  continue;
                }
                logger.warn(`BotBlaster [${bot.username}] gagal kirim ke #${ch.name}: ${err.message}`);
                if (attempts >= maxAttempts) break;
              }
            }

            if (!delivered && !this.abortRequested) {
              const st = botStats.get(bot.id);
              if (st) st.failed++;
              this.activeProgress.failed++;
            }
          }
        };

        await Promise.all(Array.from({ length: perBotConcurrency }, () => runWorker()));
      }));

      const finishedAt = Date.now();
      const durationMs = finishedAt - startedAt;

      const batchRecord = {
        batchId,
        guildId,
        guildName: this.config.guildName || guildId,
        startedAt,
        finishedAt,
        durationMs,
        aborted: this.abortRequested,
        requestedText: reqTextCount,
        requestedImage: reqImageCount,
        sentText: this.activeProgress.sentText,
        sentImage: this.activeProgress.sentImage,
        failed: this.activeProgress.failed,
        deletedCount: 0,
        botSummary: Array.from(botStats.values()),
      };

      this.history.batches.unshift(batchRecord);
      this._addLog(
        this.activeProgress.failed === 0 ? 'SUCCESS' : 'PARTIAL',
        `Terkirim ${this.activeProgress.sent}/${totalRequested} pesan dalam ${(durationMs / 1000).toFixed(2)}s`,
        `Server: ${batchRecord.guildName} | Teks: ${batchRecord.sentText}, Gambar: ${batchRecord.sentImage}, Gagal: ${batchRecord.failed}`
      );
      this._saveHistory();
      historySavedCleanly = true;

      this._emit('blaster_done', batchRecord);
      this._emit(
        'success',
        `⚡ Multi-Bot Blast selesai (${(durationMs / 1000).toFixed(2)}s): <b>${batchRecord.sentText} teks + ${batchRecord.sentImage} gambar</b> terkirim oleh ${participatingBots.length} bot resmi!`
      );

      return {
        success: true,
        batch: batchRecord,
        activeMessageCount: this.history.activeMessages.length,
      };
    } finally {
      if (activeRecorded.length > 0 && !historySavedCleanly) {
        this._saveHistory();
      }
      this.isRunning = false;
      this.abortRequested = false;
      this.activeProgress = null;
    }
  }

  // ─── Hapus Cepat Selektif TANPA DELAY ────────────────────────

  async deleteSentMessages({ batchId = null } = {}) {
    if (this.isDeleting) {
      throw new Error('Proses penghapusan sedang berlangsung...');
    }

    const targets = batchId
      ? this.history.activeMessages.filter(m => m.batchId === batchId)
      : [...this.history.activeMessages];

    if (targets.length === 0) {
      return {
        success: true,
        deleted: 0,
        alreadyGone: 0,
        failed: 0,
        remainingActive: this.history.activeMessages.length,
        durationMs: 0,
      };
    }

    this.isDeleting = true;
    const startedAt = Date.now();

    try {
      const bots = await discordBotPool.listBots();
      const validBots = bots.filter(b => b.valid && b.token);
      if (validBots.length === 0) {
        throw new Error('Tidak ada Official Discord Bot token yang valid di Bot Pool untuk menghapus pesan.');
      }

      const tokenByBotId = new Map(validBots.map(b => [b.id, b.token]));
      const fallbackTokens = validBots.map(b => b.token);

      // Kelompokkan HANYA ID pesan yang tercatat oleh Blaster berdasarkan channelId
      const byChannel = new Map();
      for (const msg of targets) {
        if (!byChannel.has(msg.channelId)) byChannel.set(msg.channelId, []);
        byChannel.get(msg.channelId).push(msg);
      }

      const deletedIds = new Set();
      const alreadyGoneIds = new Set();
      let failedCount = 0;
      const guildsWithoutBulkPerm = new Set();
      const now = Date.now();

      const deleteSingleMessage = async (msg) => {
        const senderToken = tokenByBotId.get(msg.botId);
        const tryOrder = [];
        if (senderToken) tryOrder.push(senderToken);
        for (const t of fallbackTokens) {
          if (t !== senderToken) tryOrder.push(t);
        }

        for (const tok of tryOrder) {
          try {
            const r = await discordBotPool.deleteChannelMessage(tok, msg.channelId, msg.id);
            if (r.alreadyDeleted) alreadyGoneIds.add(msg.id);
            else deletedIds.add(msg.id);
            return true;
          } catch (err) {
            const st = err.response?.status;
            // Jika 403, coba bot lain yang mungkin punya Manage Messages
            if (st === 403) continue;
            break;
          }
        }
        failedCount++;
        return false;
      };

      const deleteListIndividuallyParallel = async (msgs) => {
        // Jalankan dalam grup paralel ukuran 5 agar tidak memicu stall panjang, tanpa delay buatan
        const workerCount = Math.min(5, msgs.length);
        const q = [...msgs];
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (q.length > 0) {
            const item = q.shift();
            if (item) await deleteSingleMessage(item);
          }
        }));
      };

      // Eksekusi seluruh channel SECARA PARALEL TANPA DELAY
      await Promise.all(Array.from(byChannel.entries()).map(async ([channelId, msgs]) => {
        const guildId = msgs[0]?.guildId || '';
        const bulkEligible = [];
        const singleOnly = [];

        for (const m of msgs) {
          const ts = getSnowflakeTimestamp(m.id) || m.sentAt || 0;
          if (ts > 0 && (now - ts) < FOURTEEN_DAYS_MS) {
            bulkEligible.push(m);
          } else {
            singleOnly.push(m);
          }
        }

        // Proses Bulk-Delete per 100 pesan (hanya ID pesan hasil Blaster!)
        for (let i = 0; i < bulkEligible.length; i += 100) {
          const chunk = bulkEligible.slice(i, i + 100);
          if (chunk.length === 1) {
            singleOnly.push(chunk[0]);
            continue;
          }

          if (guildsWithoutBulkPerm.has(guildId)) {
            await deleteListIndividuallyParallel(chunk);
            continue;
          }

          let bulkDone = false;
          let got403Count = 0;
          const chunkIds = chunk.map(m => m.id);

          for (const bot of validBots) {
            try {
              await discordBotPool.bulkDeleteChannelMessages(bot.token, channelId, chunkIds);
              chunkIds.forEach(id => deletedIds.add(id));
              bulkDone = true;
              break;
            } catch (err) {
              const st = err.response?.status;
              if (st === 403) {
                got403Count++;
                continue;
              }
              // Misal 400 (salah satu pesan >14 hari atau hanya 1 tersisa yang valid): fallback hapus satuan paralel
              break;
            }
          }

          if (!bulkDone) {
            if (got403Count === validBots.length && guildId) {
              guildsWithoutBulkPerm.add(guildId);
            }
            await deleteListIndividuallyParallel(chunk);
          }
        }

        if (singleOnly.length > 0) {
          await deleteListIndividuallyParallel(singleOnly);
        }
      }));

      // Bersihkan ID yang berhasil terhapus / sudah tidak ada dari activeMessages
      const clearedIds = new Set([...deletedIds, ...alreadyGoneIds]);
      if (clearedIds.size > 0) {
        this.history.activeMessages = this.history.activeMessages.filter(m => !clearedIds.has(m.id));
        // Update deletedCount per batch
        const deletedPerBatch = {};
        targets.forEach(m => {
          if (clearedIds.has(m.id)) {
            deletedPerBatch[m.batchId] = (deletedPerBatch[m.batchId] || 0) + 1;
          }
        });
        this.history.batches.forEach(b => {
          if (deletedPerBatch[b.batchId]) {
            b.deletedCount = (b.deletedCount || 0) + deletedPerBatch[b.batchId];
          }
        });
      }

      const durationMs = Date.now() - startedAt;
      const totalCleared = deletedIds.size + alreadyGoneIds.size;

      this._addLog(
        failedCount === 0 ? 'DELETED' : 'PARTIAL_DELETE',
        `Dihapus ${deletedIds.size} pesan (+${alreadyGoneIds.size} sudah hilang) dalam ${(durationMs / 1000).toFixed(2)}s`,
        `Sisa aktif: ${this.history.activeMessages.length} | Gagal: ${failedCount}`
      );
      this._saveHistory();

      const result = {
        success: true,
        deleted: deletedIds.size,
        alreadyGone: alreadyGoneIds.size,
        totalCleared,
        failed: failedCount,
        remainingActive: this.history.activeMessages.length,
        durationMs,
      };

      this._emit('blaster_deleted', result);
      this._emit(
        'warning',
        `⚡ Hapus Cepat Selesai (${(durationMs / 1000).toFixed(2)}s): <b>${deletedIds.size} pesan</b> hasil blaster dihapus tanpa menyentuh chat lain!`
      );

      return result;
    } finally {
      this.isDeleting = false;
    }
  }
}

module.exports = new BotBlasterManager();
