// ============================================================
//   ECOSYSTEM.CONFIG.JS - PM2 PROCESS MANAGER (DYNAMIC)
//   Mendukung multi-instance bot di VPS tanpa bentrok port / nama
// ============================================================

// Muat variabel lingkungan dari file .env secara aman
try {
  require('dotenv').config({ override: true });
} catch (e) {
  // Fallback jika package dotenv belum terinstall di environment tertentu
}

// Konfigurasi Dinamis dari .env (Anti-Tabrakan Port & Nama Proses)
const APP_NAME = process.env.PM2_APP_NAME || "discord-to-telegram-mirror";
let PORT = process.env.PORT || process.env.HEALTH_PORT || "7080";
if (["5005", "3000", "5000", "3333", "5080", "8080"].includes(String(PORT))) PORT = "7080";
const MAX_RAM = process.env.MAX_RAM_MB ? `${process.env.MAX_RAM_MB}M` : "550M";

module.exports = {
  apps: [
    {
      name: APP_NAME,
      script: "index.js",
      exec_mode: "fork",
      watch: false,

      max_memory_restart: MAX_RAM,
      node_args: "--max-old-space-size=512 --expose-gc",
      autorestart: true,
      // Restart beruntun = login ulang beruntun = token Discord di-reset.
      // Jeda panjang + backoff eksponensial, dan TANPA cron_restart terjadwal.
      exp_backoff_restart_delay: 30000,
      restart_delay: 30000,
      min_uptime: 60000,
      max_restarts: 10,
      kill_timeout: 5000,
      env: {
        NODE_ENV: "production",
        PORT: PORT,
        HEALTH_PORT: PORT
      }
    }
  ]
};
