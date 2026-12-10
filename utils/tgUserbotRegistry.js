// ============================================================
//   UTILS / TGUSERBOTREGISTRY.JS
//   Registry status koneksi akun Telegram Userbot (TG → DC)
// ============================================================

'use strict';

function maskSession(session) {
  if (!session || typeof session !== 'string') return '';
  const s = session.trim();
  if (s.length <= 14) return s;
  return `${s.slice(0, 8)}...${s.slice(-6)}`;
}

function formatFriendlyError(errMsg) {
  const msg = String(errMsg || '').trim();
  if (!msg) return 'Gagal terhubung ke Telegram';
  if (msg.includes('AUTH_KEY_DUPLICATED')) {
    return 'AUTH_KEY_DUPLICATED (Session bentrok / mati — generate ulang session)';
  }
  if (msg.includes('AUTH_KEY_UNREGISTERED') || msg.includes('SESSION_REVOKED')) {
    return 'Session dicabut / kedaluwarsa — generate ulang session';
  }
  if (msg.includes('USER_DEACTIVATED')) {
    return 'Akun Telegram dibanned / dinonaktifkan';
  }
  if (msg.includes('API_ID_INVALID')) {
    return 'TG_API_ID atau TG_API_HASH tidak valid';
  }
  return msg.length > 110 ? msg.slice(0, 110) + '...' : msg;
}

class TgUserbotRegistry {
  constructor() {
    this.accounts = new Map(); // index (1-based) -> status record
    this.clients  = new Map(); // index (1-based) -> TelegramClient
    this.enabled  = true;
    this.hasApiCreds = false;
    this.configError = null;
  }

  setConfigState({ enabled, hasApiCreds, configError = null }) {
    if (enabled !== undefined) this.enabled = Boolean(enabled);
    if (hasApiCreds !== undefined) this.hasApiCreds = Boolean(hasApiCreds);
    this.configError = configError;
  }

  setStatus(accountNum, status, { name = '', username = '', userId = '', error = '', session = '', client = null } = {}) {
    const idx = Number(accountNum) || 1;
    const prev = this.accounts.get(idx) || {};
    const record = {
      index: idx,
      status, // 'online' | 'connecting' | 'error' | 'not_configured' | 'disabled'
      name: name !== undefined && name !== '' ? name : (status === 'online' ? prev.name || '' : ''),
      username: username !== undefined && username !== '' ? username : (status === 'online' ? prev.username || '' : ''),
      userId: userId !== undefined && userId !== '' ? String(userId) : (status === 'online' ? prev.userId || '' : ''),
      error: error ? formatFriendlyError(error) : '',
      rawError: error ? String(error) : '',
      sessionPreview: session ? maskSession(session) : (prev.sessionPreview || ''),
      updatedAt: new Date().toISOString(),
    };
    this.accounts.set(idx, record);
    if (client) {
      this.clients.set(idx, client);
    } else if (status === 'error' || status === 'disabled' || status === 'not_configured') {
      this.clients.delete(idx);
    }
    return record;
  }

  clearAccounts() {
    this.accounts.clear();
    this.clients.clear();
  }

  /**
   * Ambil daftar status semua akun berdasarkan daftar session di .env saat ini.
   * @param {string} rawSessions
   */
  getAllStatuses(rawSessions = '') {
    const sessions = String(rawSessions || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);

    if (!this.enabled) {
      return [{
        index: 1,
        status: 'disabled',
        name: '',
        username: '',
        userId: '',
        error: 'TG_TO_DC_ENABLED=false di .env',
        rawError: 'TG_TO_DC_ENABLED=false',
        sessionPreview: sessions[0] ? maskSession(sessions[0]) : '',
        connected: false,
        updatedAt: new Date().toISOString(),
      }];
    }

    if (!this.hasApiCreds) {
      return [{
        index: 1,
        status: 'not_configured',
        name: '',
        username: '',
        userId: '',
        error: 'TG_API_ID atau TG_API_HASH belum diisi',
        rawError: 'Missing TG_API_ID / TG_API_HASH',
        sessionPreview: sessions[0] ? maskSession(sessions[0]) : '',
        connected: false,
        updatedAt: new Date().toISOString(),
      }];
    }

    if (sessions.length === 0) {
      return [{
        index: 1,
        status: 'not_configured',
        name: '',
        username: '',
        userId: '',
        error: 'TG_USER_SESSIONS belum diisi',
        rawError: 'Missing TG_USER_SESSIONS',
        sessionPreview: '',
        connected: false,
        updatedAt: new Date().toISOString(),
      }];
    }

    const result = [];
    for (let i = 0; i < sessions.length; i++) {
      const idx = i + 1;
      const preview = maskSession(sessions[i]);
      const stored = this.accounts.get(idx);
      const client = this.clients.get(idx);

      if (!stored) {
        result.push({
          index: idx,
          status: 'error',
          name: '',
          username: '',
          userId: '',
          error: this.configError || 'Belum aktif — klik Restart Bot jika baru diubah',
          rawError: this.configError || 'Not initialized',
          sessionPreview: preview,
          connected: false,
          updatedAt: null,
        });
        continue;
      }

      // Cek apakah session di .env berubah sejak terakhir startup
      const sessionChanged = stored.sessionPreview && preview && stored.sessionPreview !== preview;
      if (sessionChanged) {
        result.push({
          ...stored,
          status: 'error',
          error: 'Session diubah di .env — Restart Bot untuk menghubungkan session baru',
          sessionPreview: preview,
          connected: false,
        });
        continue;
      }

      const isSocketConnected = client ? Boolean(client.connected) : (stored.status === 'online');
      let effectiveStatus = stored.status;
      let effectiveError = stored.error;
      if (stored.status === 'online' && client && !client.connected) {
        effectiveStatus = 'error';
        effectiveError = 'Koneksi ke Telegram terputus (disconnected)';
      }

      result.push({
        ...stored,
        status: effectiveStatus,
        error: effectiveError,
        connected: effectiveStatus === 'online' && isSocketConnected,
      });
    }

    return result;
  }

  getSummary(rawSessions = '') {
    const accounts = this.getAllStatuses(rawSessions);
    const onlineAccounts = accounts.filter(a => a.status === 'online');
    const connectingAccounts = accounts.filter(a => a.status === 'connecting');
    const errorAccounts = accounts.filter(a => a.status === 'error');

    let status = 'error';
    if (!this.enabled) status = 'disabled';
    else if (!this.hasApiCreds || !String(rawSessions || '').trim()) status = 'not_configured';
    else if (onlineAccounts.length > 0 && errorAccounts.length === 0 && connectingAccounts.length === 0) status = 'online';
    else if (onlineAccounts.length > 0) status = 'partial';
    else if (connectingAccounts.length > 0) status = 'connecting';
    else status = 'error';

    const firstOnline = onlineAccounts[0];
    const firstIssue = errorAccounts[0] || accounts[0];

    let label = 'Tidak Terhubung';
    if (status === 'online') {
      const handle = firstOnline.username
        ? `@${firstOnline.username}`
        : (firstOnline.userId ? `ID:${firstOnline.userId}` : `#${firstOnline.index}`);
      label = onlineAccounts.length > 1
        ? `Terhubung (${onlineAccounts.length}/${accounts.length} Akun)`
        : `Terhubung: ${firstOnline.name ? `${firstOnline.name} (${handle})` : handle}`;
    } else if (status === 'partial') {
      label = `Sebagian Terhubung (${onlineAccounts.length}/${accounts.length})`;
    } else if (status === 'connecting') {
      label = 'Menghubungkan ke Telegram...';
    } else if (status === 'disabled') {
      label = 'Nonaktif (TG_TO_DC_ENABLED=false)';
    } else if (status === 'not_configured') {
      label = firstIssue?.error ? `Belum Terhubung: ${firstIssue.error}` : 'Belum Dikonfigurasi';
    } else {
      label = firstIssue?.error ? `Tidak Terhubung: ${firstIssue.error}` : 'Tidak Terhubung';
    }

    return {
      status,
      connected: onlineAccounts.length > 0,
      onlineCount: onlineAccounts.length,
      totalCount: accounts.length,
      label,
      error: status === 'online' ? '' : (firstIssue?.error || ''),
      accounts,
    };
  }
}

module.exports = new TgUserbotRegistry();
