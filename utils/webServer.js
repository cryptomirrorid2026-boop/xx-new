// ============================================================
//   UTILS / WEBSERVER.JS  v5 — PowerBlur Edition
//   Express server: Dashboard UI, REST API, SSE Activity Log
// ============================================================
'use strict';
const fs = require('fs');

const express = require('express');
const cors    = require('cors');
const path    = require('path');
const os      = require('os');
const crypto  = require('crypto');
const multer  = require('multer');

const logger            = require('./logger');
const stats             = require('./stats');
const messageStore      = require('./messageStore');
const blockedUsersStore = require('./blockedUsersStore');
const mutedChannels     = require('./mutedChannels');
const channelStore      = require('./channelStore');
const discordRegistry   = require('./discordRegistry');
const envManager        = require('./envManager');
const watermarkManager  = require('./watermarkManager');
const cropManager       = require('./cropManager');
const blurManager       = require('./blurManager');
const wordFilterManager = require('./wordFilterManager');
const discordBotPool    = require('./discordBotPool');
const autoLinkManager   = require('./autoLinkManager');
const promoManager      = require('./promoManager');
const botBlasterManager = require('./botBlasterManager');
const historyForwardManager = require('./historyForwardManager');
const tgUserbotRegistry = require('./tgUserbotRegistry');
const tgToDiscordHandler = require('../handlers/tgToDiscordHandler');
const mappingBackupManager = require('./mappingBackupManager');
const instanceLock      = require('./instanceLock');
const { restartSelf }   = require('./selfRestart');
let activeServer = null;

// ─── Multer: Watermark upload ─────────────────────────────────
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, path.join(__dirname, '..', 'data')),
  filename:    (_, __, cb) => cb(null, 'watermark.png'),
});
const upload = multer({
  storage,
  fileFilter: (_, file, cb) => {
    if (['image/png','image/jpeg'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only PNG or JPG allowed'));
  },
});

// ─── Multer: Source template upload (for Template Matching) ───
const sourceTemplateStorage = multer.diskStorage({
  destination: (_, __, cb) => {
    const dir = path.join(__dirname, '..', 'data', 'source-templates');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_, file, cb) => {
    const ext  = path.extname(file.originalname) || '.png';
    const name = `tpl_${Date.now()}${ext}`;
    cb(null, name);
  },
});
const uploadTemplate = multer({
  storage: sourceTemplateStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (['image/png','image/jpeg','image/webp'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only PNG, JPG, or WEBP allowed'));
  },
});

// ─── Multer: Multi-Bot Blaster images upload ─────────────────
const blastImagesStorage = multer.diskStorage({
  destination: (_, __, cb) => {
    const dir = path.join(__dirname, '..', 'data', 'blast-images');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname) || '.png';
    const safeName = `blast_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${ext}`;
    cb(null, safeName);
  },
});
const uploadBlastImages = multer({
  storage: blastImagesStorage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    if (['image/png','image/jpeg','image/webp','image/gif'].includes(file.mimetype)) cb(null, true);
    else cb(new Error('Only PNG, JPG, WEBP, or GIF allowed'));
  },
});

// ─── SSE Clients ─────────────────────────────────────────────
const sseClients = new Set();
const eventBuffer = [];   // Rolling buffer (max 300) for polling fallback
const MAX_BUFFER  = 300;

/**
 * Push an activity event to all SSE clients + buffer.
 * type: 'success' | 'error' | 'media' | 'info' | 'warning'
 */
function pushEvent(type, message) {
  const evt = {
    type,
    message,
    time: new Date().toLocaleTimeString('id-ID', { hour12: false }),
    ts:   Date.now(),
  };
  eventBuffer.push(evt);
  if (eventBuffer.length > MAX_BUFFER) eventBuffer.shift();

  const data = `data: ${JSON.stringify(evt)}\n\n`;
  sseClients.forEach(res => {
    try { res.write(data); } catch { sseClients.delete(res); }
  });
}

// Hubungkan autoLinkManager ke SSE activity pusher
autoLinkManager.setPushEventFn(pushEvent);
promoManager.setPushEventFn(pushEvent);
botBlasterManager.setPushEventFn(pushEvent);
historyForwardManager.setPushEventFn(pushEvent);
tgToDiscordHandler.setPushEventFn(pushEvent);

// ─── Main ────────────────────────────────────────────────────
const FORBIDDEN_PORTS = [5005, 3000, 5000, 3333, 5080, 8080];
function startWebServer(tgManager, channelMap, port = 7080, tg2dcStore = null) {
  // Proteksi mutlak anti-bentrok: port 5005, 3000, 5000, 3333, 5080, 8080 dipakai oleh project lain (Store / ReviewLink / Jurnal)
  if (FORBIDDEN_PORTS.includes(Number(port))) {
    logger.warn(`⚠️ Port ${port} dialokasikan untuk project lain! Mengalihkan dashboard ke port aman 7080.`);
    port = 7080;
  }
  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  // Serve avatar profil Telegram yang di-download oleh TG→DC userbot
  const avatarDir = path.join(__dirname, '..', 'data', 'avatars');
  if (!require('fs').existsSync(avatarDir)) require('fs').mkdirSync(avatarDir, { recursive: true });
  app.use('/avatars', express.static(avatarDir));

  // Serve downloads
  const downloadsDir = path.join(__dirname, '..', 'public', 'downloads');
  if (!require('fs').existsSync(downloadsDir)) require('fs').mkdirSync(downloadsDir, { recursive: true });
  app.use('/downloads', express.static(downloadsDir));

  // Serve gambar template Multi-Bot Blaster
  const blastImagesDir = path.join(__dirname, '..', 'data', 'blast-images');
  if (!fs.existsSync(blastImagesDir)) fs.mkdirSync(blastImagesDir, { recursive: true });
  app.use('/blast-images', express.static(blastImagesDir));

  // Cleanup task for public/downloads files older than 24 hours
  setInterval(() => {
    if (fs.existsSync(downloadsDir)) {
      fs.readdir(downloadsDir, (err, files) => {
        if (err) return;
        const now = Date.now();
        const cutoff = 24 * 60 * 60 * 1000; // 24 hours
        for (const file of files) {
          const filePath = path.join(downloadsDir, file);
          fs.stat(filePath, (err, stats) => {
            if (err) return;
            if (now - stats.mtimeMs > cutoff) {
              fs.unlink(filePath, (err) => {
                if (err) logger.warn(`Gagal hapus file download expired: ${file}`, err.message);
              });
            }
          });
        }
      });
    }
  }, 60 * 60 * 1000); // Check every hour

  // ── Dashboard Authentication Middleware ────────────────────
  // KEAMANAN: Dashboard berisi token akun Discord/Telegram & diekspos ke internet via tunnel.
  // Dashboard TIDAK BOLEH berjalan tanpa password. Jika belum diset, password acak dibuat otomatis
  // dan disimpan ke .env (lihat log console saat start untuk melihatnya).
  let DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || process.env.ADMIN_PASSWORD || '';
  if (!DASHBOARD_PASSWORD) {
    DASHBOARD_PASSWORD = crypto.randomBytes(9).toString('base64url');
    try {
      envManager.updateEnv({ DASHBOARD_PASSWORD });
      process.env.DASHBOARD_PASSWORD = DASHBOARD_PASSWORD;
    } catch (e) {
      logger.warn('Gagal menyimpan DASHBOARD_PASSWORD ke .env:', e.message);
    }
    logger.warn('════════════════════════════════════════════════════════════');
    logger.warn('🔐 DASHBOARD_PASSWORD belum diset — password baru dibuat otomatis:');
    logger.warn(`🔐 ${DASHBOARD_PASSWORD}`);
    logger.warn('🔐 Tersimpan di .env (DASHBOARD_PASSWORD). Gunakan untuk login dashboard.');
    logger.warn('════════════════════════════════════════════════════════════');
  }

  // Token sesi = HMAC dari password (password asli tidak pernah dikirim balik ke browser)
  const SESSION_TOKEN = crypto.createHmac('sha256', DASHBOARD_PASSWORD).update('nexus-dashboard-session-v1').digest('hex');
  const safeEqual = (a, b) => {
    const ba = Buffer.from(String(a || ''));
    const bb = Buffer.from(String(b || ''));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  };
  const extractToken = (req) => (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '') ||
                                req.headers['x-dashboard-key'] ||
                                req.query.key || '';
  const isValidSession = (token) => safeEqual(token, SESSION_TOKEN) || safeEqual(token, DASHBOARD_PASSWORD);

  // Anti brute-force: maks 5 percobaan gagal per IP per 15 menit
  const loginFails = new Map();
  const clientIp = (req) => String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim();

  // Endpoint cek status auth
  app.get('/api/auth/status', (req, res) => {
    res.json({
      authRequired: true,
      authenticated: isValidSession(extractToken(req))
    });
  });

  // Endpoint login verifikasi password
  app.post('/api/auth/login', (req, res) => {
    const ip = clientIp(req);
    const now = Date.now();
    const rec = loginFails.get(ip);
    if (rec && rec.count >= 5 && now - rec.first < 15 * 60 * 1000) {
      return res.status(429).json({ success: false, error: 'Terlalu banyak percobaan login gagal. Coba lagi 15 menit lagi.' });
    }
    const { password } = req.body || {};
    if (safeEqual(password, DASHBOARD_PASSWORD)) {
      loginFails.delete(ip);
      return res.json({ success: true, token: SESSION_TOKEN });
    }
    if (!rec || now - rec.first >= 15 * 60 * 1000) loginFails.set(ip, { count: 1, first: now });
    else rec.count++;
    logger.warn(`🔐 Percobaan login dashboard GAGAL dari IP ${ip}`);
    return res.status(401).json({ success: false, error: 'Password dashboard salah!' });
  });

  // Middleware wajib login (selalu aktif)
  const requireAuth = (req, res, next) => {
    if (isValidSession(extractToken(req))) {
      return next();
    }

    return res.status(401).json({
      error: 'Unauthorized: Akses dashboard dilindungi password',
      authRequired: true
    });
  };

  // Lindungi semua rute /api kecuali endpoint auth
  app.use('/api', (req, res, next) => {
    if (req.path.startsWith('/auth/')) return next();
    return requireAuth(req, res, next);
  });

  // ── Status & Stats ──────────────────────────────────────────
  app.get('/api/status', (req, res) => {
    const s   = stats.getSummary();
    const mem = process.memoryUsage();
    const toMB = b => parseFloat((b / 1024 / 1024).toFixed(2));
    const env = envManager.readEnv();
    const rawTgSessions = env.TG_USER_SESSIONS || env.TG_USER_SESSION || '';
    tgUserbotRegistry.setConfigState({
      enabled: (env.TG_TO_DC_ENABLED ?? process.env.TG_TO_DC_ENABLED) !== 'false',
      hasApiCreds: Boolean((env.TG_API_ID || process.env.TG_API_ID) && (env.TG_API_HASH || process.env.TG_API_HASH)),
    });
    res.json({
      status: 'ok',
      uptime: s.uptime,
      stats: { forwarded: s.totalForwarded, edits: s.totalEdits, media: s.totalMedia, failed: s.totalFailed },
      system: { heapUsedMB: toMB(mem.heapUsed), freeRamMB: Math.round(os.freemem() / 1024 / 1024), cpuLoad1m: os.loadavg()[0].toFixed(2) },
      bot:    { telegramBots: tgManager.size, activeChannels: channelMap.size, mutedChannels: mutedChannels.size, blockedUsers: blockedUsersStore.size, storedMessages: messageStore.size, tgUserbot: tgUserbotRegistry.getSummary(rawTgSessions) },
    });
  });


  // ── Channels Health & Active Check ────────────────────────────
  app.post('/api/channels/check-health', async (_, res) => {
    try {
      pushEvent('info', '🔍 Sedang memeriksa status keaktifan seluruh channel Discord...');
      const checkResult = await channelStore.checkAllChannelsHealth(discordRegistry);
      const notFoundCount = Object.values(checkResult.results).filter(r => r.status === 'not_found' || r.status === 'inactive').length;
      if (notFoundCount > 0) {
        pushEvent('warning', `⚠️ Pemeriksaan selesai: <b>${notFoundCount} channel</b> terdeteksi tidak aktif / sudah dihapus!`);
      } else {
        pushEvent('success', '✅ Semua channel Discord terdeteksi aktif dan dapat diakses.');
      }
      res.json({ success: true, ...checkResult });
    } catch (err) {
      pushEvent('error', `Gagal memeriksa channel: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/channels/health-status', (_, res) => {
    const channels = channelStore.list();
    const statusMap = {};
    channels.forEach(c => {
      statusMap[c.discordId] = {
        status: c.lastCheckStatus || 'unknown',
        lastActiveAt: c.lastActiveAt || null,
        error: c.lastCheckError || null,
      };
    });
    res.json(statusMap);
  });

  // ── Channels CRUD ───────────────────────────────────────────
  app.get('/api/channels', (_, res) => res.json(channelStore.list()));

  // ── Unified Mapping Backup (Export / Import / Send to Telegram) ──
  app.get('/api/mappings/export', (_, res) => {
    try {
      const payload = mappingBackupManager.buildBackupPayload({ channelStore, tg2dcStore, autoLinkManager });
      const filename = mappingBackupManager.buildBackupFilename();
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.send(JSON.stringify(payload, null, 2));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/mappings/send-telegram', async (_, res) => {
    try {
      const result = await mappingBackupManager.sendBackupToTelegram({
        tgManager,
        channelStore,
        tg2dcStore,
        autoLinkManager,
      });
      pushEvent('success', `📦 File mapping <b>${result.filename}</b> (${result.counts.channels} DC + ${result.counts.tg2dc} TG→DC) dikirim ke Telegram Admin!`);
      res.json({ success: true, ...result });
    } catch (err) {
      pushEvent('error', `Gagal kirim file mapping ke Telegram: ${err.message}`);
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/mappings/import', (req, res) => {
    try {
      const mode = req.query.mode === 'replace' || req.body?.mode === 'replace' ? 'replace' : 'merge';
      const rawData = req.body && req.body.data !== undefined ? req.body.data : req.body;
      const summary = mappingBackupManager.importBackupData(rawData, {
        mode,
        channelStore,
        tg2dcStore,
        autoLinkManager,
      });
      const chCount = summary.channels ? `${summary.channels.added} baru/${summary.channels.updated} upd` : '0';
      const tgCount = summary.tg2dc ? `${summary.tg2dc.added} baru/${summary.tg2dc.updated} upd` : '0';
      pushEvent('success', `📥 Import mapping selesai (${mode}): DC=${chCount}, TG→DC=${tgCount}`);
      res.json({ success: true, summary });
    } catch (err) {
      pushEvent('error', `Import mapping gagal: ${err.message}`);
      res.status(400).json({ error: err.message });
    }
  });

  // ── TG→DC Channels CRUD ──────────────────────────────────────────────
  app.get('/api/tg2dc/status', (_, res) => {
    const env = envManager.readEnv();
    const rawSessions = env.TG_USER_SESSIONS || env.TG_USER_SESSION || '';
    tgUserbotRegistry.setConfigState({
      enabled: (env.TG_TO_DC_ENABLED ?? process.env.TG_TO_DC_ENABLED) !== 'false',
      hasApiCreds: Boolean((env.TG_API_ID || process.env.TG_API_ID) && (env.TG_API_HASH || process.env.TG_API_HASH)),
    });
    res.json(tgUserbotRegistry.getSummary(rawSessions));
  });

  app.get('/api/tg2dc', (_, res) => {
    if (!tg2dcStore) return res.json([]);
    res.json(tg2dcStore.list());
  });

  app.post('/api/tg2dc', (req, res) => {
    if (!tg2dcStore) return res.status(503).json({ error: 'TG→DC store tidak aktif' });
    const { name, tgChatId, tgThreadId, botKey, dcWebhookUrl, autoPingText, autoPingPosition, channelTag, ghostPing } = req.body;
    if (!tgChatId) return res.status(400).json({ error: 'tgChatId wajib diisi' });
    if (!dcWebhookUrl) return res.status(400).json({ error: 'dcWebhookUrl wajib diisi' });
    const ch = tg2dcStore.add({ name, tgChatId, tgThreadId, botKey, dcWebhookUrl, autoPingText, autoPingPosition, channelTag, ghostPing });
    if (!ch) return res.status(500).json({ error: 'Gagal menambah mapping' });
    pushEvent('info', `TG→DC mapping <b>${ch.name}</b> ditambahkan`);
    res.json({ success: true, channel: ch });
  });

  app.put('/api/tg2dc/:idx', (req, res) => {
    if (!tg2dcStore) return res.status(503).json({ error: 'TG→DC store tidak aktif' });
    const { name, tgChatId, tgThreadId, botKey, dcWebhookUrl, autoPingText, autoPingPosition, channelTag, ghostPing } = req.body;
    // Pertahankan field lanjutan dari mapping lama jika tidak dikirim oleh form edit
    const idx = parseInt(req.params.idx);
    const list = tg2dcStore.list();
    if (idx < 0 || idx >= list.length) return res.status(404).json({ error: 'Index tidak valid' });
    const prev = list[idx] || {};
    tg2dcStore.removeByIndex(idx);
    const ch = tg2dcStore.add({
      ...prev,
      name,
      tgChatId,
      tgThreadId,
      botKey: botKey !== undefined ? botKey : prev.botKey,
      dcWebhookUrl,
      ...(autoPingText !== undefined ? { autoPingText } : {}),
      ...(autoPingPosition !== undefined ? { autoPingPosition } : {}),
      ...(channelTag !== undefined ? { channelTag } : {}),
      ...(ghostPing !== undefined ? { ghostPing } : {}),
    });
    pushEvent('info', `TG→DC mapping <b>${ch?.name}</b> diperbarui`);
    res.json({ success: true, channel: ch });
  });

  app.delete('/api/tg2dc/:idx', (req, res) => {
    if (!tg2dcStore) return res.status(503).json({ error: 'TG→DC store tidak aktif' });
    const idx = parseInt(req.params.idx);
    const ok  = tg2dcStore.removeByIndex(idx);
    if (ok) { pushEvent('warning', `TG→DC mapping #${idx} dihapus`); res.json({ success: true }); }
    else res.status(404).json({ error: 'Index tidak valid' });
  });

  app.get('/api/tg2dc/diagnose', async (_, res) => {
    if (!tg2dcStore) return res.status(503).json({ error: 'TG→DC store tidak aktif' });
    try {
      const report = await tgToDiscordHandler.diagnoseMappings();
      res.json(report);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/tg2dc/:idx/test', async (req, res) => {
    if (!tg2dcStore) return res.status(503).json({ error: 'TG→DC store tidak aktif' });
    const idx = parseInt(req.params.idx);
    const list = tg2dcStore.list();
    if (idx < 0 || idx >= list.length) return res.status(404).json({ error: 'Index tidak valid' });
    const ch = list[idx];
    try {
      const info = await tgToDiscordHandler.testMappingConnection(ch);
      pushEvent('success', `TG→DC test end-to-end OK → <b>${ch.name}</b> (TG: ${info.chatTitle})`);
      res.json({
        success: true,
        ...info,
        message: `✅ Grup TG "${info.chatTitle}" terbaca & terkirim ke Discord!`,
      });
    } catch (err) {
      pushEvent('error', `TG→DC test gagal untuk <b>${ch.name}</b>: ${err.message?.substring(0, 120)}`);
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/channels', (req, res) => {
    const { name, discordId, tgChatId, botKey, threadId, dcWebhookUrl, dcThreadId, dcCustomUsername, dcCustomAvatarUrl, dcAutoPing, dcOnlyWithMedia, dcStripInvites, category } = req.body;
    if (!discordId)
      return res.status(400).json({ error: 'Discord ID is required' });
    if (!tgChatId && !dcWebhookUrl)
      return res.status(400).json({ error: 'Must provide either Telegram Chat ID or Discord Webhook URL' });
    
    if (channelStore.find(discordId))
      return res.status(400).json({ error: 'Discord ID is already mapped' });

    const ch = channelStore.add({ 
      category: category || 'General',
      name, discordId, tgChatId: tgChatId || '', botKey: botKey || '1', threadId, dcWebhookUrl,
      dcThreadId, dcCustomUsername, dcCustomAvatarUrl, dcAutoPing, dcOnlyWithMedia, dcStripInvites 
    });
    pushEvent('info', `Channel <b>${ch.name}</b> (${ch.category}) added via dashboard`);
    res.json({ success: true, channel: ch });
  });

  app.put('/api/channels/:id', (req, res) => {
    const oldId = req.params.id;
    const { name, discordId, tgChatId, botKey, threadId, dcWebhookUrl, dcThreadId, dcCustomUsername, dcCustomAvatarUrl, dcAutoPing, dcOnlyWithMedia, dcStripInvites, category } = req.body;
    
    if (!discordId)
      return res.status(400).json({ error: 'Discord ID is required' });
    if (!tgChatId && !dcWebhookUrl)
      return res.status(400).json({ error: 'Must provide either Telegram Chat ID or Discord Webhook URL' });
    
    if (oldId !== discordId && channelStore.find(discordId)) {
      return res.status(400).json({ error: 'New Discord ID is already mapped' });
    }

    if (oldId !== discordId) {
      channelStore.remove(oldId);
    }
    
    const ch = channelStore.add({ 
      category: category || 'General',
      name, discordId, tgChatId: tgChatId || '', botKey: botKey || '1', threadId, dcWebhookUrl,
      dcThreadId, dcCustomUsername, dcCustomAvatarUrl, dcAutoPing, dcOnlyWithMedia, dcStripInvites 
    });
    pushEvent('info', `Channel <b>${ch.name}</b> (${ch.category}) updated via dashboard`);
    res.json({ success: true, channel: ch });
  });

  // ── Channel Delay ─────────────────────────────────────────────────────────
  app.patch('/api/channels/:id/delay', (req, res) => {
    const discordId = req.params.id;
    // delayMs: angka ms, atau -1 untuk ikut kategori
    const delayMs = typeof req.body.delayMs === 'number' ? req.body.delayMs : Number(req.body.delayMs ?? -1);
    const ok = channelStore.setChannelDelay(discordId, delayMs);
    if (!ok) return res.status(404).json({ error: 'Channel tidak ditemukan' });
    const label = delayMs < 0 ? 'ikut kategori' : (delayMs === 0 ? 'tanpa delay' : `${delayMs}ms`);
    pushEvent('info', `⏳ Delay channel <b>${discordId}</b> diset: ${label}`);
    res.json({ success: true, discordId, delayMs });
  });

    app.delete('/api/channels/:id', (req, res) => {
    const ok = channelStore.remove(req.params.id);
    if (ok) { pushEvent('warning', `Channel mapping <b>${req.params.id}</b> deleted`); res.json({ success: true }); }
    else res.status(404).json({ error: 'Channel not found' });
  });

  // ── Categories Management ────────────────────────────────────
  app.get('/api/categories', (_, res) => {
    res.json(channelStore.listCategories());
  });

  app.post('/api/categories', (req, res) => {
    const { name, channelIds } = req.body;
    if (!name || !name.trim()) return res.status(400).json({ error: 'Nama kategori wajib diisi' });
    try {
      const catName = channelStore.createCategory(name.trim());
      let movedCount = 0;
      if (Array.isArray(channelIds) && channelIds.length > 0) {
        movedCount = channelStore.moveChannels(channelIds, catName);
      }
      pushEvent('success', `Kategori baru <b>${catName}</b> berhasil dibuat${movedCount > 0 ? ` (${movedCount} channel dipindahkan)` : ''}`);
      res.json({ success: true, name: catName, movedCount });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/categories/:name/move', (req, res) => {
    const { channelIds } = req.body;
    if (!Array.isArray(channelIds) || channelIds.length === 0) {
      return res.status(400).json({ error: 'channelIds wajib berupa array ID channel' });
    }
    const moved = channelStore.moveChannels(channelIds, req.params.name);
    pushEvent('info', `<b>${moved} channel</b> dipindahkan ke kategori <b>${req.params.name}</b>`);
    res.json({ success: true, moved });
  });

  app.delete('/api/categories/:name', (req, res) => {
    const catName = req.params.name;
    const count = channelStore.deleteCategory(catName);
    pushEvent('warning', `Kategori <b>${catName}</b> beserta <b>${count} channel</b> berhasil dihapus`);
    res.json({ success: true, count });
  });

  app.post('/api/categories/:name/mute', (req, res) => {
    const catName = req.params.name;
    const shouldMute = req.body.mute !== false;
    const affected = channelStore.muteCategory(catName, shouldMute);
    pushEvent('info', `Kategori <b>${catName}</b> (${affected.length} channel) ${shouldMute ? '🔇 di-mute' : '🔊 di-unmute'}`);
    res.json({ success: true, affected });
  });

  app.put('/api/categories/:name/rename', (req, res) => {
    const oldName = req.params.name;
    const { newName } = req.body;
    if (!newName || !newName.trim()) return res.status(400).json({ error: 'Nama baru kategori wajib diisi' });
    const count = channelStore.renameCategory(oldName, newName.trim());
    pushEvent('info', `Kategori <b>${oldName}</b> diubah namanya menjadi <b>${newName.trim()}</b> (${count} channel)`);
    res.json({ success: true, count });
  });

  // ── Category Delay ─────────────────────────────────────────────────────────
  app.patch('/api/categories/:name/delay', (req, res) => {
    const catName = req.params.name;
    const delayMs = typeof req.body.delayMs === 'number' ? req.body.delayMs : Number(req.body.delayMs ?? 0);
    const ok = channelStore.setCategoryDelay(catName, delayMs);
    if (!ok) return res.status(400).json({ error: 'Nama kategori tidak valid' });
    const label = delayMs === 0 ? 'tanpa delay' : `${delayMs}ms`;
    pushEvent('info', `⏳ Delay kategori <b>${catName}</b> diset: ${label}`);
    res.json({ success: true, catName, delayMs });
  });

  app.get('/api/categories/delays', (_, res) => {
    res.json(channelStore.getCategoryDelays());
  });

    // ── Auto-Link & Bot Pool Endpoints ────────────────────────────
  app.get('/api/autolink/bots', async (_, res) => {
    try {
      const bots = await discordBotPool.listBots();
      // Jangan pernah ekspos raw token ke browser
      res.json(bots.map(({ token, ...safe }) => safe));
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/autolink/bots', async (req, res) => {
    const { token } = req.body;
    if (!token) return res.status(400).json({ error: 'Token Discord Bot wajib diisi' });
    try {
      const bot = await discordBotPool.addBot(token);
      pushEvent('success', `Bot Discord <b>${bot.username}</b> berhasil ditambahkan ke Bot Pool!`);
      res.json({ success: true, bot });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/autolink/bots/:id', (req, res) => {
    const ok = discordBotPool.removeBot(req.params.id);
    if (ok) {
      pushEvent('warning', `Bot Discord dihapus dari Bot Pool`);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: 'Bot tidak ditemukan' });
    }
  });

  app.post('/api/autolink/preview', async (req, res) => {
    const { sourceGuildId, sourceCategoryId } = req.body;
    if (!sourceGuildId || !sourceCategoryId) {
      return res.status(400).json({ error: 'sourceGuildId dan sourceCategoryId wajib diisi' });
    }
    try {
      const preview = await autoLinkManager.previewSourceCategory(sourceGuildId, sourceCategoryId);
      res.json({ success: true, preview });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/autolink/execute', async (req, res) => {
    const { sourceGuildId, sourceCategoryId, targetGuildId, targetCategoryId, categoryName, autoSync } = req.body;
    if (!sourceGuildId || !sourceCategoryId || !targetGuildId) {
      return res.status(400).json({ error: 'sourceGuildId, sourceCategoryId, dan targetGuildId wajib diisi' });
    }
    try {
      const result = await autoLinkManager.executeAutoLink({
        sourceGuildId,
        sourceCategoryId,
        targetGuildId,
        targetCategoryId,
        categoryName,
        autoSync: autoSync !== false,
      });
      res.json({ success: true, result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/autolink/compare', async (req, res) => {
    const { sourceGuildId, sourceCategoryId, targetGuildId, targetCategoryId, categoryName } = req.body;
    if (!sourceGuildId || !sourceCategoryId || !targetGuildId) {
      return res.status(400).json({ error: 'sourceGuildId, sourceCategoryId, dan targetGuildId wajib diisi' });
    }
    try {
      const diff = await autoLinkManager.compareCategory({
        sourceGuildId,
        sourceCategoryId,
        targetGuildId,
        targetCategoryId: targetCategoryId || null,
        categoryName: categoryName || '',
      });
      res.json({ success: true, diff });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/autolink/reconcile', async (req, res) => {
    const { sourceGuildId, sourceCategoryId, targetGuildId, targetCategoryId, categoryName, options, autoSync } = req.body;
    if (!sourceGuildId || !sourceCategoryId || !targetGuildId) {
      return res.status(400).json({ error: 'sourceGuildId, sourceCategoryId, dan targetGuildId wajib diisi' });
    }
    try {
      const report = await autoLinkManager.executeReconcile({
        sourceGuildId,
        sourceCategoryId,
        targetGuildId,
        targetCategoryId: targetCategoryId || null,
        categoryName: categoryName || '',
        options: options || { rename: true, add: true, remove: true, repairWebhook: true },
        autoSync: autoSync !== false,
      });
      res.json({ success: true, report });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/autolink/repair-webhooks', async (req, res) => {
    const { targetGuildId, categoryName } = req.body;
    if (!targetGuildId) {
      return res.status(400).json({ error: 'targetGuildId wajib diisi' });
    }
    try {
      const report = await autoLinkManager.repairMissingWebhooks({
        targetGuildId,
        categoryName: categoryName || null,
      });
      res.json({ success: true, report });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/autolink/rules', (_, res) => {
    res.json(autoLinkManager.listRules());
  });

  app.delete('/api/autolink/rules/:id', (req, res) => {
    const ok = autoLinkManager.deleteRule(req.params.id);
    if (ok) {
      pushEvent('warning', `Aturan auto-sync kategori dihapus`);
      res.json({ success: true });
    } else {
      res.status(404).json({ error: 'Aturan tidak ditemukan' });
    }
  });

  app.post('/api/autolink/rules/:id/toggle', (req, res) => {
    const { enabled } = req.body;
    const ok = autoLinkManager.toggleSync(req.params.id, enabled);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Aturan tidak ditemukan' });
  });

  // ── Test Message (Mendukung DC→TG maupun DC→DC Webhook) ─────
  app.post('/api/channels/:id/test', async (req, res) => {
    const ch = channelStore.find(req.params.id);
    if (!ch) return res.status(404).json({ error: 'Channel not found' });

    const hasTg = Boolean(ch.tgChatId && String(ch.tgChatId).trim());
    const hasDc = Boolean(ch.dcWebhookUrl && String(ch.dcWebhookUrl).trim());
    if (!hasTg && !hasDc) {
      return res.status(400).json({ error: 'Channel belum memiliki Telegram Chat ID maupun Discord Webhook URL' });
    }

    const errors = [];
    const sentTargets = [];

    if (hasTg) {
      const bot = tgManager.get(String(ch.botKey));
      if (!bot) {
        errors.push(`Bot TG #${ch.botKey} not loaded`);
      } else {
        const text = req.body?.message?.trim() || '🧪 <b>Test dari Nexus Mirror Bot!</b>\nKoneksi berhasil ✅';
        const opts = { parse_mode: 'HTML' };
        if (ch.threadId) opts.message_thread_id = parseInt(ch.threadId);
        try {
          await bot.sendMessage(ch.tgChatId, text, opts);
          sentTargets.push(`TG:${ch.tgChatId}`);
        } catch (err) {
          errors.push(`TG: ${err.message}`);
        }
      }
    }

    if (hasDc) {
      try {
        const axios = require('axios');
        const cleanWh = String(ch.dcWebhookUrl).trim();
        const testUrl = ch.dcThreadId
          ? `${cleanWh}${cleanWh.includes('?') ? '&' : '?'}thread_id=${encodeURIComponent(ch.dcThreadId)}`
          : cleanWh;
        await axios.post(testUrl, {
          username: 'Test DC→DC Mirror',
          content: req.body?.message?.trim() || `🧪 **TEST MIRROR DC→DC**\n📌 Channel: **#${ch.name}**\n✅ Webhook terhubung dengan baik!`,
        }, { timeout: 15000 });
        sentTargets.push('DC Webhook');
      } catch (err) {
        errors.push(`DC Webhook: ${err.response?.data ? JSON.stringify(err.response.data) : err.message}`);
      }
    }

    if (sentTargets.length > 0 && errors.length === 0) {
      pushEvent('success', `Test message sent → <b>${ch.name}</b> (${sentTargets.join(' + ')})`);
      return res.json({ success: true, targets: sentTargets });
    }
    if (sentTargets.length > 0) {
      pushEvent('warning', `Test partial → <b>${ch.name}</b> (${sentTargets.join(', ')} OK; Gagal: ${errors.join('; ')})`);
      return res.json({ success: true, targets: sentTargets, warnings: errors });
    }
    pushEvent('error', `Test failed for <b>${ch.name}</b>: ${errors.join('; ').substring(0, 100)}`);
    return res.status(500).json({ error: errors.join('; ') });
  });

  // ── Mute / Unmute ────────────────────────────────────────────
  app.get('/api/mute', (_, res) => res.json(mutedChannels.list()));

  app.post('/api/mute/:id/mute', (req, res) => {
    mutedChannels.mute(req.params.id);
    const ch = channelStore.find(req.params.id);
    pushEvent('warning', `Channel <b>${ch?.name || req.params.id}</b> muted via dashboard`);
    res.json({ success: true });
  });

  app.post('/api/mute/:id/unmute', (req, res) => {
    mutedChannels.unmute(req.params.id);
    const ch = channelStore.find(req.params.id);
    pushEvent('success', `Channel <b>${ch?.name || req.params.id}</b> unmuted via dashboard`);
    res.json({ success: true });
  });

  // ── Config / Env ────────────────────────────────────────────
  app.get('/api/config', (_, res) => res.json(envManager.getConfig()));

  app.post('/api/config', (req, res) => {
    const { 
      discordTokens, telegramBots, watermark, adminId, adminBotKey,
      blockedUserIds, forwardBotMessages, forwardEdits,
      showChannelName, showServerName, showAuthorName,
      blacklistWords, whitelistWords, maxMessageLength,
      rateLimitDelay, healthPort, forwardReactions,
      tgApiId, tgApiHash, tgUserSession,
      dcReplyQuote, dcStripInvites, dcOnlyWithMedia,
      dcCustomName, dcCustomAvatar, dcAutoPing
    } = req.body;

    // Browser hanya memegang placeholder "__KEEP__:<hash>" untuk rahasia yang sudah ada.
    // Resolve kembali ke nilai asli dari .env; placeholder yang tidak dikenali dibuang.
    const curEnv = envManager.readEnv();
    const curDcTokens = String(curEnv.DISCORD_TOKENS || '').split(/[\r\n,]+/).map(t => t.trim()).filter(Boolean);
    const curTgBots = Object.keys(curEnv).filter(k => /^TELEGRAM_BOT_\d+$/.test(k)).map(k => curEnv[k]);

    const updates = {};
    if (discordTokens !== undefined) {
      const list = (Array.isArray(discordTokens) ? discordTokens : String(discordTokens).split(','))
        .map(t => envManager.resolveSecret(String(t || '').trim(), curDcTokens))
        .filter(Boolean);
      updates['DISCORD_TOKENS'] = [...new Set(list)].join(',');
    }
    let telegramBotsResolved = false;
    if (Array.isArray(telegramBots)) {
      telegramBotsResolved = true;
      telegramBots.forEach(b => {
        const tok = envManager.resolveSecret(String(b.token || '').trim(), curTgBots);
        if (tok) updates[`TELEGRAM_BOT_${b.id}`] = tok;
      });
    }

    if (tgApiId !== undefined) updates['TG_API_ID'] = tgApiId;
    if (tgApiHash !== undefined && !envManager.isSecretRef(tgApiHash)) updates['TG_API_HASH'] = tgApiHash;
    if (tgUserSession !== undefined && !envManager.isSecretRef(tgUserSession)) updates['TG_USER_SESSIONS'] = tgUserSession;

    if (dcReplyQuote !== undefined) updates['DC_TO_DC_REPLY_QUOTE'] = dcReplyQuote ? 'true' : 'false';
    if (dcStripInvites !== undefined) updates['DC_TO_DC_STRIP_INVITES'] = dcStripInvites ? 'true' : 'false';
    if (dcOnlyWithMedia !== undefined) updates['DC_TO_DC_ONLY_WITH_MEDIA'] = dcOnlyWithMedia ? 'true' : 'false';
    if (dcCustomName !== undefined) updates['DC_TO_DC_CUSTOM_NAME'] = dcCustomName;
    if (dcCustomAvatar !== undefined) updates['DC_TO_DC_CUSTOM_AVATAR'] = dcCustomAvatar;
    if (dcAutoPing !== undefined) updates['DC_TO_DC_AUTO_PING'] = dcAutoPing;

    if (watermark !== undefined) updates['WATERMARK'] = watermark;
    if (adminId !== undefined) updates['ADMIN_TELEGRAM_ID'] = adminId;
    if (adminBotKey !== undefined) updates['ADMIN_BOT_KEY'] = adminBotKey;
    if (blockedUserIds !== undefined) updates['BLOCKED_USER_IDS'] = blockedUserIds;
    
    if (forwardBotMessages !== undefined) {
      const val = forwardBotMessages ? 'true' : 'false';
      updates['FORWARD_BOT_MESSAGES'] = val;
      updates['TG_TO_DC_FORWARD_BOT_MESSAGES'] = val;
    }
    if (forwardEdits !== undefined) updates['FORWARD_EDITS'] = forwardEdits ? 'true' : 'false';
    if (showChannelName !== undefined) updates['SHOW_CHANNEL_NAME'] = showChannelName ? 'true' : 'false';
    if (showServerName !== undefined) updates['SHOW_SERVER_NAME'] = showServerName ? 'true' : 'false';
    if (showAuthorName !== undefined) updates['SHOW_AUTHOR_NAME'] = showAuthorName ? 'true' : 'false';
    if (forwardReactions !== undefined) updates['FORWARD_REACTIONS'] = forwardReactions ? 'true' : 'false';
    
    if (blacklistWords !== undefined) updates['BLACKLIST_WORDS'] = blacklistWords;
    if (whitelistWords !== undefined) updates['WHITELIST_WORDS'] = whitelistWords;
    
    if (maxMessageLength !== undefined) updates['MAX_MESSAGE_LENGTH'] = maxMessageLength;
    if (rateLimitDelay !== undefined) updates['RATE_LIMIT_DELAY'] = rateLimitDelay;
    if (healthPort !== undefined) updates['HEALTH_PORT'] = healthPort;

    const prevSession = (curEnv.TG_USER_SESSIONS || process.env.TG_USER_SESSIONS || '').trim();
    if (telegramBotsResolved) updates._deleteMissingTelegramBots = true;
    envManager.updateEnv(updates);

    // Sinkronkan juga ke process.env agar perubahan kredensial/flag TG→DC langsung terbaca di memori
    if (tgApiId !== undefined) process.env.TG_API_ID = String(tgApiId);
    if (updates.TG_API_HASH !== undefined) process.env.TG_API_HASH = String(updates.TG_API_HASH);
    if (updates.TG_USER_SESSIONS !== undefined) process.env.TG_USER_SESSIONS = String(updates.TG_USER_SESSIONS);
    if (forwardBotMessages !== undefined) {
      process.env.FORWARD_BOT_MESSAGES = forwardBotMessages ? 'true' : 'false';
      process.env.TG_TO_DC_FORWARD_BOT_MESSAGES = forwardBotMessages ? 'true' : 'false';
    }

    // Jika TG_USER_SESSIONS berubah ke session baru, hot-reload userbot otomatis tanpa harus tunggu restart manual
    if (updates.TG_USER_SESSIONS !== undefined && String(updates.TG_USER_SESSIONS).trim() && String(updates.TG_USER_SESSIONS).trim() !== prevSession) {
      tgToDiscordHandler.registerTgToDiscordHandlers(null, {
        enabled: process.env.TG_TO_DC_ENABLED !== 'false',
        forwardBotMessages: process.env.TG_TO_DC_FORWARD_BOT_MESSAGES !== 'false',
      }).catch(err => {
        logger.error('TG→DC hot-reload gagal', err.message?.substring(0, 80));
      });
    }

    // Akun Discord baru/dihapus langsung diterapkan tanpa restart (akun lama tidak login ulang)
    let dcSync = false;
    if (updates.DISCORD_TOKENS !== undefined && updates.DISCORD_TOKENS !== (curEnv.DISCORD_TOKENS || '')) {
      process.env.DISCORD_TOKENS = updates.DISCORD_TOKENS;
      try { process.emit('mirror_sync_discord_accounts'); dcSync = true; } catch (_) {}
    }

    pushEvent('info', dcSync
      ? 'Config tersimpan — akun Discord langsung diperbarui tanpa restart'
      : 'Configuration updated via dashboard — restart required');
    res.json({ success: true, discordHotSynced: dcSync, message: dcSync
      ? 'Config tersimpan. Akun Discord baru langsung login tanpa restart.'
      : 'Config updated. Please restart the bot.' });
  });

  // ── Watermark ────────────────────────────────────────────────
  app.get('/api/watermark', (_, res) => res.json(watermarkManager.getSettings()));

  app.get('/api/watermark/image', (_, res) => {
    const wmPath = path.join(__dirname, '..', 'data', 'watermark.png');
    res.sendFile(wmPath);
  });

  app.post('/api/watermark', upload.single('watermarkImage'), (req, res) => {
    try {
      const { enabled, position, sizePercent, opacity, customPosition, blurBoxes } = req.body;
      const upd = {};
      if (enabled    !== undefined) upd.enabled    = enabled === 'true' || enabled === true;
      if (position   !== undefined) upd.position   = position;
      if (sizePercent!== undefined) upd.sizePercent= parseInt(sizePercent);
      if (opacity    !== undefined) upd.opacity    = parseFloat(opacity);
      if (customPosition !== undefined) upd.customPosition = typeof customPosition === 'string' ? JSON.parse(customPosition) : customPosition;
      if (blurBoxes !== undefined) upd.blurBoxes = typeof blurBoxes === 'string' ? JSON.parse(blurBoxes) : blurBoxes;
      
      watermarkManager.saveSettings(upd);
      res.json({ success: true, settings: watermarkManager.getSettings() });
    } catch (err) { res.status(500).json({ error: err.message }); }
  });

  // ── Crop Settings per Discord Channel ─────────────────────────────

  // GET semua crop config
  app.get('/api/crop', (_, res) => res.json(cropManager.getAll()));

  // GET crop config untuk satu channel
  app.get('/api/crop/:channelId', (req, res) => {
    const cfg = cropManager.getChannel(req.params.channelId);
    if (!cfg) return res.status(404).json({ error: 'No crop config for this channel' });
    res.json(cfg);
  });

  // POST / PUT - Simpan atau update crop config untuk satu channel
  app.post('/api/crop/:channelId', (req, res) => {
    const { enabled, x, y, w, h } = req.body;
    if (w === undefined || h === undefined)
      return res.status(400).json({ error: 'w (width%) and h (height%) are required' });
    const ok = cropManager.setChannel(req.params.channelId, { enabled, x, y, w, h });
    if (ok) {
      const ch = channelStore.find(req.params.channelId);
      pushEvent('info', `Crop config saved for channel <b>${ch?.name || req.params.channelId}</b>`);
      res.json({ success: true, config: cropManager.getChannel(req.params.channelId) });
    } else res.status(500).json({ error: 'Failed to save crop config' });
  });

  // PATCH - Toggle enabled saja
  app.patch('/api/crop/:channelId/toggle', (req, res) => {
    const { enabled } = req.body;
    const ok = cropManager.toggleChannel(req.params.channelId, enabled);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'No crop config for this channel' });
  });

  // DELETE - Hapus crop config channel
  app.delete('/api/crop/:channelId', (req, res) => {
    const ok = cropManager.removeChannel(req.params.channelId);
    if (ok) {
      pushEvent('warning', `Crop config deleted for channel <b>${req.params.channelId}</b>`);
      res.json({ success: true });
    } else res.status(404).json({ error: 'Channel crop config not found' });
  });

  // ── Blur Settings per Discord Channel ─────────────────────────────

  // GET semua blur config
  app.get('/api/blur', (_, res) => res.json(blurManager.getAll()));

  // GET blur config untuk satu channel
  app.get('/api/blur/:channelId', (req, res) => {
    const cfg = blurManager.getChannel(req.params.channelId);
    if (!cfg) return res.status(404).json({ error: 'No blur config for this channel' });
    res.json(cfg);
  });

  // POST / PUT - Simpan atau update blur config untuk satu channel
  app.post('/api/blur/:channelId', (req, res) => {
    const { enabled, templates } = req.body;
    const ok = blurManager.setChannel(req.params.channelId, { enabled, templates });
    if (ok) {
      const ch = channelStore.find(req.params.channelId);
      pushEvent('info', `Blur config saved for channel <b>${ch?.name || req.params.channelId}</b>`);
      res.json({ success: true, config: blurManager.getChannel(req.params.channelId) });
    } else res.status(500).json({ error: 'Failed to save blur config' });
  });

  // DELETE - Hapus blur config channel
  app.delete('/api/blur/:channelId', (req, res) => {
    const ok = blurManager.removeChannel(req.params.channelId);
    if (ok) {
      pushEvent('warning', `Blur config deleted for channel <b>${req.params.channelId}</b>`);
      res.json({ success: true });
    } else res.status(404).json({ error: 'Channel blur config not found' });
  });

  // ── OCR Settings ────────────────────────────────────────────
  app.get('/api/blur/settings/ocr', (_, res) => {
    res.json(blurManager.getOcrSettings());
  });

  app.post('/api/blur/settings/ocr', (req, res) => {
    const { enabled, keywords, blurPadding, action } = req.body;
    const update = {};
    if (enabled      !== undefined) update.enabled      = !!enabled;
    if (keywords     !== undefined) update.keywords      = Array.isArray(keywords) ? keywords : String(keywords).split('\n').map(s=>s.trim()).filter(Boolean);
    if (blurPadding  !== undefined) update.blurPadding   = parseInt(blurPadding) || 20;
    if (action       !== undefined) update.action        = action;
    if (update.enabled !== undefined) {
      process.env.ENABLE_AI_WATERMARK = update.enabled ? 'true' : 'false';
    }
    const ok = blurManager.setOcrSettings(update);
    if (ok) {
      pushEvent('info', `AI OCR settings updated (enabled: ${update.enabled !== undefined ? update.enabled : blurManager.getOcrSettings().enabled})`);
      res.json({ success: true, settings: blurManager.getOcrSettings() });
    } else res.status(500).json({ error: 'Failed to save OCR settings' });
  });

  // ── Template Matching Settings ───────────────────────────────
  app.get('/api/blur/settings/match', (_, res) => {
    res.json(blurManager.getMatchSettings());
  });

  app.post('/api/blur/settings/match', (req, res) => {
    const { enabled, threshold, blurStrength, action } = req.body;
    const update = {};
    if (enabled      !== undefined) update.enabled      = !!enabled;
    if (threshold    !== undefined) update.threshold    = parseFloat(threshold);
    if (blurStrength !== undefined) update.blurStrength = parseInt(blurStrength) || 50;
    if (action       !== undefined) update.action       = action;
    const ok = blurManager.setMatchSettings(update);
    if (ok) {
      pushEvent('info', `Template Matching settings updated`);
      res.json({ success: true, settings: blurManager.getMatchSettings() });
    } else res.status(500).json({ error: 'Failed to save template matching settings' });
  });

  // ── Source Template Files (for Template Matching) ────────────
  app.get('/api/blur/templates/source', (_, res) => {
    res.json(blurManager.listSourceTemplates().map(t => t.name));
  });

  app.get('/api/blur/templates/source/:filename', (req, res) => {
    const filePath = path.join(__dirname, '..', 'data', 'source-templates', req.params.filename);
    if (fs.existsSync(filePath)) res.sendFile(filePath);
    else res.status(404).json({ error: 'File not found' });
  });

  app.post('/api/blur/templates/source', uploadTemplate.single('templateImage'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    pushEvent('info', `Source template uploaded: <b>${req.file.filename}</b>`);
    res.json({ success: true, filename: req.file.filename });
  });

  app.delete('/api/blur/templates/source/:filename', (req, res) => {
    const ok = blurManager.deleteSourceTemplate(req.params.filename);
    if (ok) {
      pushEvent('warning', `Source template deleted: <b>${req.params.filename}</b>`);
      res.json({ success: true });
    } else res.status(404).json({ error: 'File not found' });
  });

  // ── SSE — Live Activity Stream ────────────────────────────────
  app.get('/api/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write(': connected\n\n');

    // Send last 50 buffered events on connect
    const recent = eventBuffer.slice(-50);
    recent.forEach(evt => res.write(`data: ${JSON.stringify(evt)}\n\n`));

    sseClients.add(res);
    const keepalive = setInterval(() => { try { res.write(': ping\n\n'); } catch { clearInterval(keepalive); } }, 25000);
    req.on('close', () => { clearInterval(keepalive); sseClients.delete(res); });
  });

  // ── SSE Polling Fallback ──────────────────────────────────────
  app.get('/api/events/poll', (req, res) => {
    const since = parseInt(req.query.since) || 0;
    const events = eventBuffer.filter(e => e.ts > since);
    res.json({ events });
  });

  // ── Word Filter ─────────────────────────────────────────────

  // GET settings & kata terlarang
  app.get('/api/wordfilter', (_, res) => res.json(wordFilterManager.getSettings()));

  // POST update settings (enabled, logFiltered)
  app.post('/api/wordfilter/settings', (req, res) => {
    const ok = wordFilterManager.updateSettings(req.body);
    if (ok) {
      pushEvent('info', `Word filter ${req.body.enabled ? 'diaktifkan' : 'dinonaktifkan'} via dashboard`);
      res.json({ success: true, settings: wordFilterManager.getSettings() });
    } else res.status(500).json({ error: 'Gagal simpan settings' });
  });

  // POST tambah satu kata
  app.post('/api/wordfilter/words', (req, res) => {
    const { word } = req.body;
    if (!word || !word.trim()) return res.status(400).json({ error: 'Kata tidak boleh kosong' });
    const ok = wordFilterManager.addWord(word);
    if (ok) {
      pushEvent('info', `Kata terlarang ditambah: <b>${word.trim()}</b>`);
      res.json({ success: true, settings: wordFilterManager.getSettings() });
    } else res.status(409).json({ error: 'Kata sudah ada atau tidak valid' });
  });

  // DELETE hapus satu kata berdasarkan index
  app.delete('/api/wordfilter/words/:index', (req, res) => {
    const settings = wordFilterManager.getSettings();
    const word = settings.words[parseInt(req.params.index)];
    const ok = wordFilterManager.removeWord(req.params.index);
    if (ok) {
      pushEvent('warning', `Kata terlarang dihapus: <b>${word}</b>`);
      res.json({ success: true, settings: wordFilterManager.getSettings() });
    } else res.status(404).json({ error: 'Index tidak valid' });
  });

  // PUT ganti seluruh daftar kata
  app.put('/api/wordfilter/words', (req, res) => {
    const { words } = req.body;
    if (!Array.isArray(words)) return res.status(400).json({ error: 'words harus array' });
    const ok = wordFilterManager.setWords(words);
    if (ok) {
      pushEvent('info', `Daftar kata terlarang diperbarui: ${words.length} kata`);
      res.json({ success: true, settings: wordFilterManager.getSettings() });
    } else res.status(500).json({ error: 'Gagal simpan' });
  });

  // POST test filter (simulasi)
  app.post('/api/wordfilter/test', (req, res) => {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'text wajib diisi' });
    res.json(wordFilterManager.testFilter(text));
  });


  // ── Anti-Spam GODMODE API ────────────────────────────────────
  const imageHashStore    = require('./imageHashStore');
  const spamPatternDetect = require('./spamPatternDetector');

  // GET: Ambil semua konfigurasi anti-spam saat ini
  app.get('/api/antispam/settings', (_, res) => {
    const env = envManager.readEnv();
    res.json({
      blacklistWords:    (env.BLACKLIST_WORDS || '').split(',').map(w => w.trim()).filter(Boolean),
      rateLimit:         parseInt(env.SPAM_RATE_LIMIT || '10'),
      floodWindowMs:     parseInt(env.SPAM_FLOOD_WINDOW_MS || '30000'),
      hashThreshold:     parseInt(env.SPAM_HASH_THRESHOLD || '10'),
      blockPhone:        env.SPAM_BLOCK_PHONE !== 'false',
      blockDiscordInvite: env.SPAM_BLOCK_DISCORD_INVITE !== 'false',
      blockTgLink:       env.SPAM_BLOCK_TG_LINK === 'true',
      blockPromo:        env.SPAM_BLOCK_PROMO !== 'false',
      blockFakeMirror:   env.SPAM_BLOCK_FAKE_MIRROR !== 'false',
      blockWaPattern:    env.SPAM_BLOCK_WA_PATTERN !== 'false',
      blockBodong:       env.SPAM_BLOCK_BODONG !== 'false',
      autoDeletePhone:         env.AUTO_DELETE_PHONE !== 'false',
      autoDeleteDiscordInvite: env.AUTO_DELETE_DISCORD_INVITE !== 'false',
      autoDeleteTgLink:        env.AUTO_DELETE_TG_LINK !== 'false',
      autoDeletePromo:         env.AUTO_DELETE_PROMO !== 'false',
      autoDeleteFakeMirror:    env.AUTO_DELETE_FAKE_MIRROR !== 'false',
      autoDeleteWaPattern:     env.AUTO_DELETE_WA_PATTERN !== 'false',
      autoDeleteBodong:        env.AUTO_DELETE_BODONG !== 'false',
      autoDeleteBlacklist:     env.AUTO_DELETE_BLACKLIST !== 'false',
      autoDeleteHash:          env.AUTO_DELETE_HASH !== 'false',
      hashStats:         imageHashStore.stats(),
    });
  });

  // POST: Simpan konfigurasi anti-spam
  app.post('/api/antispam/settings', (req, res) => {
    const {
      blacklistWords, rateLimit, floodWindowMs, hashThreshold,
      blockPhone, blockDiscordInvite, blockTgLink, blockPromo,
      blockFakeMirror, blockWaPattern, blockBodong,
      autoDeletePhone, autoDeleteDiscordInvite, autoDeleteTgLink, autoDeletePromo,
      autoDeleteFakeMirror, autoDeleteWaPattern, autoDeleteBodong, autoDeleteBlacklist, autoDeleteHash
    } = req.body;

    const updates = {};
    if (blacklistWords !== undefined)    updates.BLACKLIST_WORDS          = Array.isArray(blacklistWords) ? blacklistWords.join(',') : blacklistWords;
    if (rateLimit      !== undefined)    updates.SPAM_RATE_LIMIT          = String(parseInt(rateLimit) || 10);
    if (floodWindowMs  !== undefined)    updates.SPAM_FLOOD_WINDOW_MS     = String(parseInt(floodWindowMs) || 30000);
    if (hashThreshold  !== undefined)    updates.SPAM_HASH_THRESHOLD      = String(parseInt(hashThreshold) || 10);
    if (blockPhone        !== undefined) updates.SPAM_BLOCK_PHONE         = blockPhone        ? 'true' : 'false';
    if (blockDiscordInvite!== undefined) updates.SPAM_BLOCK_DISCORD_INVITE= blockDiscordInvite? 'true' : 'false';
    if (blockTgLink       !== undefined) updates.SPAM_BLOCK_TG_LINK       = blockTgLink       ? 'true' : 'false';
    if (blockPromo        !== undefined) updates.SPAM_BLOCK_PROMO         = blockPromo        ? 'true' : 'false';
    if (blockFakeMirror   !== undefined) updates.SPAM_BLOCK_FAKE_MIRROR   = blockFakeMirror   ? 'true' : 'false';
    if (blockWaPattern    !== undefined) updates.SPAM_BLOCK_WA_PATTERN    = blockWaPattern    ? 'true' : 'false';
    if (blockBodong       !== undefined) updates.SPAM_BLOCK_BODONG        = blockBodong       ? 'true' : 'false';
    
    if (autoDeletePhone        !== undefined) updates.AUTO_DELETE_PHONE         = autoDeletePhone        ? 'true' : 'false';
    if (autoDeleteDiscordInvite!== undefined) updates.AUTO_DELETE_DISCORD_INVITE= autoDeleteDiscordInvite? 'true' : 'false';
    if (autoDeleteTgLink       !== undefined) updates.AUTO_DELETE_TG_LINK       = autoDeleteTgLink       ? 'true' : 'false';
    if (autoDeletePromo        !== undefined) updates.AUTO_DELETE_PROMO         = autoDeletePromo        ? 'true' : 'false';
    if (autoDeleteFakeMirror   !== undefined) updates.AUTO_DELETE_FAKE_MIRROR   = autoDeleteFakeMirror   ? 'true' : 'false';
    if (autoDeleteWaPattern    !== undefined) updates.AUTO_DELETE_WA_PATTERN    = autoDeleteWaPattern    ? 'true' : 'false';
    if (autoDeleteBodong       !== undefined) updates.AUTO_DELETE_BODONG        = autoDeleteBodong       ? 'true' : 'false';
    if (autoDeleteBlacklist    !== undefined) updates.AUTO_DELETE_BLACKLIST     = autoDeleteBlacklist    ? 'true' : 'false';
    if (autoDeleteHash         !== undefined) updates.AUTO_DELETE_HASH          = autoDeleteHash         ? 'true' : 'false';

    envManager.updateEnv(updates);
    pushEvent('info', `🛡️ Anti-Spam GODMODE settings diperbarui via dashboard`);
    res.json({ success: true });
  });

  // GET: Daftar hash spam
  app.get('/api/antispam/hashes', (_, res) => {
    res.json(imageHashStore.stats());
  });

  // DELETE: Reset semua hash spam
  app.delete('/api/antispam/hashes', (_, res) => {
    imageHashStore.clearAll();
    pushEvent('warning', `🗑️ Image hash database di-reset via dashboard`);
    res.json({ success: true, stats: imageHashStore.stats() });
  });

  // POST: Test teks apakah terdeteksi spam oleh pattern detector
  app.post('/api/antispam/test', (req, res) => {
    const { text } = req.body;
    if (!text) return res.status(400).json({ error: 'text wajib diisi' });
    const result = spamPatternDetect.detect(text);
    res.json(result);
  });

  // GET: Daftar pattern aktif
  app.get('/api/antispam/patterns', (_, res) => {
    res.json(spamPatternDetect.listPatterns());
  });

  // ── Auto-Promo & Marketing Endpoints ─────────────────────────
  app.get('/api/promo/status', (_, res) => res.json(promoManager.getStatus()));
  app.post('/api/promo/start', (_, res) => res.json(promoManager.start()));
  app.post('/api/promo/pause', (_, res) => res.json(promoManager.pause()));
  app.post('/api/promo/stop', (_, res) => res.json(promoManager.stop()));

  app.get('/api/promo/settings', (_, res) => res.json(promoManager.getSettings()));
  app.post('/api/promo/settings', (req, res) => {
    try {
      const updated = promoManager.updateSettings(req.body);
      res.json({ success: true, settings: updated });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/promo/tokens', (_, res) => res.json(promoManager.getTokens().map(({ token, ...safe }) => safe)));
  app.post('/api/promo/tokens', async (req, res) => {
    const { token, name } = req.body;
    if (!token) return res.status(400).json({ error: 'Token Discord wajib diisi' });
    try {
      const tok = await promoManager.addToken(token, name);
      const { token: _raw, ...safeTok } = tok || {};
      res.json({ success: true, token: safeTok });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete('/api/promo/tokens/:id', async (req, res) => {
    const ok = await promoManager.removeToken(req.params.id);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Token tidak ditemukan' });
  });
  app.post('/api/promo/tokens/:id/toggle', (req, res) => {
    const { enabled } = req.body;
    const ok = promoManager.toggleToken(req.params.id, enabled !== false);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Token tidak ditemukan' });
  });
  app.post('/api/promo/tokens/import', (_, res) => {
    try {
      const result = promoManager.importFromMirrorBot();
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // ── DM-to-DM Target Servers ──────────────────────────────────
  app.get('/api/promo/dm-servers', (_, res) => res.json(promoManager.getDmServers()));
  app.post('/api/promo/dm-servers', (req, res) => {
    try {
      const srv = promoManager.addDmServer(req.body.guildId, req.body.guildName);
      res.json({ success: true, server: srv });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/api/promo/dm-servers/scan', async (_, res) => {
    try {
      const guilds = await promoManager.scanJoinedGuilds();
      res.json({ success: true, guilds });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app.post('/api/promo/dm-servers/:id/scrape', async (req, res) => {
    try {
      const result = await promoManager.scrapeGuildMembers(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete('/api/promo/dm-servers/:id', (req, res) => {
    try {
      promoManager.removeDmServer(req.params.id);
      res.json({ success: true });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });
  app.post('/api/promo/dm-servers/:id/toggle', (req, res) => {
    try {
      const srv = promoManager.toggleDmServer(req.params.id, req.body.enabled !== false);
      res.json({ success: true, server: srv });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  // ── Shared Live DM Inbox Hub ─────────────────────────────────
  app.get('/api/promo/inbox', (_, res) => res.json(promoManager.getInbox()));
  app.get('/api/promo/inbox/:convId', (req, res) => {
    try {
      const conv = promoManager.getConversation(req.params.convId);
      res.json(conv);
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });
  app.post('/api/promo/inbox/:convId/reply', async (req, res) => {
    try {
      const result = await promoManager.sendDmReply(req.params.convId, req.body.message);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post('/api/promo/inbox/:convId/mark-read', (req, res) => {
    promoManager.markConversationRead(req.params.convId);
    res.json({ success: true });
  });
  app.delete('/api/promo/inbox/:convId', (req, res) => {
    promoManager.deleteConversation(req.params.convId);
    res.json({ success: true });
  });

  // ── Target Channels (Post Mode) ──────────────────────────────
  app.get('/api/promo/targets', (_, res) => res.json(promoManager.getTargets()));
  app.post('/api/promo/targets', (req, res) => {
    try {
      const target = promoManager.addTarget(req.body);
      res.json({ success: true, target });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete('/api/promo/targets/:id', (req, res) => {
    const ok = promoManager.removeTarget(req.params.id);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Target tidak ditemukan' });
  });
  app.post('/api/promo/targets/:id/toggle', (req, res) => {
    const { enabled } = req.body;
    const ok = promoManager.toggleTarget(req.params.id, enabled !== false);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Target tidak ditemukan' });
  });
  app.post('/api/promo/targets/discover', async (_, res) => {
    try {
      const list = await promoManager.discoverChannels();
      res.json({ success: true, channels: list });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/promo/templates', (_, res) => res.json(promoManager.getTemplates()));
  app.post('/api/promo/templates', (req, res) => {
    try {
      const tpl = promoManager.addTemplate(req.body);
      res.json({ success: true, template: tpl });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.put('/api/promo/templates/:id', (req, res) => {
    try {
      const tpl = promoManager.updateTemplate(req.params.id, req.body);
      res.json({ success: true, template: tpl });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete('/api/promo/templates/:id', (req, res) => {
    const ok = promoManager.removeTemplate(req.params.id);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Template tidak ditemukan' });
  });
  app.post('/api/promo/templates/preview', (req, res) => {
    const { content, meta } = req.body;
    const preview = promoManager.previewTemplate(content, meta);
    res.json({ success: true, preview });
  });

  app.post('/api/promo/test-send', async (req, res) => {
    const { tokenId, channelId, templateId } = req.body;
    try {
      const result = await promoManager.sendTestMessage(tokenId, channelId, templateId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/promo/logs', (_, res) => res.json(promoManager.getLogs()));
  app.post('/api/promo/logs/clear', (_, res) => {
    promoManager.clearLogs();
    res.json({ success: true });
  });

  // ── Multi-Bot Server Blaster (Official Bots, Zero Delay) ────
  app.get('/api/blaster/state', (_, res) => {
    res.json(botBlasterManager.getState());
  });

  app.post('/api/blaster/settings', (req, res) => {
    try {
      const config = botBlasterManager.updateSettings(req.body || {});
      res.json({ success: true, config });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/blaster/bots', async (_, res) => {
    try {
      const bots = await botBlasterManager.listOfficialBots();
      res.json(bots);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/blaster/guilds', async (_, res) => {
    try {
      const guilds = await botBlasterManager.scanGuilds();
      res.json({ success: true, guilds });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/blaster/channels/scan', async (req, res) => {
    try {
      const result = await botBlasterManager.scanGuildChannels(req.body?.guildId);
      res.json({ success: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/blaster/texts', (req, res) => {
    try {
      const item = botBlasterManager.addText(req.body?.content);
      res.json({ success: true, item });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/blaster/texts/bulk', (req, res) => {
    try {
      const added = botBlasterManager.addBulkTexts(req.body?.rawText, req.body?.delimiter || 'auto');
      res.json({ success: true, addedCount: added.length, items: added });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/blaster/texts/:id', (req, res) => {
    try {
      const item = botBlasterManager.updateText(req.params.id, req.body || {});
      res.json({ success: true, item });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.delete('/api/blaster/texts/:id', (req, res) => {
    const ok = botBlasterManager.removeText(req.params.id);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Template teks tidak ditemukan.' });
  });

  app.delete('/api/blaster/texts', (_, res) => {
    botBlasterManager.clearTexts();
    res.json({ success: true });
  });

  app.post('/api/blaster/images', uploadBlastImages.array('images', 50), (req, res) => {
    try {
      const added = botBlasterManager.addUploadedImages(req.files || [], req.body?.caption || '');
      pushEvent('info', `🖼️ ${added.length} gambar diunggah ke Bank Multi-Bot Blaster`);
      res.json({ success: true, addedCount: added.length, items: added });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/blaster/images/url', (req, res) => {
    try {
      const added = botBlasterManager.addImageUrls(req.body?.urls, req.body?.caption || '');
      res.json({ success: true, addedCount: added.length, items: added });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.put('/api/blaster/images/:id', (req, res) => {
    try {
      const item = botBlasterManager.updateImage(req.params.id, req.body || {});
      res.json({ success: true, item });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });

  app.delete('/api/blaster/images/:id', (req, res) => {
    const ok = botBlasterManager.removeImage(req.params.id);
    if (ok) res.json({ success: true });
    else res.status(404).json({ error: 'Gambar tidak ditemukan.' });
  });

  app.delete('/api/blaster/images', (_, res) => {
    botBlasterManager.clearImages();
    res.json({ success: true });
  });

  app.post('/api/blaster/send', async (req, res) => {
    try {
      const result = await botBlasterManager.executeBlast(req.body || {});
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/blaster/abort', (_, res) => {
    const stopped = botBlasterManager.abortBlast();
    res.json({ success: true, stopped });
  });

  app.post('/api/blaster/delete', async (req, res) => {
    try {
      const result = await botBlasterManager.deleteSentMessages({ batchId: req.body?.batchId || null });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── History Forward (Forward Massal Pesan Lama) ───────────────
  app.post('/api/history/scan', async (req, res) => {
    try {
      const { channelId } = req.body || {};
      if (!channelId) return res.status(400).json({ error: 'channelId wajib diisi' });
      const info = await historyForwardManager.scanChannel(channelId);
      res.json({ success: true, ...info });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.get('/api/history/state', (_, res) => {
    res.json(historyForwardManager.getState());
  });

  app.post('/api/history/start', async (req, res) => {
    try {
      const result = await historyForwardManager.startJob(req.body || {});
      pushEvent('info', `🚀 History forward dimulai untuk channel <b>${req.body?.sourceChannelId}</b>`);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/history/pause/:id', (req, res) => {
    try {
      res.json(historyForwardManager.pauseJob(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/history/resume/:id', (req, res) => {
    try {
      res.json(historyForwardManager.resumeJob(req.params.id));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/history/stop/:id', (req, res) => {
    try {
      const result = historyForwardManager.stopJob(req.params.id);
      pushEvent('warning', `⏹️ Permintaan stop history forward <b>${req.params.id}</b>`);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/history/retry/:id', async (req, res) => {
    try {
      const result = await historyForwardManager.retryFailed(req.params.id);
      pushEvent('info', `🔁 Retry <b>${result.retryCount}</b> pesan gagal (job <b>${req.params.id}</b>)`);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── Restart ──────────────────────────────────────────────────
  app.post('/api/restart', (_, res) => {
    res.json({ success: true, startedAt: instanceLock.STARTED_AT });
    pushEvent('warning', 'Bot restarting via dashboard...');
    // Tutup koneksi SSE & server HTTP lebih dulu supaya port cepat dilepas untuk proses baru
    setTimeout(() => {
      try { process.emit('mirror_cleanup_tunnel'); } catch (_) {}
      try { activeServer && activeServer.close(); } catch (_) {}
      try { activeServer && activeServer.closeAllConnections && activeServer.closeAllConnections(); } catch (_) {}
      restartSelf('dashboard');
    }, 300);
  });

  // ── Health Check Endpoint ──────────────────────────────────
  app.get('/api/health', (_, res) => {
    res.json({
      status: 'ok',
      service: 'Nexus Mirror Bot Dashboard',
      port,
      pid: process.pid,
      instanceId: instanceLock.INSTANCE_ID,
      startedAt: instanceLock.STARTED_AT,
      timestamp: new Date().toISOString()
    });
  });

  // ── Fallback SPA ─────────────────────────────────────────────
  app.use((_, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  // ── Listen dengan anti-tabrakan port ──────────────────────
  // Saat restart, port lama kadang belum dilepas proses sebelumnya (TIME_WAIT/shutdown).
  // Dulu bot langsung lompat ke port+1 → tunnel tetap mengarah ke port lama → web "tidak bisa
  // diakses". Sekarang: tunggu & coba ulang port yang SAMA dulu, baru pindah ke port cadangan
  // yang aman (tidak pernah ke port milik project lain).
  const preferredPort = port;
  const RESERVED = new Set(FORBIDDEN_PORTS);
  const fallbackPorts = [preferredPort + 1, preferredPort + 2, preferredPort + 3, preferredPort + 5, preferredPort + 10]
    .filter(p => !RESERVED.has(p) && p < 65535);
  let attempt = 0;
  let server = null;

  const tryListen = (p) => {
    server = app.listen(p, '0.0.0.0', () => {
      port = p;
      activeServer = server;
      if (p !== preferredPort) {
        logger.warn(`⚠️ Port ${preferredPort} dipakai proses lain — dashboard sementara di port ${p}. Tunnel otomatis mengikuti.`);
      }
      logger.success('🌐 Dashboard & API aktif di', `http://0.0.0.0:${p}`);
      instanceLock.writePortFile(p);
    });
    server.keepAliveTimeout = 5000;
    server.on('error', async err => {
      if (err.code !== 'EADDRINUSE') { logger.error('Web server error', err.message); return; }
      attempt++;
      // 1) Port utama dipakai: cek apakah itu instance bot ini yang lama (sedang shutdown)
      if (p === preferredPort && attempt <= 20) {
        const h = await instanceLock.probeHealth(p, 800);
        const who = h && h.service === 'Nexus Mirror Bot Dashboard'
          ? (h.instanceId === instanceLock.INSTANCE_ID ? 'proses lama bot ini (sedang berhenti)' : 'Mirror Bot dari folder LAIN')
          : 'project lain';
        if (attempt === 1 || attempt % 5 === 0) logger.warn(`⏳ Port ${p} masih dipakai ${who}. Menunggu port dilepas... (${attempt}/20)`);
        // Mirror bot folder lain / project lain: jangan tunggu lama
        if (who !== 'proses lama bot ini (sedang berhenti)' && attempt >= 3) {
          return tryListen(fallbackPorts[0]);
        }
        return setTimeout(() => tryListen(p), 1000);
      }
      // 2) Coba port cadangan berikutnya
      const idx = fallbackPorts.indexOf(p);
      const next = fallbackPorts[idx + 1] ?? (p === preferredPort ? fallbackPorts[0] : undefined);
      if (next) return tryListen(next);
      logger.error(`❌ Semua port dashboard (${preferredPort}, ${fallbackPorts.join(', ')}) sedang dipakai. Ubah PORT di .env.`);
    });
  };

  tryListen(preferredPort);
  return { get server() { return server; } };
}

module.exports = { startWebServer, pushEvent };
