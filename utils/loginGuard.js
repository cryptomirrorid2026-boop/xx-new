// ============================================================
//   UTILS / LOGINGUARD.JS
//   Pelindung token akun Discord dari reset/expired akibat perilaku bot.
//
//   Discord me-reset token akun user jika:
//     1. Token login (IDENTIFY) terlalu sering dalam waktu singkat
//        (restart beruntun, crash loop, cron restart, dsb.)
//     2. Token mati (4004) terus dicoba login ulang
//
//   Modul ini menyimpan riwayat login per akun (disimpan sebagai HASH,
//   bukan token asli) di data/login-guard.json sehingga tetap berlaku
//   walaupun proses bot restart berkali-kali.
// ============================================================

'use strict';

const fs     = require('fs');
const path   = require('path');
const crypto = require('crypto');
const logger = require('./logger');

const GUARD_FILE = path.join(__dirname, '..', 'data', 'login-guard.json');

// Batas aman login per akun (bisa diubah lewat .env)
const MAX_LOGINS_PER_HOUR = parseInt(process.env.LOGIN_GUARD_MAX_PER_HOUR || '4', 10);
const MAX_LOGINS_PER_DAY  = parseInt(process.env.LOGIN_GUARD_MAX_PER_DAY  || '20', 10);
const MIN_GAP_MS          = parseInt(process.env.LOGIN_GUARD_MIN_GAP_SEC  || '60', 10) * 1000;
const HOUR = 60 * 60 * 1000;
const DAY  = 24 * HOUR;

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token || '').trim()).digest('hex').substring(0, 24);
}

class LoginGuard {
  constructor() {
    this.data = { accounts: {} };
    this._load();
  }

  _load() {
    try {
      if (fs.existsSync(GUARD_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(GUARD_FILE, 'utf8'));
        if (parsed && typeof parsed.accounts === 'object') this.data = parsed;
      }
    } catch (err) {
      logger.warn('[LoginGuard] Gagal membaca login-guard.json, mulai baru:', err.message);
      this.data = { accounts: {} };
    }
  }

  _save() {
    try {
      const dir = path.dirname(GUARD_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(GUARD_FILE, JSON.stringify(this.data, null, 2), 'utf8');
    } catch (err) {
      logger.warn('[LoginGuard] Gagal menyimpan login-guard.json:', err.message);
    }
  }

  _acc(token) {
    const h = hashToken(token);
    if (!this.data.accounts[h]) this.data.accounts[h] = { logins: [], revokedAt: null, revokedReason: null };
    const acc = this.data.accounts[h];
    // Buang riwayat > 24 jam
    const now = Date.now();
    acc.logins = (acc.logins || []).filter(ts => now - ts < DAY);
    return acc;
  }

  /**
   * Apakah token ini sudah tercatat mati (4004 / invalid)?
   * Token yang sama tidak akan dicoba login lagi sampai diganti di .env.
   */
  isRevoked(token) {
    const acc = this.data.accounts[hashToken(token)];
    return Boolean(acc && acc.revokedAt);
  }

  markRevoked(token, reason = 'revoked') {
    const acc = this._acc(token);
    acc.revokedAt = Date.now();
    acc.revokedReason = String(reason).substring(0, 120);
    this._save();
  }

  /**
   * Hitung berapa ms harus menunggu sebelum login aman dilakukan.
   * 0 = boleh login sekarang.
   */
  getWaitMs(token) {
    const acc = this._acc(token);
    const now = Date.now();
    const logins = acc.logins;
    let wait = 0;

    if (logins.length > 0) {
      const last = logins[logins.length - 1];
      wait = Math.max(wait, last + MIN_GAP_MS - now);
    }

    const lastHour = logins.filter(ts => now - ts < HOUR);
    if (lastHour.length >= MAX_LOGINS_PER_HOUR) {
      // Tunggu sampai login tertua dalam 1 jam terakhir kedaluwarsa
      wait = Math.max(wait, lastHour[lastHour.length - MAX_LOGINS_PER_HOUR] + HOUR - now);
    }

    if (logins.length >= MAX_LOGINS_PER_DAY) {
      wait = Math.max(wait, logins[logins.length - MAX_LOGINS_PER_DAY] + DAY - now);
    }

    return Math.max(0, wait);
  }

  recordLogin(token) {
    const acc = this._acc(token);
    acc.logins.push(Date.now());
    this._save();
  }

  /** Bersihkan catatan akun yang tidak lagi ada di daftar token aktif */
  prune(activeTokens = []) {
    const keep = new Set(activeTokens.map(hashToken));
    let changed = false;
    for (const h of Object.keys(this.data.accounts)) {
      if (!keep.has(h)) { delete this.data.accounts[h]; changed = true; }
    }
    if (changed) this._save();
  }

  get limits() {
    return { perHour: MAX_LOGINS_PER_HOUR, perDay: MAX_LOGINS_PER_DAY, minGapSec: MIN_GAP_MS / 1000 };
  }
}

module.exports = new LoginGuard();
module.exports.hashToken = hashToken;
