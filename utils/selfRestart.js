// ============================================================
//   UTILS / SELFRESTART.JS
//   Restart bot dengan aman — HANYA proses bot ini, tidak menyentuh
//   project lain di VPS. Dipakai oleh dashboard (/api/restart) dan
//   perintah Telegram /restart.
// ============================================================

'use strict';

const { spawn } = require('child_process');
const logger = require('./logger');

let restarting = false;

function exitForSupervisor(delayMs = 800) {
  // Railway/Render butuh exit code 1 agar container dinyalakan ulang.
  const exitCode = (process.env.RAILWAY_ENVIRONMENT || process.env.RENDER) ? 1 : 0;
  setTimeout(() => process.exit(exitCode), delayMs);
}

/**
 * Restart proses bot ini.
 * - Di PM2: `pm2 restart <pm_id>` (pakai ID unik proses ini, bukan nama → tidak salah sasaran
 *   ke project lain yang namanya mirip). TANPA --update-env supaya env basi dari proses lama
 *   tidak ikut tersimpan (.env dibaca ulang otomatis saat start).
 * - Tanpa PM2 (start.bat / start.sh loop): keluar dengan exit 0, loop launcher menyalakan ulang.
 */
function restartSelf(reason = 'manual') {
  if (restarting) return false;
  restarting = true;
  logger.warn(`🔄 Restart bot diminta (${reason})...`);

  try { require('./messageStore')._flushToDisk?.(); } catch (_) {}

  const pmId = process.env.pm_id;
  if (pmId !== undefined && /^\d+$/.test(String(pmId))) {
    try {
      const pm2Cmd = process.platform === 'win32' ? 'pm2.cmd' : 'pm2';
      // detached + unref: perintah pm2 tetap jalan walau proses bot ini dimatikan PM2
      const child = spawn(pm2Cmd, ['restart', String(pmId)], {
        detached: true,
        stdio: 'ignore',
        shell: process.platform === 'win32',
      });
      child.on('error', (err) => {
        logger.warn('pm2 CLI tidak ditemukan, fallback exit agar PM2 auto-restart:', err.message);
        exitForSupervisor(200);
      });
      child.unref();
      // Jaring pengaman: jika dalam 15 detik PM2 belum me-restart, keluar sendiri (PM2 autorestart)
      setTimeout(() => exitForSupervisor(0), 15000).unref?.();
      return true;
    } catch (err) {
      logger.warn('Gagal memanggil pm2 restart:', err.message);
    }
  }

  exitForSupervisor(800);
  return true;
}

module.exports = { restartSelf };
