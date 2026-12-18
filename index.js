// ============================================================
//   INDEX.JS — Entry Point Utama  v4 (Dual Mirror)
//   Bot Mirroring Discord ↔ Telegram (Dua Arah)
//   Support: Multi Discord Token, Multi Telegram Bot,
//            Delete/Edit Sync, Block User, Mute Channel,
//            Health Check, Reaction Forward, Startup Alert,
//            Dead-Letter Queue (DLQ) Anti-Gagal Forward
//            TG → Discord Mirror (BARU!)
// ============================================================

'use strict';

// Polyfill global File untuk kompatibilitas Node 18+ di cloud
if (typeof globalThis.File === 'undefined') {
  try {
    const { File } = require('node:buffer');
    if (File) globalThis.File = File;
  } catch (_) {}
}

require('dotenv').config({ override: true });

const { Client }         = require('discord.js-selfbot-v13');
const tgManager             = require('./utils/telegramManager');
const discordRegistry       = require('./utils/discordRegistry');
const envManager            = require('./utils/envManager');
const logger                = require('./utils/logger');
const RateLimiter           = require('./utils/rateLimiter');
const stats                 = require('./utils/stats');
const messageStore          = require('./utils/messageStore');
const blockedUsersStore     = require('./utils/blockedUsersStore');
const mutedChannels         = require('./utils/mutedChannels');
const channelStore          = require('./utils/channelStore');
const forwardQueue          = require('./utils/forwardQueue');
const { startWebServer, pushEvent } = require('./utils/webServer');
const { registerHandlers }  = require('./handlers/messageHandler');
const { registerTelegramCommands } = require('./handlers/telegramCommands');
const tg2dcStore            = require('./utils/tgToDiscordStore');
const tg2dcMsgStore         = require('./utils/tgToDiscordMessageStore');
const tgUserbotRegistry     = require('./utils/tgUserbotRegistry');
const { registerTgToDiscordHandlers, disconnectAll: disconnectAllTg2Dc } = require('./handlers/tgToDiscordHandler');
const memoryGuard           = require('./utils/memoryGuard');
const autoLinkManager       = require('./utils/autoLinkManager');
const promoManager          = require('./utils/promoManager');
const loginGuard            = require('./utils/loginGuard');

// ─── Banner ───────────────────────────────────────────────────────────────────
logger.banner();

// ─── Kunci satu instance (SINKRON, sebelum login Discord/Telegram & web server) ─
// Dua instance dari folder yang sama = akun Discord & session Telegram dipakai 2 kali
// = Discord/Telegram mencabut token. Instance kedua langsung berhenti di sini.
{
  const { findRunningDuplicateSync } = require('./utils/instanceLock');
  const dup = findRunningDuplicateSync();
  if (dup) {
    logger.error(`⛔ Bot dari folder ini SUDAH berjalan (PID ${dup.pid}, port ${dup.port}). Instance ini dihentikan agar token tidak dicabut Discord.`);
    process.exit(0);
  }
}
memoryGuard.start();


function cleanToken(t) {
  if (!t || typeof t !== 'string') return '';
  return t
    .replace(/^["']|["']$/g, '')
    .replace(/^(TOKEN\d*|DISCORD_TOKENS?)\s*[:=]\s*/i, '')
    .trim();
}

// ─── Validasi .env ────────────────────────────────────────────────────────────
function validateEnv() {
  const tokens = parseDiscordTokens(false);
  if (tokens.length === 0) {
    logger.warn('⚠️ PERINGATAN: Belum ada Discord Token valid. Masukkan DISCORD_TOKENS atau TOKEN1 di Variables.');
  }
}

// ─── Parse Discord Tokens ─────────────────────────────────────────────────────
function parseDiscordTokens(exitOnError = false) {
  const tokens = [];

  const add = (val) => {
    if (!val) return;
    const cleaned = cleanToken(val);
    if (cleaned && !cleaned.includes('ISI_') && !tokens.includes(cleaned)) {
      tokens.push(cleaned);
    }
  };

  // Prioritas utama: Baca langsung dari file .env (mencegah cache lama PM2 di process.env)
  const env = envManager.readEnv();
  if (env.DISCORD_TOKENS) {
    env.DISCORD_TOKENS.split(/[\r\n,]+/).forEach(add);
  }

  // Fallback: process.env.DISCORD_TOKENS
  if (tokens.length === 0 && process.env.DISCORD_TOKENS) {
    process.env.DISCORD_TOKENS.split(/[\r\n,]+/).forEach(add);
  }

  // 2. DISCORD_TOKEN
  const singleToken = env.DISCORD_TOKEN || process.env.DISCORD_TOKEN;
  if (tokens.length === 0 && singleToken) {
    singleToken.split(/[\r\n,]+/).forEach(add);
  }

  // 3. Support TOKEN1, TOKEN2, DISCORD_TOKEN_1, dll.
  const allVars = { ...process.env, ...env };
  for (const [key, val] of Object.entries(allVars)) {
    if (/^(TOKEN\d+|DISCORD_TOKEN_\d+)$/i.test(key)) {
      add(val);
    }
  }

  if (tokens.length === 0) {
    logger.error('Tidak ada Discord token valid di environment variables atau .env!');
    if (exitOnError) process.exit(1);
  } else {
    logger.info(`Ditemukan ${tokens.length} Discord token`);
  }

  return tokens;
}

// ─── Parse Telegram Bots ──────────────────────────────────────────────────────
function parseTelegramBots() {
  let count = 0;
  const env = envManager.readEnv();

  const addBot = (key, token) => {
    const cleaned = cleanToken(token);
    if (cleaned && !cleaned.includes('ISI_')) {
      tgManager.add(key, cleaned);
      count++;
    }
  };

  let i = 1;
  while (env[`TELEGRAM_BOT_${i}`] || process.env[`TELEGRAM_BOT_${i}`]) {
    addBot(i, env[`TELEGRAM_BOT_${i}`] || process.env[`TELEGRAM_BOT_${i}`]);
    i++;
  }

  const singleTg = env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
  if (singleTg) {
    addBot(1, singleTg);
  }

  const botToken = env.BOT_TOKEN || process.env.BOT_TOKEN;
  if (botToken) {
    addBot(1, botToken);
  }

  // Validasi jika belum ada token Telegram yang dikonfigurasi
  if (count === 0) {
    logger.error('❌ Tidak ada Telegram Bot token yang valid di environment variables atau .env!');
    logger.warn('Silakan atur TELEGRAM_BOT_TOKEN atau TELEGRAM_BOT_1 di file .env');
  }

  logger.info(`Ditemukan ${count} Telegram Bot`);
}

// ─── Build Channel Map via ChannelStore ──────────────────────────────────────
function buildChannelMap() {
  const channelMap = new Map();

  if (channelStore.size === 0) {
    const envMapping = process.env.CHANNEL_MAPPING || '';
    if (envMapping && !envMapping.includes('DISCORD_CHANNEL')) {
      channelStore.importFromEnv(envMapping);
    }
  }

  channelStore.attachMap(channelMap, tgManager);
  channelStore.startWatcher();

  if (channelMap.size === 0) {
    logger.error('Tidak ada mapping channel yang valid! Cek data/channels.json atau CHANNEL_MAPPING di .env');
    process.exit(1);
  }

  for (const [dcId, { tgChatId, botKey, tgThreadId, name }] of channelMap) {
    const threadLog = tgThreadId ? ` (Topic: ${tgThreadId})` : '';
    logger.info(`Mapping: [${name}] #${dcId} → TG ${tgChatId}${threadLog} (Bot #${botKey})`);
  }

  return channelMap;
}

// ─── Konfigurasi ──────────────────────────────────────────────────────────────
parseTelegramBots();

const config = {
  watermark:          process.env.WATERMARK || '🔄 Discord Mirror',
  forwardBotMessages: process.env.FORWARD_BOT_MESSAGES === 'true',
  forwardEdits:       process.env.FORWARD_EDITS !== 'false',
  showChannelName:    process.env.SHOW_CHANNEL_NAME !== 'false',
  showServerName:     process.env.SHOW_SERVER_NAME !== 'false',
  showAuthorName:     process.env.SHOW_AUTHOR_NAME !== 'false',
  maxMessageLength:   parseInt(process.env.MAX_MESSAGE_LENGTH || '4000'),
  blacklistWords:     (process.env.BLACKLIST_WORDS  || '').split(',').map(w => w.trim()).filter(Boolean),
  whitelistWords:     (process.env.WHITELIST_WORDS  || '').split(',').map(w => w.trim()).filter(Boolean),
};

// ─── Konfigurasi TG→DC ────────────────────────────────────────────────────────
const tg2dcConfig = {
  enabled:            process.env.TG_TO_DC_ENABLED !== 'false',
  forwardBotMessages: (process.env.FORWARD_BOT_MESSAGES !== 'false') || (process.env.TG_TO_DC_FORWARD_BOT_MESSAGES === 'true'),
  blacklistWords:     config.blacklistWords, // pakai filter yang sama
  whitelistWords:     config.whitelistWords,
};

(process.env.BLOCKED_USER_IDS || '').split(',').map(s => s.trim()).filter(Boolean)
  .forEach(id => blockedUsersStore.add(id));

logger.info('Konfigurasi dimuat', `watermark: "${config.watermark}"`);
logger.info(`BlockedUsers store: ${blockedUsersStore.size} user diblok`);
logger.info(`MessageStore: ${messageStore.size} entri tersimpan`);

// ─── Rate Limiter ──────────────────────────────────────────────────────────────
const rateLimiter = new RateLimiter(parseInt(process.env.RATE_LIMIT_DELAY || '500'));

// ─── Verifikasi Telegram Bots + Startup Alert ──────────────────────────────────
async function sendStartupAlert(channelMap) {
  const adminId     = process.env.ADMIN_TELEGRAM_ID;
  const adminBotKey = String(process.env.ADMIN_BOT_KEY || '1');
  if (!adminId) return;

  const tgBot = tgManager.get(adminBotKey);
  if (!tgBot) return;

  const now  = new Date().toLocaleString('id-ID', { hour12: false });
  const text = [
    `🚀 <b>Bot Mirror DC→TG Online! v3</b>`,
    ``,
    `⏰ <b>Waktu start:</b> ${now}`,
    `📡 <b>Channel aktif:</b> ${channelMap.size}`,
    `🤖 <b>Telegram Bots:</b> ${tgManager.size}`,
    `🔇 <b>Channel di-mute:</b> ${mutedChannels.size}`,
    `🚫 <b>User diblok:</b> ${blockedUsersStore.size}`,
    `💾 <b>Cache pesan:</b> ${messageStore.size} entri`,
    `🛡️ <b>Anti-gagal DLQ:</b> aktif`,
    ``,
    `ℹ️ Ketik /help untuk daftar command admin.`,
    `📋 Ketik /testmirror untuk tes semua channel.`,
  ].join('\n');

  try {
    await tgBot.sendMessage(adminId, text, { parse_mode: 'HTML' });
    logger.success('🔔 Startup alert dikirim ke admin Telegram');
  } catch (err) {
    logger.warn('Gagal kirim startup alert', err.message?.substring(0, 60));
  }
}

// ─── Setup DLQ Admin Alert ────────────────────────────────────────────────────
function setupDLQAdminAlert() {
  const adminId     = process.env.ADMIN_TELEGRAM_ID;
  const adminBotKey = String(process.env.ADMIN_BOT_KEY || '1');
  if (!adminId) return;

  forwardQueue.setAdminAlertFn(async (text) => {
    const tgBot = tgManager.get(adminBotKey);
    if (!tgBot) return;
    await tgBot.sendMessage(adminId, text, { parse_mode: 'HTML' });
  });

  logger.info('DLQ admin alert siap (kegagalan permanen akan dikirim ke admin TG)');
}

// ─── Parse channel mapping SETELAH telegram bots siap ────────────────────────
const channelMap = buildChannelMap();
logger.success(`${channelMap.size} pasangan channel aktif`);

// ─── Setup DLQ ───────────────────────────────────────────────────────────────
setupDLQAdminAlert();

// ─── Daftarkan Telegram Command Handler ──────────────────────────────────────
registerTelegramCommands(tgManager, channelMap, config, channelStore, tg2dcStore);

// ─── Health Check HTTP Server / Web Dashboard ────────────────────────────────
const ENABLE_WEB = process.env.ENABLE_WEB_SERVER !== 'false';
let HEALTH_PORT = parseInt(process.env.PORT || process.env.HEALTH_PORT || '7080');
const FORBIDDEN_PORTS = [5005, 3000, 5000, 3333, 5080, 8080];
if (FORBIDDEN_PORTS.includes(HEALTH_PORT)) {
  logger.warn(`⚠️ Port ${HEALTH_PORT} terdeteksi milik project lain! Mengalihkan ke port aman 7080.`);
  HEALTH_PORT = 7080;
  process.env.PORT = '7080';
  process.env.HEALTH_PORT = '7080';
}
let tunnelProc = null;
function stopTunnelProcess() {
  if (tunnelProc && !tunnelProc.killed) {
    try { tunnelProc.kill('SIGTERM'); } catch (_) {}
  }
}

if (ENABLE_WEB) {
  startWebServer(tgManager, channelMap, HEALTH_PORT, tg2dcStore);

  // Otomatis aktifkan Tunnel (Cloudflare / Ngrok sesuai konfigurasi)
  const isCloudEnv = Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RENDER || process.env.ENABLE_TUNNEL === 'false');

  if (isCloudEnv) {
    logger.info('☁️ Cloud Environment terdeteksi (Railway/Render) — Tunnel dinonaktifkan (gunakan domain Railway).');
  } else {
    try {
      const { fork } = require('child_process');
      const path = require('path');
      const tunnelScript = path.join(__dirname, 'tunnel.js');
      if (require('fs').existsSync(tunnelScript)) {
        logger.info('🚀 Memulai Tunnel Process...');
        tunnelProc = fork(tunnelScript, [], { stdio: 'inherit' });
        tunnelProc.on('error', (err) => {
          logger.warn('Tunnel process error:', err.message);
        });
      }
    } catch (err) {
      logger.warn('Gagal memulai tunnel process:', err.message);
    }
  }
} else {
  logger.info('🌐 Web Server / Dashboard dinonaktifkan via .env (ENABLE_WEB_SERVER=false)');
}

// ─── Verifikasi + Startup Alert ───────────────────────────────────────────────
tgManager.verifyAll().then(results => {
  const failed = results.filter(r => !r.ok);
  if (failed.length > 0) {
    logger.warn(`${failed.length} Telegram Bot gagal terhubung. Periksa token di .env`);
  }
  sendStartupAlert(channelMap);

  // TG->DC Handler initialization dipindah ke dalam client.once('ready')
  // agar mendapatkan instance Discord Client yang sudah siap (beserta cache guilds-nya).

});

// ─── Buat Discord Clients (Multi Token) ──────────────────────────────────────
const discordTokens = parseDiscordTokens();
let tg2dcInitialized = false;
let channelHealthCheckerStarted = false;

// Inisialisasi AutoLinkManager (Auto-sync listener channel baru)
autoLinkManager.init(discordRegistry);
// Inisialisasi PromoManager (Bot Promosi Multi-Token)
promoManager.init(discordRegistry, tgManager);

function startTg2DcOnce(discordClient = null) {
  if (tg2dcInitialized) return;
  tg2dcInitialized = true;

  const freshEnv = envManager.readEnv();
  const isEnabled = (freshEnv.TG_TO_DC_ENABLED ?? process.env.TG_TO_DC_ENABLED) !== 'false';
  const rawSessions = freshEnv.TG_USER_SESSIONS || freshEnv.TG_USER_SESSION || process.env.TG_USER_SESSIONS || process.env.TG_USER_SESSION || '';
  const hasSessions = !!rawSessions.trim();
  const hasApiCreds = !!((freshEnv.TG_API_ID || process.env.TG_API_ID) && (freshEnv.TG_API_HASH || process.env.TG_API_HASH));

  if (!isEnabled) {
    tgUserbotRegistry.setConfigState({ enabled: false, hasApiCreds });
    logger.info('TG→DC: Dinonaktifkan (TG_TO_DC_ENABLED=false di .env)');
    return;
  }

  tgUserbotRegistry.setConfigState({
    enabled: true,
    hasApiCreds,
    configError: (!hasSessions || !hasApiCreds)
      ? 'TG_API_ID, TG_API_HASH, atau TG_USER_SESSIONS belum diset'
      : null,
  });

  if (!hasSessions || !hasApiCreds) {
    logger.warn('TG→DC: Tidak aktif — TG_API_ID, TG_API_HASH, atau TG_USER_SESSIONS belum diset.');
    if (typeof pushEvent === 'function') {
      pushEvent('warning', 'TG→DC tidak aktif: TG_API_ID, TG_API_HASH, atau TG_USER_SESSIONS belum diset.');
    }
    return;
  }

  logger.info(`TG→DC: ${tg2dcStore.size} mapping ditemukan, memulai userbot...`);
  registerTgToDiscordHandlers(discordClient, tg2dcConfig).catch(err => {
    logger.error('TG→DC: Gagal inisialisasi userbot', err.message?.substring(0, 80));
  });
}

// Fallback mandiri: tetap jalankan TG→DC walaupun Discord token lambat/gagal login
if (discordTokens.length === 0) {
  startTg2DcOnce(null);
} else {
  const tgFallbackTimer = setTimeout(() => startTg2DcOnce(null), 8000);
  if (tgFallbackTimer.unref) tgFallbackTimer.unref();
}

loginGuard.prune(discordTokens);
logger.info(`🛡️ Login Guard aktif: maks ${loginGuard.limits.perHour} login/jam & ${loginGuard.limits.perDay} login/hari per akun (mencegah token di-reset Discord)`);

const activeAccounts = new Map(); // token -> { client, loginTimer }

function startDiscordAccount(token, idx, staggerIdx = idx) {
  const accountNum = idx + 1;
  if (activeAccounts.has(token)) return;

  // Token yang sudah tercatat mati (4004) tidak dicoba login lagi sampai diganti di .env
  if (loginGuard.isRevoked(token)) {
    logger.error(`Discord Akun #${accountNum} dilewati: token sudah di-revoke Discord sebelumnya. Ganti dengan token baru di DISCORD_TOKENS.`);
    discordRegistry.setStatus(token, 'error', null, 'Token mati (4004) — ganti token baru');
    return;
  }

  discordRegistry.setStatus(token, 'connecting');

  const client = new Client({ checkUpdate: false });
  discordRegistry.addClient(client);
  const entry = { client, loginTimer: null };
  activeAccounts.set(token, entry);

  client.once('ready', (c) => {
    logger.success(`Discord Akun #${accountNum} online: ${c.user.tag}`);
    discordRegistry.setStatus(token, 'online', c.user.tag);
    logger.info(`Akun #${accountNum} terdaftar di ${c.guilds.cache.size} server`);
    registerHandlers(client, tgManager, channelMap, config, rateLimiter);
    
    // ─── Pengecekan Keaktifan Channel 24 Jam Otomatis (Background) ───
    if (!channelHealthCheckerStarted) {
      channelHealthCheckerStarted = true;
      channelStore.start24hAutoHealthCheck(discordRegistry, 10 * 60 * 1000, pushEvent);
    }
    
    // Inisialisasi TG->DC menggunakan client pertama yang ready (atau lanjutkan jika belum berjalan)
    startTg2DcOnce(client);
  });

  // ─── Real-time Event Deteksi Channel Dihapus / Hilang Akses ───
  client.on('channelDelete', (ch) => {
    logger.warn(`⚠️ Channel Discord dihapus: ${ch.name || ch.id} (${ch.id})`);
    channelStore.updateHealthStatus(ch.id, 'not_found', 'Channel baru saja dihapus di Discord');
    if (typeof pushEvent === 'function') {
      pushEvent('warning', `⚠️ Channel <b>#${escapeHtmlMin(ch.name || ch.id)}</b> baru saja dihapus di Discord!`);
      pushEvent('channel_health_updated', { id: ch.id, status: 'not_found' });
    }
  });

  client.on('guildDelete', (guild) => {
    logger.warn(`⚠️ Bot dikeluarkan dari server Discord: ${guild.name} (${guild.id})`);
    channelStore.handleGuildDelete(guild.id);
    if (typeof pushEvent === 'function') {
      pushEvent('warning', `⚠️ Bot dikeluarkan dari server <b>${escapeHtmlMin(guild.name)}</b>!`);
      pushEvent('channel_health_updated', { guildId: guild.id });
    }
  });

  client.on('error', err => {
    logger.error(`Discord Akun #${accountNum} error`, err.message);
    discordRegistry.setStatus(token, 'error', null, err.message);
  });

  client.on('warn', warn => {
    logger.warn(`Discord Akun #${accountNum} warn`, warn);
  });

  // ─── Auto-Reconnect saat putus ────────────────────────────────────────────
  let reconnectTimer = null;

  client.on('shardDisconnect', (event, shardId) => {
    if (event.code === 4004) {
      logger.error(`Discord Akun #${accountNum} token di-revoke Discord (Code 4004: Authentication failed)! Menghentikan auto-reconnect agar akun tidak ter-flag.`);
      discordRegistry.setStatus(token, 'error', null, 'Session Expired (4004)');
      loginGuard.markRevoked(token, '4004');
      try { client.destroy(); } catch (_) {}
      return;
    }
    logger.warn(`Discord Akun #${accountNum} (Shard ${shardId}) terputus! Code: ${event.code}. Auto-reconnect berjalan...`);
    discordRegistry.setStatus(token, 'error', null, `Disconnected (${event.code})`);
  });

  client.on('shardReconnecting', (shardId) => {
    logger.info(`Discord Akun #${accountNum} (Shard ${shardId}) mencoba terhubung kembali...`);
    discordRegistry.setStatus(token, 'connecting');
  });

  client.on('shardResume', (shardId, replayedEvents) => {
    logger.success(`Discord Akun #${accountNum} (Shard ${shardId}) koneksi pulih (${replayedEvents} event di-replay)!`);
    discordRegistry.setStatus(token, 'online');
  });

  // Jeda bertahap antar akun + acak (pola login tidak serentak / tidak robotik)
  const staggerMs = staggerIdx * 8000 + Math.floor(Math.random() * 3000);
  const guardWaitMs = loginGuard.getWaitMs(token);
  const loginDelayMs = Math.max(staggerMs, guardWaitMs);
  if (guardWaitMs > staggerMs) {
    const mins = Math.ceil(guardWaitMs / 60000);
    logger.warn(`🛡️ Login Guard: Akun #${accountNum} terlalu sering login ulang (restart beruntun). Login ditunda ${mins} menit agar token tidak di-reset Discord.`);
    discordRegistry.setStatus(token, 'connecting', null, `Ditunda ${mins} menit (Login Guard)`);
  }
  entry.loginTimer = setTimeout(() => {
    logger.info(`Login Discord Akun #${accountNum}${loginDelayMs > 0 ? ` (jeda aman ${Math.round(loginDelayMs / 1000)}s)` : ''}...`);
    loginGuard.recordLogin(token);
    client.login(token).catch(err => {
      logger.error(`Akun #${accountNum} gagal login!`, err.message);
      logger.warn('Periksa token di DISCORD_TOKENS');
      discordRegistry.setStatus(token, 'error', null, err.message);
      if (/invalid token|TOKEN_INVALID|4004|authentication failed/i.test(err.message || '') || err.code === 'TOKEN_INVALID') {
        loginGuard.markRevoked(token, err.message);
      }
    });
  }, loginDelayMs);

}

discordTokens.forEach((token, idx) => startDiscordAccount(token, idx));

// ─── Hot-Sync Akun Discord (tanpa restart) ───────────────────────────────────
// Dipanggil setelah Save di dashboard. Akun BARU langsung login, akun yang DIHAPUS
// di-logout. Akun lama yang tidak berubah TIDAK login ulang → aman dari reset token.
function syncDiscordAccounts() {
  const latest = parseDiscordTokens(false);
  const latestSet = new Set(latest);
  let added = 0, removed = 0;

  for (const [token, entry] of activeAccounts) {
    if (!latestSet.has(token)) {
      try { clearTimeout(entry.loginTimer); } catch (_) {}
      try { entry.client.removeAllListeners(); entry.client.destroy(); } catch (_) {}
      discordRegistry.removeClient(entry.client, token);
      activeAccounts.delete(token);
      removed++;
    }
  }

  let staggerIdx = 0;
  latest.forEach((token, idx) => {
    if (!activeAccounts.has(token)) {
      startDiscordAccount(token, idx, staggerIdx++);
      if (activeAccounts.has(token)) added++;
    }
  });

  loginGuard.prune(latest);
  if (added || removed) {
    logger.success(`🔄 Hot-sync akun Discord: +${added} akun baru login, -${removed} akun dihapus (tanpa restart).`);
    pushEvent('success', `🔄 Akun Discord diperbarui tanpa restart: +${added} baru, -${removed} dihapus`);
  }
  return { added, removed, total: activeAccounts.size };
}
process.on('mirror_sync_discord_accounts', () => {
  try { syncDiscordAccounts(); } catch (err) { logger.error('Hot-sync akun Discord gagal', err.message); }
});

// ─── Statistik Periodik (tiap 30 menit) ──────────────────────────────────────
setInterval(() => {
  const s   = stats.getSummary();
  const dlq = forwardQueue.stats;
  const mem = memoryGuard.getStats();
  logger.bot(
    `📊 Statistik | Uptime: ${s.uptime} | RAM: ${mem.rssMB}/${mem.maxLimitMB}MB (Heap: ${mem.heapUsedMB}MB)`,
    `Forward: ${s.totalForwarded} | Edit: ${s.totalEdits} | Gagal: ${s.totalFailed} | Media: ${s.totalMedia} | DLQ: ${dlq.queued} (retry: ${dlq.retried} permanen: ${dlq.permanent})`
  );
}, 30 * 60 * 1000);


// ─── Auto Cleanup cache pesan (7 hari) ─────────────────────────────────────────
setInterval(() => {
  const cleaned = messageStore.cleanOldEntries(7 * 24 * 60 * 60 * 1000);
  if (cleaned) {
    logger.info('🧹 Auto-reset: Cache pesan DC→TG lama telah dibersihkan.');
  }
  // Bersihkan juga cache TG→DC
  tg2dcMsgStore.cleanOldEntries(7 * 24 * 60 * 60 * 1000);
}, 60 * 60 * 1000);

// ─── Graceful Shutdown ────────────────────────────────────────────────────────
function gracefulExit() {
  logger.warn('Menghentikan bot...');
  stopTunnelProcess();
  disconnectAllTg2Dc().catch(() => {});
  const s   = stats.getSummary();
  const dlq = forwardQueue.stats;
  logger.info(
    `📊 Statistik Akhir | Uptime: ${s.uptime}`,
    `Forward: ${s.totalForwarded} | Gagal: ${s.totalFailed} | DLQ: ${dlq.queued} queued, ${dlq.permanent} permanen`
  );
  process.exit(0);
}

process.on('SIGINT', gracefulExit);
process.on('SIGTERM', gracefulExit);
process.on('mirror_cleanup_tunnel', stopTunnelProcess);

process.on('unhandledRejection', err => {
  logger.error('Unhandled Rejection (Safe Guard)', err?.stack || err?.message || String(err));
});

process.on('uncaughtException', err => {
  logger.error('Uncaught Exception (Safe Guard)', err?.stack || err?.message || String(err));
  // Jangan langsung exit jika error bisa diabaikan, kecuali fatal memory error
  if (err?.message?.includes('JavaScript heap out of memory')) {
    logger.error('FATAL: Out of Memory! Restarting via PM2...');
    process.exit(1);
  }
});
