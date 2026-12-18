// ============================================================
//   UTILS / INSTANCELOCK.JS
//   Mencegah bot dari folder yang SAMA berjalan 2x bersamaan.
//   Dua instance = setiap akun Discord login 2 sesi sekaligus =
//   token di-reset Discord + port & tunnel saling tabrak.
//
//   Setiap folder bot punya instanceId unik (hash path folder), jadi
//   copy bot lain di folder berbeda (V5.1, V5.2, dst.) TIDAK dianggap duplikat.
// ============================================================

'use strict';

const fs     = require('fs');
const path   = require('path');
const http   = require('http');
const crypto = require('crypto');

const ROOT_DIR    = path.join(__dirname, '..');
const DATA_DIR    = path.join(ROOT_DIR, 'data');
const PORT_FILE   = path.join(DATA_DIR, 'web-port.json');
const INSTANCE_ID = crypto.createHash('sha1').update(path.resolve(ROOT_DIR).toLowerCase()).digest('hex').substring(0, 12);
const STARTED_AT  = Date.now();

function readPortFile() {
  try {
    if (fs.existsSync(PORT_FILE)) return JSON.parse(fs.readFileSync(PORT_FILE, 'utf8')) || {};
  } catch (_) {}
  return {};
}

function pidAlive(pid) {
  if (!pid || pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function probeHealth(port, timeout = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ hostname: '127.0.0.1', port: Number(port), path: '/api/health', timeout }, (res) => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (_) { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

/**
 * Cek apakah ada instance lain dari folder ini yang masih hidup.
 * Diverifikasi lewat HTTP /api/health (instanceId) — bukan cuma PID,
 * supaya PID yang kebetulan dipakai ulang proses lain tidak salah terdeteksi.
 * @returns {Promise<null|{pid:number, port:number}>}
 */
async function findRunningDuplicate() {
  const info = readPortFile();
  if (!info.port || !pidAlive(info.pid)) return null;
  const health = await probeHealth(info.port);
  if (health && health.instanceId === INSTANCE_ID && health.pid !== process.pid) {
    return { pid: health.pid, port: info.port };
  }
  return null;
}

function writePortFile(port) {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PORT_FILE, JSON.stringify({
      port, pid: process.pid, instanceId: INSTANCE_ID, updatedAt: new Date().toISOString(),
    }, null, 2));
  } catch (_) {}
}

/**
 * Versi SINKRON (dipakai saat startup, sebelum login/web server apa pun jalan).
 * Menjalankan probe HTTP di proses anak singkat agar tidak ada race dengan login Discord.
 * @returns {null|{pid:number, port:number}}
 */
function findRunningDuplicateSync() {
  const info = readPortFile();
  if (!info.port || !pidAlive(info.pid)) return null;
  const script = `
    const http = require('http');
    const req = http.get({ hostname: '127.0.0.1', port: ${Number(info.port)}, path: '/api/health', timeout: 1500 }, (res) => {
      let d = ''; res.on('data', c => d += c); res.on('end', () => { process.stdout.write(d); });
    });
    req.on('error', () => {}); req.on('timeout', () => { req.destroy(); });
  `;
  try {
    const out = require('child_process').execFileSync(process.execPath, ['-e', script], { timeout: 4000, encoding: 'utf8' });
    const health = JSON.parse(out || '{}');
    if (health.instanceId === INSTANCE_ID && health.pid && health.pid !== process.pid) {
      return { pid: health.pid, port: info.port };
    }
  } catch (_) {}
  return null;
}

module.exports = { findRunningDuplicateSync, INSTANCE_ID, STARTED_AT, findRunningDuplicate, probeHealth, writePortFile, readPortFile };
