// ============================================================
//   UTILS / TGTODISCORDSTORE.JS
//   Manajemen mapping: Telegram Chat → Discord Webhook
//   Persistent ke: data/tg-to-dc-channels.json
//   Hot-reload: edit file → berlaku tanpa restart
//
//   Format JSON:
//   [
//     {
//       "name":        "nama bebas",
//       "tgChatId":   "-1001234567890",
//       "tgThreadId": null,          ← Topic/Thread TG (opsional)
//       "botKey":     "1",           ← TELEGRAM_BOT_X yang akan listen
//       "dcWebhookUrl": "https://discord.com/api/webhooks/xxx/yyy"
//     }
//   ]
// ============================================================

'use strict';

const fs     = require('fs');
const path   = require('path');
const logger = require('./logger');

const CHANNELS_FILE = path.join(__dirname, '..', 'data', 'tg-to-dc-channels.json');

/**
 * Normalisasi input TG Chat ID (trim spasi, dukung format link t.me/c/xxxx/yy)
 */
function normalizeTgChatId(raw) {
  let s = String(raw || '').trim();
  const linkMatch = s.match(/t\.me\/c\/(\d+)/i);
  if (linkMatch) {
    return `-100${linkMatch[1]}`;
  }
  return s.replace(/\s+/g, '');
}

/**
 * Ambil digit inti Chat ID tanpa prefix -100 atau -
 * Memastikan tetap cocok baik PeerChannel (-100xxx), PeerChat (-xxx), atau angka polos (xxx)
 */
function extractBareTgId(raw) {
  const s = normalizeTgChatId(raw);
  if (/^-100\d+$/.test(s) && s.length > 4) return s.slice(4);
  if (/^-\d+$/.test(s) && s.length > 1) return s.slice(1);
  return s;
}

/**
 * Normalisasi input Topic / Thread ID Telegram
 */
function normalizeTgThreadId(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const m = s.match(/(\d+)/);
  if (!m) return null;
  const num = m[1];
  return num === '0' ? null : num;
}

class TgToDiscordStore {
  constructor() {
    this.channels  = [];
    this._map      = null; // Map: `${tgChatId}:${tgThreadId||''}` → channel config
    this._bareMap  = null; // Map: `${bareChatId}:${tgThreadId||''}` → channel config
    this._threadsByBareChat = new Map(); // Map: bareChatId → Set<tgThreadId>
    this._watcher  = null;
    this._debounce = null;
    this._ensureDir();
    this._load();
  }

  // ─── Internal ────────────────────────────────────────────────────────────────

  _ensureDir() {
    const dir = path.dirname(CHANNELS_FILE);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  _load() {
    try {
      if (fs.existsSync(CHANNELS_FILE)) {
        const raw = JSON.parse(fs.readFileSync(CHANNELS_FILE, 'utf-8'));
        if (Array.isArray(raw)) {
          this.channels = raw.map(ch => ({
            name:         String(ch.name || `tg-channel-${Date.now()}`).trim(),
            tgChatId:     normalizeTgChatId(ch.tgChatId),
            tgThreadId:   normalizeTgThreadId(ch.tgThreadId),
            botKey:       String(ch.botKey || '1').trim(),
            dcWebhookUrl: String(ch.dcWebhookUrl || '').trim(),
            autoPingText: ch.autoPingText || null,
            autoPingPosition: ch.autoPingPosition || 'bottom',
            channelTag:   ch.channelTag !== undefined ? !!ch.channelTag : false,
            ghostPing:    ch.ghostPing !== undefined ? !!ch.ghostPing : false,
          }));
          this._rebuildMap();
          return true;
        }
      }
    } catch (err) {
      logger.warn('tgToDiscordStore: gagal baca tg-to-dc-channels.json', err.message);
    }
    return false;
  }

  _save() {
    try {
      this._ensureDir();
      fs.writeFileSync(CHANNELS_FILE, JSON.stringify(this.channels, null, 2), 'utf-8');
      return true;
    } catch (err) {
      logger.warn('tgToDiscordStore: gagal simpan tg-to-dc-channels.json', err.message);
      return false;
    }
  }

  /** Rebuild lookup Map dari array channels */
  _rebuildMap() {
    this._map = new Map();
    this._bareMap = new Map();
    this._threadsByBareChat = new Map();

    for (const ch of this.channels) {
      if (!ch.dcWebhookUrl) continue;
      const chatId = normalizeTgChatId(ch.tgChatId);
      const bareId = extractBareTgId(chatId);
      const threadId = normalizeTgThreadId(ch.tgThreadId);

      // Key: chatId saja (jika tidak ada threadId) ATAU chatId:threadId
      const key = threadId ? `${chatId}:${threadId}` : chatId;
      const bareKey = threadId ? `${bareId}:${threadId}` : bareId;

      this._map.set(key, ch);
      if (!this._bareMap.has(bareKey)) {
        this._bareMap.set(bareKey, ch);
      }

      if (threadId && bareId) {
        if (!this._threadsByBareChat.has(bareId)) {
          this._threadsByBareChat.set(bareId, new Set());
        }
        this._threadsByBareChat.get(bareId).add(threadId);
      }
    }
  }

  // ─── Publik: Lookup ──────────────────────────────────────────────────────────

  /**
   * Cari config berdasarkan TG Chat ID dan Thread ID (opsional).
   * Prioritas: exact match (chatId+threadId) → bare ID match → General topic (1) → catch-all (chatId tanpa thread)
   * Jika isNonForum=true (grup biasa / channel broadcast yang TIDAK punya fitur Topic, tetapi user terlanjur
   * mengisi angka message ID di kolom Topic saat copy link t.me/c/xxx/27), fallback ke mapping chat tersebut.
   */
  findByTgChat(tgChatId, tgThreadId = null, opts = {}) {
    const chatStr = normalizeTgChatId(tgChatId);
    const bareStr = extractBareTgId(chatStr);
    const threadStr = opts.isNonForum ? null : normalizeTgThreadId(tgThreadId);

    if (threadStr) {
      const exact = this._map?.get(`${chatStr}:${threadStr}`) || this._bareMap?.get(`${bareStr}:${threadStr}`);
      if (exact) return exact;
    } else {
      // Pesan di topic General (tanpa replyTo) dapat cocok jika mapping diisi thread "1"
      const general = this._map?.get(`${chatStr}:1`) || this._bareMap?.get(`${bareStr}:1`);
      if (general) return general;
    }

    const catchAll = this._map?.get(chatStr) || this._bareMap?.get(bareStr) || null;
    if (catchAll) return catchAll;

    // Fallback aman KHUSUS grup non-forum yang hanya punya 1 mapping tetapi kolom Topic terisi tidak sengaja
    if (opts.isNonForum) {
      const allForChat = this.findAllByChat(chatStr).filter(c => !!c.dcWebhookUrl);
      if (allForChat.length === 1) return allForChat[0];
    }

    return null;
  }

  /** Cek apakah tgChatId ada dalam mapping (mendukung pencocokan bare ID) */
  hasChat(tgChatId) {
    const chatStr = normalizeTgChatId(tgChatId);
    const bareStr = extractBareTgId(chatStr);
    return this.channels.some(c => {
      if (!c.dcWebhookUrl) return false;
      return c.tgChatId === chatStr || extractBareTgId(c.tgChatId) === bareStr;
    });
  }

  /** Cek apakah threadId tertentu terdaftar untuk tgChatId ini */
  hasThreadMapping(tgChatId, tgThreadId) {
    const bareStr = extractBareTgId(tgChatId);
    const threadStr = normalizeTgThreadId(tgThreadId);
    if (!bareStr || !threadStr) return false;
    return this._threadsByBareChat.get(bareStr)?.has(threadStr) || false;
  }

  /** Ambil daftar unik chat Telegram yang sedang dimapping */
  getUniqueChats() {
    const seen = new Map();
    for (const ch of this.channels) {
      if (!ch.dcWebhookUrl || !ch.tgChatId) continue;
      const bare = extractBareTgId(ch.tgChatId);
      if (bare && !seen.has(bare)) {
        seen.set(bare, { tgChatId: ch.tgChatId, bareId: bare, name: ch.name });
      }
    }
    return Array.from(seen.values());
  }

  // ─── Publik: CRUD ─────────────────────────────────────────────────────────────

  /**
   * Tambah atau update mapping.
   * @param {{ name, tgChatId, tgThreadId, botKey, dcWebhookUrl }} channel
   */
  add(channel) {
    if (!channel.tgChatId || !channel.dcWebhookUrl) {
      logger.warn('tgToDiscordStore: tgChatId dan dcWebhookUrl wajib diisi');
      return null;
    }
    const ch = {
      name:         String(channel.name || `tg-ch-${this.channels.length + 1}`).trim(),
      tgChatId:     normalizeTgChatId(channel.tgChatId),
      tgThreadId:   normalizeTgThreadId(channel.tgThreadId),
      botKey:       String(channel.botKey || '1').trim(),
      dcWebhookUrl: String(channel.dcWebhookUrl).trim(),
      autoPingText: channel.autoPingText || null,
      autoPingPosition: channel.autoPingPosition || 'bottom',
      channelTag:   channel.channelTag !== undefined ? !!channel.channelTag : false,
      ghostPing:    channel.ghostPing !== undefined ? !!channel.ghostPing : false,
    };
    // Cari existing (match by tgChatId + tgThreadId)
    const idx = this.channels.findIndex(c =>
      (c.tgChatId === ch.tgChatId || extractBareTgId(c.tgChatId) === extractBareTgId(ch.tgChatId)) &&
      (c.tgThreadId || null) === (ch.tgThreadId || null)
    );
    if (idx >= 0) {
      this.channels[idx] = ch;
    } else {
      this.channels.push(ch);
    }
    this._save();
    this._rebuildMap();
    logger.info(`tgToDiscordStore: mapping [${ch.name}] TG:${ch.tgChatId}${ch.tgThreadId ? ` (Topic:${ch.tgThreadId})` : ''} → DC Webhook ditambahkan`);
    return ch;
  }

  /**
   * Hapus mapping berdasarkan tgChatId (dan opsional tgThreadId)
   * @param {string} tgChatId
   * @param {string|null} tgThreadId
   */
  remove(tgChatId, tgThreadId = null) {
    const before = this.channels.length;
    const normChat = normalizeTgChatId(tgChatId);
    const bareChat = extractBareTgId(normChat);
    const normThread = normalizeTgThreadId(tgThreadId);
    this.channels = this.channels.filter(c => {
      if (c.tgChatId !== normChat && extractBareTgId(c.tgChatId) !== bareChat) return true;
      if (normThread && c.tgThreadId !== normThread) return true;
      return false;
    });
    if (this.channels.length < before) {
      this._save();
      this._rebuildMap();
      return true;
    }
    return false;
  }

  /** Hapus berdasarkan index (untuk dashboard) */
  removeByIndex(idx) {
    if (idx < 0 || idx >= this.channels.length) return false;
    this.channels.splice(idx, 1);
    this._save();
    this._rebuildMap();
    return true;
  }

  /** Cari channel by tgChatId (array, bisa banyak thread) */
  findAllByChat(tgChatId) {
    const normChat = normalizeTgChatId(tgChatId);
    const bareChat = extractBareTgId(normChat);
    return this.channels.filter(c => c.tgChatId === normChat || extractBareTgId(c.tgChatId) === bareChat);
  }

  /** Daftar semua channel */
  list() {
    return [...this.channels];
  }

  /**
   * Import banyak mapping TG→DC sekaligus (1x tulis disk & 1x rebuild Map).
   * @param {Array} items
   * @param {{ mode?: 'merge'|'replace' }} opts
   */
  importBulk(items = [], opts = {}) {
    const mode = opts.mode === 'replace' ? 'replace' : 'merge';
    const validItems = Array.isArray(items)
      ? items.filter(ch => ch && ch.tgChatId && ch.dcWebhookUrl)
      : [];

    const normalize = (ch, fallbackIdx) => ({
      name:             String(ch.name || `tg-ch-${fallbackIdx}`).trim(),
      tgChatId:         normalizeTgChatId(ch.tgChatId),
      tgThreadId:       normalizeTgThreadId(ch.tgThreadId),
      botKey:           String(ch.botKey || '1').trim(),
      dcWebhookUrl:     String(ch.dcWebhookUrl).trim(),
      autoPingText:     ch.autoPingText || null,
      autoPingPosition: ch.autoPingPosition || 'bottom',
      channelTag:       ch.channelTag !== undefined ? !!ch.channelTag : false,
      ghostPing:        ch.ghostPing !== undefined ? !!ch.ghostPing : false,
    });

    const keyOf = (ch) => `${extractBareTgId(ch.tgChatId)}:${ch.tgThreadId || ''}`;
    let added = 0;
    let updated = 0;

    if (mode === 'replace') {
      const dedup = new Map();
      validItems.forEach((raw, i) => {
        const norm = normalize(raw, i + 1);
        dedup.set(keyOf(norm), norm);
      });
      this.channels = Array.from(dedup.values());
      added = this.channels.length;
    } else {
      const idxByKey = new Map(this.channels.map((c, idx) => [keyOf(c), idx]));
      validItems.forEach((raw, i) => {
        const norm = normalize(raw, this.channels.length + i + 1);
        const k = keyOf(norm);
        const existingIdx = idxByKey.get(k);
        if (existingIdx !== undefined) {
          this.channels[existingIdx] = norm;
          updated++;
        } else {
          idxByKey.set(k, this.channels.length);
          this.channels.push(norm);
          added++;
        }
      });
    }

    this._save();
    this._rebuildMap();
    return { added, updated, total: this.channels.length, skipped: Math.max(0, (Array.isArray(items) ? items.length : 0) - validItems.length) };
  }

  get size() { return this.channels.length; }

  // ─── Hot-reload ───────────────────────────────────────────────────────────────

  startWatcher() {
    if (this._watcher) return;
    if (!fs.existsSync(CHANNELS_FILE)) return;

    try {
      this._watcher = fs.watch(CHANNELS_FILE, (event) => {
        if (event !== 'change') return;
        clearTimeout(this._debounce);
        this._debounce = setTimeout(() => {
          const ok = this._load();
          if (ok) {
            logger.success(`🔄 tg-to-dc-channels.json hot-reload! ${this.size} mapping aktif`);
          }
        }, 600);
      });
      logger.info('tgToDiscordStore: hot-reload aktif');
    } catch (err) {
      logger.warn('tgToDiscordStore: hot-reload tidak aktif', err.message);
    }
  }
}

const storeInstance = new TgToDiscordStore();
storeInstance.normalizeTgChatId = normalizeTgChatId;
storeInstance.extractBareTgId = extractBareTgId;
storeInstance.normalizeTgThreadId = normalizeTgThreadId;

module.exports = storeInstance;
