// ============================================================
//   UTILS / DISCORDREGISTRY.JS
//   Penyimpan sementara (registry) token Discord ke user tag (username) & status
// ============================================================

'use strict';

class DiscordRegistry {
  constructor() {
    this.tags     = new Map(); // token string -> tag string (e.g. user#1234)
    this.statuses = new Map(); // token string -> status ('online' | 'connecting' | 'error')
    this.errors   = new Map(); // token string -> error message string
    this.clients  = [];        // Array of active Discord Client instances
  }

  /**
   * Daftarkan client Discord yang aktif
   * @param {object} client 
   */
  addClient(client) {
    if (client && !this.clients.includes(client)) {
      this.clients.push(client);
    }
  }

  /**
   * Hapus client (akun dihapus dari dashboard)
   */
  removeClient(client, token = null) {
    this.clients = this.clients.filter(c => c !== client);
    if (token) {
      const t = String(token).trim();
      this.tags.delete(t); this.statuses.delete(t); this.errors.delete(t);
    }
  }

  /**
   * Dapatkan semua client Discord aktif
   * @returns {Array}
   */
  getClients() {
    return this.clients;
  }

  /**
   * Cari guild di seluruh client yang terdaftar
   * @param {string} guildId 
   * @returns {object|null}
   */
  findGuild(guildId) {
    if (!guildId) return null;
    for (const c of this.clients) {
      const g = c.guilds?.cache?.get(guildId);
      if (g) return g;
    }
    return null;
  }

  /**
   * Cari atau fetch channel/thread di seluruh client yang terdaftar
   * @param {string} channelId 
   * @returns {Promise<object|null>}
   */
  async findChannel(channelId) {
    if (!channelId) return null;
    // 1. Cek cache
    for (const c of this.clients) {
      const ch = c.channels?.cache?.get(channelId);
      if (ch) return ch;
    }
    // 2. Fetch REST hanya sekali per channel tak dikenal dalam 10 menit, dan hanya
    //    pakai satu akun yang online. Memanggil fetch beruntun di semua akun untuk
    //    channel yang tidak bisa diakses = rentetan 403/404 = akun user ter-flag Discord.
    const now = Date.now();
    this._missCache = this._missCache || new Map();
    const lastMiss = this._missCache.get(channelId);
    if (lastMiss && now - lastMiss < 10 * 60 * 1000) return null;

    const c = this.clients.find(cl => cl.isReady?.() && cl.user);
    if (c) {
      try {
        const fetched = await c.channels?.fetch(channelId).catch(() => null);
        if (fetched) return fetched;
      } catch (_) {}
    }
    this._missCache.set(channelId, now);
    if (this._missCache.size > 2000) this._missCache.clear();
    return null;
  }

  /**
   * Cari semua client yang bisa melihat channelId tertentu (via cache)
   * @param {string} channelId
   * @param {object} [excludeClient] - Client yang dikecualikan (biasanya yang sudah gagal)
   * @returns {Array} Array of Discord Client instances
   */
  findClientsForChannel(channelId, excludeClient = null) {
    const result = [];
    for (const c of this.clients) {
      if (c === excludeClient) continue;
      const ch = c.channels?.cache?.get(channelId);
      if (ch) result.push(c);
    }
    return result;
  }

  /**
   * Simpan mapping token ke user tag dan set status online
   * @param {string} token 
   * @param {string} tag 
   */
  setTag(token, tag) {
    if (token) {
      const t = String(token).trim();
      this.tags.set(t, tag);
      this.statuses.set(t, 'online');
      this.errors.delete(t);
    }
  }

  /**
   * Simpan status koneksi akun
   * @param {string} token 
   * @param {'online'|'connecting'|'error'} status 
   * @param {string|null} tag 
   * @param {string|null} error 
   */
  setStatus(token, status, tag = null, error = null) {
    if (token) {
      const t = String(token).trim();
      this.statuses.set(t, status);
      if (tag) this.tags.set(t, tag);
      if (error) this.errors.set(t, error);
      else if (status === 'online') this.errors.delete(t);
    }
  }

  /**
   * Ambil data lengkap token (tag, status, error)
   * @param {string} token 
   */
  getInfo(token) {
    if (!token) return { tag: '', status: '', error: '' };
    const t = String(token).trim();
    return {
      tag: this.tags.get(t) || '',
      status: this.statuses.get(t) || '',
      error: this.errors.get(t) || ''
    };
  }

  /**
   * Dapatkan user tag berdasarkan token
   * @param {string} token 
   * @returns {string|null}
   */
  getTag(token) {
    if (!token) return null;
    return this.tags.get(String(token).trim()) || null;
  }
}

module.exports = new DiscordRegistry();
