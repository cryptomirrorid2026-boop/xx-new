// ============================================================
//   UTILS / MAPPINGBACKUPMANAGER.JS
//   Export & Import seluruh mapping channel (DC→TG, DC→DC, TG→DC,
//   kategori, delay, & aturan Auto-Link) sebagai 1 file JSON.
//   AMAN: tidak menyertakan token Discord / Bot / Session Telegram.
// ============================================================

'use strict';

const axios = require('axios');
const logger = require('./logger');

const BACKUP_TYPE = 'nexus-mirror-mappings';
const BACKUP_VERSION = 1;

/**
 * Buat nama file backup yang rapi & mudah dibaca
 */
function buildBackupFilename(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') + '_' + [pad(date.getHours()), pad(date.getMinutes())].join('-');
  return `mirror-mappings-${stamp}.json`;
}

/**
 * Susun payload JSON backup seluruh mapping (tanpa kredensial/token)
 */
function buildBackupPayload({ channelStore = null, tg2dcStore = null, autoLinkManager = null } = {}) {
  const channels = channelStore && typeof channelStore.list === 'function' ? channelStore.list() : [];
  const categories = channelStore && typeof channelStore.getCategoryNames === 'function'
    ? channelStore.getCategoryNames()
    : [];
  const categoryDelays = channelStore && typeof channelStore.getCategoryDelays === 'function'
    ? channelStore.getCategoryDelays()
    : {};
  const tg2dc = tg2dcStore && typeof tg2dcStore.list === 'function' ? tg2dcStore.list() : [];
  const autolinkRules = autoLinkManager && typeof autoLinkManager.listRules === 'function'
    ? autoLinkManager.listRules()
    : [];

  const dcToTgCount = channels.filter(c => Boolean(c.tgChatId)).length;
  const dcToDcCount = channels.filter(c => Boolean(c.dcWebhookUrl)).length;

  return {
    type: BACKUP_TYPE,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    counts: {
      channels: channels.length,
      dcToTg: dcToTgCount,
      dcToDc: dcToDcCount,
      tg2dc: tg2dc.length,
      categories: categories.length,
      autolinkRules: autolinkRules.length,
    },
    channels,
    categories,
    categoryDelays,
    tg2dc,
    autolinkRules,
  };
}

/**
 * Buat ringkasan caption HTML untuk Telegram
 */
function formatBackupCaption(payload, filename) {
  const c = payload.counts || {};
  return [
    `📦 <b>BACKUP MAPPING CHANNEL</b>`,
    `📄 File: <code>${filename}</code>`,
    ``,
    `• DC→TG / DC→DC: <b>${c.channels || 0}</b> channel (TG: ${c.dcToTg || 0}, DC: ${c.dcToDc || 0})`,
    `• TG→DC: <b>${c.tg2dc || 0}</b> mapping`,
    `• Kategori: <b>${c.categories || 0}</b> | Auto-Link Rules: <b>${c.autolinkRules || 0}</b>`,
    `• Aman: <i>Tidak berisi token/session sensitif.</i>`,
    ``,
    `💡 <b>Cara pakai saat ganti bot:</b>`,
    `Kirim ulang file ini ke DM bot baru dengan caption:`,
    `<code>/importmap</code> — gabung & update (aman)`,
    `<code>/importmap replace</code> — ganti seluruh mapping lama`,
  ].join('\n');
}

/**
 * Kirim file JSON backup seluruh mapping ke DM Admin Telegram
 */
async function sendBackupToTelegram({
  bot = null,
  chatId = null,
  tgManager = null,
  channelStore = null,
  tg2dcStore = null,
  autoLinkManager = null,
} = {}) {
  const targetChatId = String(chatId || process.env.ADMIN_TELEGRAM_ID || '').trim();
  if (!targetChatId) {
    throw new Error('ADMIN_TELEGRAM_ID belum diset di .env');
  }

  let targetBot = bot;
  if (!targetBot && tgManager) {
    const adminBotKey = String(process.env.ADMIN_BOT_KEY || '1');
    targetBot = tgManager.get(adminBotKey);
    if (!targetBot) {
      const all = tgManager.getAll();
      if (all.length > 0) targetBot = all[0][1];
    }
  }
  if (!targetBot) {
    throw new Error('Tidak ada Telegram Bot aktif untuk mengirim file backup');
  }

  const payload = buildBackupPayload({ channelStore, tg2dcStore, autoLinkManager });
  const filename = buildBackupFilename();
  const buffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
  const caption = formatBackupCaption(payload, filename);

  await targetBot.sendDocument(
    targetChatId,
    buffer,
    { caption, parse_mode: 'HTML' },
    { filename, contentType: 'application/json' }
  );

  logger.success(`📦 Backup mapping dikirim ke Telegram (${filename}) — ${payload.counts.channels} DC + ${payload.counts.tg2dc} TG→DC`);
  return { filename, counts: payload.counts, exportedAt: payload.exportedAt };
}

/**
 * Download dokumen dari Telegram ke Buffer
 */
async function downloadTelegramDocument(bot, fileId) {
  const url = await bot.getFileLink(fileId);
  const res = await axios.get(url, { responseType: 'arraybuffer', timeout: 20_000 });
  return Buffer.from(res.data);
}

/**
 * Parse & import data backup mapping dari berbagai format yang didukung:
 * - File backup gabungan `nexus-mirror-mappings`
 * - File hasil Export Dashboard `nexus-config-*.json` (mengambil `channels` saja, mengabaikan `config` token)
 * - File `channels.json` langsung (array berisi `discordId`)
 * - File `tg-to-dc-channels.json` langsung (array berisi `tgChatId` & `dcWebhookUrl`)
 */
function importBackupData(rawInput, {
  mode = 'merge',
  channelStore = null,
  tg2dcStore = null,
  autoLinkManager = null,
} = {}) {
  const safeMode = mode === 'replace' ? 'replace' : 'merge';
  let data = rawInput;
  if (typeof rawInput === 'string' || Buffer.isBuffer(rawInput)) {
    const text = Buffer.isBuffer(rawInput) ? rawInput.toString('utf8') : rawInput;
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  }

  if (!data || typeof data !== 'object') {
    throw new Error('Format JSON tidak valid');
  }

  let channelsToImport = null;
  let categoriesToImport = null;
  let categoryDelaysToImport = null;
  let tg2dcToImport = null;
  let rulesToImport = null;
  let detectedFormat = 'unknown';

  if (Array.isArray(data)) {
    const looksLikeChannels = data.some(item => item && item.discordId);
    const looksLikeTg2Dc = data.some(item => item && item.tgChatId && item.dcWebhookUrl && !item.discordId);
    if (looksLikeChannels) {
      channelsToImport = data;
      detectedFormat = 'channels.json';
    } else if (looksLikeTg2Dc) {
      tg2dcToImport = data;
      detectedFormat = 'tg-to-dc-channels.json';
    } else if (data.length === 0) {
      detectedFormat = 'empty-array';
      channelsToImport = [];
    } else {
      throw new Error('Isi array JSON tidak dikenali sebagai mapping channel');
    }
  } else if (data.type === BACKUP_TYPE) {
    detectedFormat = BACKUP_TYPE;
    if (Array.isArray(data.channels)) channelsToImport = data.channels;
    if (Array.isArray(data.categories)) categoriesToImport = data.categories;
    if (data.categoryDelays && typeof data.categoryDelays === 'object') categoryDelaysToImport = data.categoryDelays;
    if (Array.isArray(data.tg2dc)) tg2dcToImport = data.tg2dc;
    if (Array.isArray(data.autolinkRules)) rulesToImport = data.autolinkRules;
  } else {
    // Kompatibel dengan nexus-config-*.json atau object custom
    if (Array.isArray(data.channels)) {
      channelsToImport = data.channels;
      detectedFormat = data.config ? 'nexus-config' : 'custom-object';
    }
    if (Array.isArray(data.categories)) categoriesToImport = data.categories;
    if (data.categoryDelays && typeof data.categoryDelays === 'object') categoryDelaysToImport = data.categoryDelays;
    if (Array.isArray(data.tg2dc)) {
      tg2dcToImport = data.tg2dc;
      if (detectedFormat === 'unknown') detectedFormat = 'custom-object';
    }
    if (Array.isArray(data.autolinkRules)) {
      rulesToImport = data.autolinkRules;
      if (detectedFormat === 'unknown') detectedFormat = 'custom-object';
    }
  }

  if (channelsToImport === null && tg2dcToImport === null && rulesToImport === null) {
    throw new Error('File JSON tidak mengandung data mapping (channels / tg2dc / autolinkRules)');
  }

  const summary = {
    format: detectedFormat,
    mode: safeMode,
    channels: null,
    tg2dc: null,
    autolinkRules: null,
  };

  if (channelsToImport !== null && channelStore && typeof channelStore.importBulk === 'function') {
    summary.channels = channelStore.importBulk(channelsToImport, {
      mode: safeMode,
      categories: categoriesToImport,
      categoryDelays: categoryDelaysToImport,
    });
  }

  if (tg2dcToImport !== null && tg2dcStore && typeof tg2dcStore.importBulk === 'function') {
    summary.tg2dc = tg2dcStore.importBulk(tg2dcToImport, { mode: safeMode });
  }

  if (rulesToImport !== null && autoLinkManager && typeof autoLinkManager.importRules === 'function') {
    summary.autolinkRules = autoLinkManager.importRules(rulesToImport, safeMode);
  }

  return summary;
}

/**
 * Format laporan hasil import untuk Telegram HTML
 */
function formatImportSummary(summary, filename = '') {
  const lines = [
    `✅ <b>IMPORT MAPPING SELESAI</b>`,
    filename ? `📄 File: <code>${filename}</code>` : null,
    `🔧 Mode: <b>${summary.mode === 'replace' ? 'REPLACE (ganti total)' : 'MERGE (gabung & update)'}</b>`,
    ``,
  ].filter(Boolean);

  if (summary.channels) {
    lines.push(
      `📡 <b>DC→TG / DC→DC:</b> +${summary.channels.added} baru, ${summary.channels.updated} diperbarui (Total aktif: <b>${summary.channels.total}</b>)`
    );
  }
  if (summary.tg2dc) {
    lines.push(
      `📨 <b>TG→DC:</b> +${summary.tg2dc.added} baru, ${summary.tg2dc.updated} diperbarui (Total aktif: <b>${summary.tg2dc.total}</b>)`
    );
  }
  if (summary.autolinkRules) {
    lines.push(
      `🔗 <b>Auto-Link Rules:</b> +${summary.autolinkRules.added} baru, ${summary.autolinkRules.updated} diperbarui (Total: <b>${summary.autolinkRules.total}</b>)`
    );
  }

  lines.push(``, `⚡ <i>Semua perubahan langsung aktif (hot-reload) tanpa restart!</i>`);
  return lines.join('\n');
}

module.exports = {
  BACKUP_TYPE,
  BACKUP_VERSION,
  buildBackupFilename,
  buildBackupPayload,
  formatBackupCaption,
  sendBackupToTelegram,
  downloadTelegramDocument,
  importBackupData,
  formatImportSummary,
};
