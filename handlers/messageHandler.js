// ============================================================
//   HANDLERS / MESSAGEHANDLER.JS — v3 (Anti-Gagal)
//   Core logic: forward, delete sync, edit sync,
//               reply sync, anti-duplicate, whitelist,
//               block user, mute channel, reaction forward
//
//   PERBAIKAN v3:
//     - Jika forward gagal → masuk ForwardQueue (DLQ) untuk retry otomatis
//     - safeSendMessage: fallback HTML → plain text
//     - Semua error dicatat + dihitung
//     - Partial message di-fetch sebelum diproses
// ============================================================

'use strict';

const axios = require('axios');
const FormData = require('form-data');
const { forwardMedia, processDiscordMedia } = require('./mediaHandler');
const discordRegistry = require('../utils/discordRegistry');
const channelStore = require('../utils/channelStore');

// Cache untuk webhook & channel/role DC-to-DC agar tidak spam API
const dcWebhookCache = new Map();
const dcChannelCache = new Map();

// ─── REST Throttle (Proteksi Akun User) ──────────────────────────────────────
// Akun user (selfbot) yang memanggil REST berulang-ulang per pesan (fetch channels/
// roles/members yang tidak ada) akan memicu deteksi otomasi Discord dan token
// di-reset. Setiap lookup REST yang sama hanya boleh dilakukan 1x per 10 menit.
const _restThrottle = new Map();
function restAllowed(key, windowMs = 10 * 60 * 1000) {
  const now = Date.now();
  const last = _restThrottle.get(key);
  if (last && now - last < windowMs) return false;
  _restThrottle.set(key, now);
  if (_restThrottle.size > 5000) _restThrottle.clear();
  return true;
}

async function getDcWebhookInfo(webhookUrl) {
  if (dcWebhookCache.has(webhookUrl)) return dcWebhookCache.get(webhookUrl);
  try {
    const res = await axios.get(webhookUrl, { timeout: 10000 });
    if (res.data) {
      const info = {
        guildId: res.data.guild_id,
        channelId: res.data.channel_id,
        name: res.data.name
      };
      dcWebhookCache.set(webhookUrl, info);
      return info;
    }
  } catch (err) {
    // Abaikan error
  }
  return null;
}

async function getDcWebhookGuildId(webhookUrl) {
  const info = await getDcWebhookInfo(webhookUrl);
  return info?.guildId || null;
}

function normalizeChannelName(str) {
  if (!str) return '';
  return str
    .toLowerCase()
    .replace(/cryptostocks?|crypstocks?/g, 'cryptostock')
    .replace(/[^a-z0-9]/g, '');
}

async function findTargetChannel(sourceChannel, targetGuild, parent) {
  if (!targetGuild) return null;
  const normSource = normalizeChannelName(sourceChannel?.name);
  const normParent = parent ? normalizeChannelName(parent.name) : '';

  // 1. Cek dari mapping channels.json jika source channel ID terdaftar
  if (sourceChannel?.id) {
    const mapping = channelStore?.get?.(sourceChannel.id);
    if (mapping?.dcWebhookUrl) {
      const info = await getDcWebhookInfo(mapping.dcWebhookUrl);
      if (info?.channelId) {
        const directChan = targetGuild.channels?.cache?.get(info.channelId);
        if (directChan) return directChan;
      }
    }
  }

  // Helper search di cache
  const searchInCache = () => {
    // 2. Exact match nama channel atau parent
    let found = targetGuild.channels?.cache?.find(c => {
      const cNorm = normalizeChannelName(c.name);
      if (!cNorm) return false;
      return (normSource && cNorm === normSource) || (normParent && cNorm === normParent);
    });
    return found;
  };

  let targetChannel = searchInCache();

  // 3. Fetch dari target guild jika belum lengkap di cache
  if (!targetChannel && restAllowed(`chs:${targetGuild.id}`)) {
    try {
      await targetGuild.channels?.fetch().catch(() => null);
      targetChannel = searchInCache();
    } catch (_) {}
  }

  return targetChannel || null;
}

// Fungsi untuk menerjemahkan mention & link pesan antar server Discord (DC-to-DC)
// Menangani Discord Message Links, Channel mentions (<#id>), Role mentions (<@&id>), dan User mentions (<@id>)
async function translateDcToDcMentions(client, text, sourceGuild, targetWebhookUrl) {
  if (!text) return text;

  const hasDiscordUrl = /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/\d+\/\d+\/\d+/.test(text);
  const hasRoleMention = text.includes('<@&');
  const hasChannelMention = text.includes('<#');
  const hasUserMention = /<@!?\d+>/.test(text);

  if (!hasDiscordUrl && !hasRoleMention && !hasChannelMention && !hasUserMention) return text;

  let newText = text;

  // Temukan target guild dari webhook
  let targetGuild = null;
  let webhookInfo = null;
  if (targetWebhookUrl) {
    webhookInfo = await getDcWebhookInfo(targetWebhookUrl);
    if (webhookInfo?.guildId) {
      targetGuild = discordRegistry.findGuild(webhookInfo.guildId) || client.guilds?.cache?.get(webhookInfo.guildId) || null;
    }
  }

  // 1. TERJEMAHKAN DISCORD MESSAGE URL: https://discord.com/channels/{guildId}/{channelId}/{messageId}
  if (hasDiscordUrl) {
    const urlMatches = [...newText.matchAll(/https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/channels\/(\d+)\/(\d+)\/(\d+)/g)];
    for (let i = urlMatches.length - 1; i >= 0; i--) {
      const match = urlMatches[i];
      const sourceGuildId = match[1];
      const sourceChannelId = match[2];
      const sourceMsgId = match[3];

      const index = match.index;
      const length = match[0].length;
      const isInsideMarkdownLink = index > 0 && newText[index - 1] === '(';

      let sourceChannel = sourceGuild?.channels?.cache?.get(sourceChannelId) ||
                          await discordRegistry.findChannel(sourceChannelId);

      let parent = null;
      if (sourceChannel) {
        const isThread = (typeof sourceChannel.isThread === 'function' && sourceChannel.isThread()) ||
                         [10, 11, 12, 'GUILD_NEWS_THREAD', 'GUILD_PUBLIC_THREAD', 'GUILD_PRIVATE_THREAD'].includes(sourceChannel.type);
        if (isThread) {
          parent = sourceChannel.parent || (sourceChannel.parentId ? (sourceGuild?.channels?.cache?.get(sourceChannel.parentId) || await discordRegistry.findChannel(sourceChannel.parentId)) : null);
        }
      }

      const channelDisplayName = parent 
        ? `${parent.name} › ${sourceChannel.name}`
        : (sourceChannel?.name || 'channel');

      let targetChannel = null;
      if (targetGuild && sourceChannel) {
        targetChannel = await findTargetChannel(sourceChannel, targetGuild, parent);
      }

      let replacement = '';

      if (isInsideMarkdownLink) {
        // Didalam markdown link seperti: [**Replying to Natts:**](URL)
        if (targetChannel && targetGuild) {
          const stored = messageStore.get(sourceMsgId);
          const targetMsgId = stored?.dcMsgId || sourceMsgId;
          replacement = `https://discord.com/channels/${targetGuild.id}/${targetChannel.id}/${targetMsgId}`;
        } else {
          replacement = match[0];
        }
      } else {
        // Standalone URL di pesan
        if (targetChannel) {
          const stored = messageStore.get(sourceMsgId);
          if (stored?.dcMsgId && targetGuild) {
            replacement = `https://discord.com/channels/${targetGuild.id}/${targetChannel.id}/${stored.dcMsgId}`;
          } else {
            replacement = `<#${targetChannel.id}>`;
          }
        } else if (sourceChannel) {
          replacement = `**# ${channelDisplayName}**`;
        } else {
          replacement = '';
        }
      }

      newText = newText.slice(0, index) + replacement + newText.slice(index + length);
    }
  }

  // 2. TERJEMAHKAN CHANNEL & THREAD MENTIONS: <#channelId>
  if (hasChannelMention) {
    const channelMatches = [...newText.matchAll(/<#(\d+)>/g)];
    for (let i = channelMatches.length - 1; i >= 0; i--) {
      const match = channelMatches[i];
      const sourceChannelId = match[1];

      let sourceChannel = sourceGuild?.channels?.cache?.get(sourceChannelId) ||
                          await discordRegistry.findChannel(sourceChannelId);

      let parent = null;
      if (sourceChannel) {
        const isThread = (typeof sourceChannel.isThread === 'function' && sourceChannel.isThread()) ||
                         [10, 11, 12, 'GUILD_NEWS_THREAD', 'GUILD_PUBLIC_THREAD', 'GUILD_PRIVATE_THREAD'].includes(sourceChannel.type);
        if (isThread) {
          parent = sourceChannel.parent || (sourceChannel.parentId ? (sourceGuild?.channels?.cache?.get(sourceChannel.parentId) || await discordRegistry.findChannel(sourceChannel.parentId)) : null);
        }
      }

      const channelDisplayName = parent 
        ? `${parent.name} › ${sourceChannel.name}`
        : (sourceChannel?.name || 'channel');

      let targetChannel = null;
      if (targetGuild && sourceChannel) {
        targetChannel = await findTargetChannel(sourceChannel, targetGuild, parent);
      }

      const index = match.index;
      const length = match[0].length;

      if (targetChannel) {
        newText = newText.slice(0, index) + `<#${targetChannel.id}>` + newText.slice(index + length);
      } else if (sourceChannel) {
        newText = newText.slice(0, index) + `**# ${channelDisplayName}**` + newText.slice(index + length);
      } else {
        newText = newText.slice(0, index) + `**# channel**` + newText.slice(index + length);
      }
    }
  }

  // 3. TERJEMAHKAN ROLE MENTIONS: <@&roleId>
  if (hasRoleMention) {
    const roleMatches = [...newText.matchAll(/<@&(\d+)>/g)];
    for (let i = roleMatches.length - 1; i >= 0; i--) {
      const match = roleMatches[i];
      const sourceRoleId = match[1];

      let sourceRole = sourceGuild?.roles?.cache?.get(sourceRoleId);
      if (!sourceRole && sourceGuild && restAllowed(`roles:${sourceGuild.id}`)) {
        try { await sourceGuild.roles.fetch().catch(() => null); } catch (_) {}
        sourceRole = sourceGuild.roles?.cache?.get(sourceRoleId);
      }

      const index = match.index;
      const length = match[0].length;

      if (!sourceRole) {
        newText = newText.slice(0, index) + `@role` + newText.slice(index + length);
        continue;
      }

      const roleName = sourceRole.name.toLowerCase();
      let targetRoleId = null;

      if (targetGuild) {
        let targetRole = targetGuild.roles?.cache?.find(r => r.name.toLowerCase() === roleName);
        if (!targetRole && restAllowed(`roles:${targetGuild.id}`)) {
          try {
            const roles = await targetGuild.roles?.fetch().catch(() => null);
            targetRole = roles?.find(r => r.name.toLowerCase() === roleName);
          } catch (_) {}
        }
        if (targetRole) targetRoleId = targetRole.id;
      }

      if (targetRoleId) {
        newText = newText.slice(0, index) + `<@&${targetRoleId}>` + newText.slice(index + length);
      } else {
        newText = newText.slice(0, index) + `@${sourceRole.name}` + newText.slice(index + length);
      }
    }
  }

  // 4. TERJEMAHKAN USER MENTIONS: <@userId> atau <@!userId>
  if (hasUserMention) {
    const userMatches = [...newText.matchAll(/<@!?(\d+)>/g)];
    for (let i = userMatches.length - 1; i >= 0; i--) {
      const match = userMatches[i];
      const sourceUserId = match[1];

      let userInTarget = false;
      if (targetGuild) {
        userInTarget = targetGuild.members?.cache?.has(sourceUserId);
        if (!userInTarget && restAllowed(`mem:${targetGuild.id}:${sourceUserId}`, 60 * 60 * 1000)) {
          try {
            const m = await targetGuild.members?.fetch(sourceUserId).catch(() => null);
            if (m) userInTarget = true;
          } catch (_) {}
        }
      }

      if (!userInTarget) {
        const sourceMember = sourceGuild?.members?.cache?.get(sourceUserId);
        const name = sourceMember?.displayName || sourceMember?.user?.username || client.users?.cache?.get(sourceUserId)?.username;
        const index = match.index;
        const length = match[0].length;
        newText = newText.slice(0, index) + `@${name || 'user'}` + newText.slice(index + length);
      }
    }
  }

  return newText;
}

const {
  formatMessage,
  formatEditedMessage,
  buildHeader,
} = require('../utils/formatter');
const messageStore          = require('../utils/messageStore');
const blockedUsersStore     = require('../utils/blockedUsersStore');
const mutedChannels         = require('../utils/mutedChannels');
const duplicateGuard        = require('../utils/duplicateGuard');
const forwardQueue          = require('../utils/forwardQueue');
const logger                = require('../utils/logger');
const stats                 = require('../utils/stats');
const wordFilter            = require('../utils/wordFilterManager');
const spamPattern           = require('../utils/spamPatternDetector');
const userRateLimiter       = require('../utils/userRateLimiter');

// pushEvent dari webServer — safe import (mungkin belum di-init saat test)
let pushEvent = () => {};
try { ({ pushEvent } = require('../utils/webServer')); } catch {}

// ─── Helper untuk Forum / Thread ─────────────────────────────────────────────
function getTargetChannelId(channel) {
  if (!channel) return null;
  const isThread = (typeof channel.isThread === 'function' && channel.isThread()) ||
                   channel.type === 'GUILD_PUBLIC_THREAD' || channel.type === 11 ||
                   channel.type === 'GUILD_PRIVATE_THREAD' || channel.type === 12 ||
                   channel.type === 'GUILD_NEWS_THREAD' || channel.type === 10;
                   
  if (isThread) {
    return channel.parentId || channel.parentID;
  }
  return channel.id;
}

const DC_WEBHOOK_MAX_TEXT  = 1950;
const DC_WEBHOOK_MAX_FILES = 10;
const DC_WEBHOOK_MAX_BYTES = 24 * 1024 * 1024;
const AUTO_UNFURL_EMBED_TYPES = new Set(['image', 'gifv', 'video', 'link', 'auto_moderation_message', 'poll_result']);

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// Discord menolak username webhook yang mengandung "discord"/"clyde" atau panjang < 2 karakter
function sanitizeDcWebhookUsername(name) {
  let n = String(name || 'Nexus Mirror')
    .replace(/discord/gi, 'dіscord')
    .replace(/clyde/gi, 'clydе')
    .replace(/```/g, '')
    .trim();
  if (!n) n = 'Nexus Mirror';
  if (n.length < 2) n = `${n} •`;
  return n.substring(0, 80);
}

// Pecah pesan > 1950 karakter agar tidak ditolak limit 2000 karakter Discord Webhook
function splitDcWebhookText(text, maxLen = DC_WEBHOOK_MAX_TEXT) {
  if (!text) return [];
  const chunks = [];
  let remaining = String(text);
  while (remaining.length > maxLen) {
    let cut = remaining.lastIndexOf('\n', maxLen);
    if (cut < maxLen * 0.5) cut = remaining.lastIndexOf(' ', maxLen);
    if (cut < maxLen * 0.5) cut = maxLen;
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).replace(/^\n+/, '');
  }
  if (remaining.trim() !== '' || chunks.length === 0) chunks.push(remaining);
  return chunks.filter(c => c !== '');
}

// Kelompokkan file agar tiap request webhook <= 10 file dan <= 24 MB
function chunkDcWebhookFiles(files) {
  const groups = [];
  let cur = [];
  let bytes = 0;
  for (const f of files) {
    const size = f.attachment?.length || 0;
    if (cur.length >= DC_WEBHOOK_MAX_FILES || (cur.length > 0 && bytes + size > DC_WEBHOOK_MAX_BYTES)) {
      groups.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(f);
    bytes += size;
  }
  if (cur.length > 0) groups.push(cur);
  return groups;
}

// Ambil rich/custom embeds yang valid untuk dikirim via Discord Webhook (maks 10 embed)
function extractValidDiscordEmbeds(embeds, hasTextContent = false) {
  if (!Array.isArray(embeds) || embeds.length === 0) return [];
  return embeds
    .filter(e => {
      if (!e) return false;
      // Jika tidak ada teks sama sekali tapi hanya embed gambar/link, tetap sertakan bila punya konten visual
      if (!e.type || e.type === 'rich' || e.type === 'article') return true;
      if (!hasTextContent && (e.title || e.description || e.image?.url || e.thumbnail?.url)) return true;
      return !AUTO_UNFURL_EMBED_TYPES.has(e.type);
    })
    .slice(0, 10)
    .map(e => (typeof e.toJSON === 'function' ? e.toJSON() : e));
}

/**
 * Unwrap Discord Native Forwarded Messages (message.messageSnapshots):
 * Pada fitur Forward bawaan Discord, content/embeds/attachments asli disimpan di messageSnapshots.
 */
function unwrapMessageSnapshot(message) {
  if (!message || !message.messageSnapshots || !(message.messageSnapshots.size > 0)) {
    return message;
  }
  const snap = typeof message.messageSnapshots.first === 'function'
    ? message.messageSnapshots.first()
    : Array.from(message.messageSnapshots.values())[0];
  if (!snap) return message;

  const mergedContent = [message.content, snap.content].filter(Boolean).join('\n').trim();
  const mergedEmbeds = (message.embeds?.length > 0) ? message.embeds : (snap.embeds || []);
  const mergedAttachments = (message.attachments?.size > 0) ? message.attachments : (snap.attachments || message.attachments);
  const mergedStickers = (message.stickers?.size > 0) ? message.stickers : (snap.stickers || message.stickers);

  return new Proxy(message, {
    get(target, prop) {
      if (prop === 'content') return mergedContent;
      if (prop === 'embeds') return mergedEmbeds;
      if (prop === 'attachments') return mergedAttachments;
      if (prop === 'stickers') return mergedStickers;
      return target[prop];
    }
  });
}

/**
 * Kirim satu bagian pesan ke Discord Webhook dengan FormData baru tiap attempt & retry 429/5xx.
 */
async function postDiscordWebhookPart(dcWebhookUrl, threadId, part, username, avatarUrl) {
  const cleanUrl = String(dcWebhookUrl || '').trim();
  const urlParams = new URLSearchParams();
  urlParams.append('wait', 'true');
  if (threadId) urlParams.append('thread_id', String(threadId).trim());
  const postUrl = `${cleanUrl}${cleanUrl.includes('?') ? '&' : '?'}${urlParams.toString()}`;

  let useAvatar = avatarUrl || undefined;
  const safeUsername = sanitizeDcWebhookUsername(username);
  let lastErr = null;

  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const payload = {
        username: safeUsername,
        allowed_mentions: { parse: ['roles', 'users', 'everyone'] },
      };
      if (useAvatar) payload.avatar_url = useAvatar;
      if (part.content) payload.content = part.content;
      if (part.embeds?.length > 0) payload.embeds = part.embeds;

      let res;
      if (part.files?.length > 0) {
        const formData = new FormData();
        part.files.forEach((f, idx) => {
          formData.append(`file${idx}`, f.attachment, { filename: f.name || `file_${idx}` });
        });
        formData.append('payload_json', JSON.stringify(payload));
        res = await axios.post(postUrl, formData, {
          headers: formData.getHeaders(),
          timeout: 45000,
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
        });
      } else {
        res = await axios.post(postUrl, payload, {
          headers: { 'Content-Type': 'application/json' },
          timeout: 30000,
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
        });
      }
      return res.data?.id || null;
    } catch (err) {
      lastErr = err;
      const status = err.response?.status;
      if (status === 429) {
        const rawRetry = Number(err.response?.data?.retry_after || 2);
        const waitMs = rawRetry > 60 ? rawRetry : Math.ceil(rawRetry * 1000);
        logger.warn(`DC→DC: Webhook rate-limit (429), tunggu ${waitMs}ms lalu retry (${attempt + 1}/4)...`);
        await sleep(waitMs);
        continue;
      }
      if (status >= 500 && attempt < 2) {
        await sleep(1500);
        continue;
      }
      if (status === 400 && useAvatar) {
        useAvatar = undefined;
        continue;
      }
      const detail = err.response?.data ? JSON.stringify(err.response.data).substring(0, 180) : err.message;
      throw new Error(`DC Webhook HTTP ${status || '?'}: ${detail}`);
    }
  }

  const detail = lastErr?.response?.data ? JSON.stringify(lastErr.response.data).substring(0, 180) : lastErr?.message;
  throw new Error(`DC Webhook gagal: ${detail}`);
}

// ─── Kirim Admin Alert ke Telegram ───────────────────────────────────────────
async function sendSpamAdminAlert(tgManager, message, reason, action, isDeleted = true) {
  const adminId     = process.env.ADMIN_TELEGRAM_ID;
  const adminBotKey = String(process.env.ADMIN_BOT_KEY || '1');
  if (!adminId) return;

  const tgBot = tgManager?.get(adminBotKey);
  if (!tgBot) return;

  const userId    = message.author?.id || '?';
  const username  = message.member?.displayName || message.author?.username || '?';
  const tag       = message.author?.tag || '?';
  const server    = message.guild?.name || '?';
  const channel   = message.channel?.name || message.channelId;
  const now       = new Date().toLocaleString('id-ID', { hour12: false });
  const mediaInfo = message.attachments?.size > 0
    ? `🖼️ Mengandung <b>${message.attachments.size} gambar/file</b>`
    : `💬 Teks: "<code>${(message.content || '').substring(0, 100).replace(/</g,'&lt;')}</code>"`;

  const title = isDeleted ? `🚨 <b>SPAM DIHAPUS OTOMATIS!</b>` : `⚠️ <b>SPAM DIBLOKIR OTOMATIS!</b> (Tidak dihapus)`;

  const text = [
    title,
    ``,
    `👤 <b>User:</b> ${username} (<code>${tag}</code>)`,
    `🆔 <b>User ID:</b> <code>${userId}</code>`,
    `📢 <b>Server:</b> ${server}`,
    `#️⃣ <b>Channel:</b> #${channel}`,
    ``,
    `🔍 <b>Alasan:</b> ${reason}`,
    `⚡ <b>Tindakan:</b> ${action}`,
    `${mediaInfo}`,
    ``,
    `⏰ <b>Waktu:</b> ${now}`,
  ].join('\n');

  try {
    await tgBot.sendMessage(adminId, text, { parse_mode: 'HTML' });
  } catch (err) {
    logger.warn('Admin Alert: Gagal kirim notif', err.message?.substring(0, 60));
  }
}

// ─── Auto-block + Admin Alert helper ─────────────────────────────────────────
async function handleSpamDetected(message, reason, tgManager, opts = { autoDelete: true }) {
  const userId   = message.author?.id;
  const username = message.member?.displayName || message.author?.username || '?';
  const channel  = message.channel?.name || message.channelId;
  
  // autoDelete bisa dikirim boolean (legacy) atau via object
  const autoDelete = typeof opts === 'boolean' ? opts : (opts.autoDelete !== false);

  let action = 'Pesan diblokir (tidak diteruskan)';

  if (autoDelete) {
    // Hapus pesan spam
    message.delete().catch(() => {});
    action = 'Pesan dihapus';
    logger.info(`🗑️ Pesan spam dihapus (Alasan: ${reason})`, `#${channel}`);
    pushEvent('error', `🚨 Spam dihapus: <b>#${channel}</b> — ${reason.substring(0, 80)}`);
  } else {
    logger.info(`🚫 Pesan spam diblokir (TIDAK dihapus) (Alasan: ${reason})`, `#${channel}`);
    pushEvent('warn', `⚠️ Spam diblokir: <b>#${channel}</b> — ${reason.substring(0, 80)}`);
  }

  // Kirim alert ke admin
  await sendSpamAdminAlert(tgManager, message, reason, action, autoDelete);
}

// ─── Helper: Kirim teks ke TG dengan 3-layer fallback ────────────────────────
// Layer 1: MarkdownV2
// Layer 2: Plain text (strip escape)
// Layer 3: HTML
async function safeSendMessage(tgBot, chatId, text, replyToMsgId = null, threadId = null) {
  const baseOpts = {};
  if (replyToMsgId) baseOpts.reply_to_message_id = replyToMsgId;
  if (threadId)     baseOpts.message_thread_id   = threadId;

  // Layer 1: MarkdownV2
  try {
    return await tgBot.sendMessage(chatId, text, { ...baseOpts, parse_mode: 'MarkdownV2' });
  } catch { /* lanjut */ }

  // Layer 2: Plain text
  try {
    const plain = text.replace(/\\([_*[\]()~`>#+=|{}.!\\-])/g, '$1');
    return await tgBot.sendMessage(chatId, plain, { ...baseOpts });
  } catch { /* lanjut */ }

  // Layer 3: HTML — coba kirim sebagai plain (tanpa format)
  try {
    const stripped = text
      .replace(/\\([_*[\]()~`>#+=|{}.!\\-])/g, '$1') // strip MD escape
      .replace(/[*_`[\]]/g, '');                       // strip sisa MD chars
    return await tgBot.sendMessage(chatId, stripped, { ...baseOpts });
  } catch (err) {
    throw err; // biarkan handler atas yang tangani
  }
}

// ─── Helper: Edit teks TG ────────────────────────────────────────────────────
async function safeEditMessage(tgBot, chatId, msgId, text) {
  try {
    return await tgBot.editMessageText(text, {
      chat_id: chatId, message_id: msgId, parse_mode: 'MarkdownV2',
    });
  } catch {
    try {
      const plain = text.replace(/\\([_*[\]()~`>#+=|{}.!\\-])/g, '$1');
      return await tgBot.editMessageText(plain, { chat_id: chatId, message_id: msgId });
    } catch (err2) { throw err2; }
  }
}

// ─── Filter pesan ──────────────────────────────────────────────────────────────
function shouldFilter(message, config) {
  const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
  if (mutedChannels.isMuted(targetChannelId)) {
    return { filtered: true, reason: `channel di-mute (${targetChannelId})` };
  }

  if (blockedUsersStore.has(message.author?.id)) {
    return { filtered: true, reason: `user diblok (${message.author.id})` };
  }

  if (message.author?.bot && !config.forwardBotMessages) {
    return { filtered: true, reason: 'pesan dari bot' };
  }

  if (config.blacklistWords?.length > 0) {
    let fullText = (message.content || '').toLowerCase();
    if (message.embeds?.length > 0) {
      for (const embed of message.embeds) {
        fullText += ' ' + (embed.title || '').toLowerCase();
        fullText += ' ' + (embed.description || '').toLowerCase();
        if (embed.fields) {
           for (const field of embed.fields) {
              fullText += ' ' + (field.name || '').toLowerCase() + ' ' + (field.value || '').toLowerCase();
           }
        }
        if (embed.author) fullText += ' ' + (embed.author.name || '').toLowerCase();
        if (embed.footer) fullText += ' ' + (embed.footer.text || '').toLowerCase();
      }
    }
    for (const word of config.blacklistWords) {
      if (fullText.includes(word.toLowerCase())) {
        return { filtered: true, reason: `kata blacklist: "${word}"` };
      }
    }
  }

  if (config.whitelistWords?.length > 0) {
    const content = (message.content || '').toLowerCase();
    const hasWord = config.whitelistWords.some(w => content.includes(w.toLowerCase()));
    if (!hasWord) {
      return { filtered: true, reason: 'tidak ada kata whitelist' };
    }
  }

  const hasContent = message.content ||
    message.attachments?.size > 0 ||
    message.embeds?.length    > 0 ||
    message.stickers?.size    > 0;

  if (!hasContent) return { filtered: true, reason: 'pesan kosong' };

  return { filtered: false };
}

// ─── Terapkan partial word filter (hanya hapus kata, bukan tolak pesan) ─────────
function applyWordFilter(message) {
  if (!message.content) return message; // Tidak ada teks, lewat

  const originalContent = message.content;
  const { filtered, result, removedWords } = wordFilter.filterContent(originalContent);
  if (!filtered) return message;

  logger.info(
    `🛡️  Word filter: hapus [${removedWords.join(', ')}]`,
    `Content: "${originalContent.substring(0, 80)}" → "${result.substring(0, 80)}"`
  );
  pushEvent('info',
    `🛡️ Word filter hapus: <b>${removedWords.map(w => w.substring(0,30)).join(', ')}</b>`
  );

  // Return object proxy dengan content yang telah difilter
  // result bisa berupa string kosong jika seluruh teks adalah kata terlarang
  // (pesan tetap diteruskan jika ada media/embed)
  return new Proxy(message, {
    get(target, prop) {
      if (prop === 'content') return result; // '' jika semua dihapus, string jika ada sisa
      return target[prop];
    }
  });
}

// ─── Cari reply_to_message_id di Telegram ────────────────────────────────────
function getReplyToTgMsgId(message) {
  const refId = message.reference?.messageId;
  if (!refId) return null;
  const stored = messageStore.get(refId);
  return stored?.tgMsgId || null;
}

// ─── Buat label pesan untuk logging / DLQ ────────────────────────────────────
function makeLabel(message, botKey) {
  const ch  = message.channel?.name || message.channelId;
  const usr = message.member?.displayName || message.author?.username || '?';
  return `[#${ch}] ${usr} (Bot#${botKey}) msgId:${message.id}`;
}

/**
 * Format kutipan pesan reply untuk Discord Webhook.
 */
async function formatReplyQuote(message, targetGuildId, targetChannelId) {
  if (!message.reference?.messageId) return '';
  try {
    let refMsg = message.referencedMessage;
    if (!refMsg && message.channel?.messages) {
      refMsg = await message.channel.messages.fetch(message.reference.messageId).catch(() => null);
    }
    if (!refMsg) return '';

    const author = refMsg.member?.displayName || refMsg.author?.username || 'User';
    let snippet = (refMsg.content || '').replace(/[\r\n]+/g, ' ').trim();
    if (!snippet && refMsg.attachments?.size > 0) {
      snippet = `[Lampiran: ${refMsg.attachments.first()?.name || 'Media'}]`;
    } else if (!snippet && refMsg.embeds?.length > 0) {
      snippet = `[Embed: ${refMsg.embeds[0].title || refMsg.embeds[0].description || 'Info'}]`;
    }
    if (snippet.length > 90) snippet = snippet.substring(0, 87) + '...';

    // Cek apakah pesan yang dibalas tersimpan di target DC
    const storedRef = messageStore.get(message.reference.messageId);
    let replyLink = '';
    if (storedRef?.dcMsgId && targetGuildId && targetChannelId) {
      replyLink = `https://discord.com/channels/${targetGuildId}/${targetChannelId}/${storedRef.dcMsgId}`;
    }
    if (replyLink) {
      return `> ↩️ [**Membalas @${author}:**](${replyLink}) _"${snippet || '...'}"_\n\n`;
    }
    return `> ↩️ **Membalas @${author}**: _"${snippet || '...'}"_\n\n`;
  } catch {
    return '';
  }
}

/**
 * Hapus link invite Discord sumber (discord.gg / discord.com/invite).
 */
function stripDiscordInvites(text) {
  if (!text) return '';
  return text
    .replace(/https?:\/\/(?:www\.)?(?:discord\.gg|discord(?:app)?\.com\/invite)\/[a-zA-Z0-9_-]+/gi, '')
    .replace(/(?:^|\s)discord\.gg\/[a-zA-Z0-9_-]+/gi, '')
    .trim();
}

// ─── Core forward logic (dipakai oleh handleNewMessage & DLQ retry) ──────────
async function doForward(message, target, tgManager, config, rateLimiter) {
  const { tgChatId, botKey, tgThreadId, dcWebhookUrl } = target;
  
  let tgMsgId = null;
  let msgType = 'text';
  let dcMsgIdOut = null;

  // 1. Eksekutor Telegram
  const forwardToTelegram = async () => {
    if (!tgChatId) return null;
    const tgBot = tgManager.get(botKey);
    if (!tgBot) {
      logger.warn(`TG Bot #${botKey} tidak ditemukan untuk forward`);
      return null;
    }

    const replyToTgMsgId = getReplyToTgMsgId(message);
    if (message.attachments?.size > 0) {
      if (message.content || message.embeds?.length > 0) {
        const text = formatMessage(message, config);
        const sent = await rateLimiter.add(() => safeSendMessage(tgBot, tgChatId, text, replyToTgMsgId, tgThreadId));
        if (sent) tgMsgId = sent.message_id;
      }

      const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
      const headerText = buildHeader(message, config);
      const mediaMsgId = await forwardMedia(tgBot, tgChatId, message, headerText, rateLimiter, replyToTgMsgId, tgThreadId, targetChannelId);
      if (!tgMsgId && mediaMsgId) {
        tgMsgId = mediaMsgId;
        msgType = 'media';
      }
    } else {
      const text = formatMessage(message, config);
      const sent = await rateLimiter.add(() => safeSendMessage(tgBot, tgChatId, text, replyToTgMsgId, tgThreadId));
      if (sent) tgMsgId = sent.message_id;
    }
    return tgMsgId;
  };

  // 2. Eksekutor Discord Webhook (DC ➔ DC)
  const forwardToDiscord = async () => {
    if (!dcWebhookUrl) return null;

    // Filter: Only with media / embeds (abaikan pure chatter jika aktif)
    const onlyWithMedia = target.dcOnlyWithMedia || process.env.DC_TO_DC_ONLY_WITH_MEDIA === 'true';
    const hasMediaOrEmbed = (message.attachments?.size > 0) || (message.embeds?.length > 0) || (message.stickers?.size > 0);
    if (onlyWithMedia && !hasMediaOrEmbed) {
      logger.info('DC→DC: Pesan teks tanpa media/embed diabaikan (OnlyWithMedia)', makeLabel(message, 'DC'));
      return null;
    }

    // Whitelabeling / Profile Masking (disanitasi agar tidak ditolak Discord Webhook)
    const customUsername = target.dcCustomUsername || process.env.DC_TO_DC_CUSTOM_NAME;
    const customAvatar = target.dcCustomAvatarUrl || process.env.DC_TO_DC_CUSTOM_AVATAR;
    const username = sanitizeDcWebhookUsername(
      customUsername || message.member?.displayName || message.author?.username || 'Nexus Mirror'
    );
    const avatarUrl = customAvatar || (typeof message.author?.displayAvatarURL === 'function' ? message.author.displayAvatarURL() : undefined);

    let content = message.content ? message.content.trim() : '';

    // Auto-strip invite links
    const shouldStrip = target.dcStripInvites !== false && process.env.DC_TO_DC_STRIP_INVITES !== 'false';
    if (shouldStrip && content) {
      content = stripDiscordInvites(content);
    }

    // Mentions translation
    if (content !== '') {
      try {
        content = await translateDcToDcMentions(message.client, content, message.guild, dcWebhookUrl);
      } catch (_) {}
    }

    // Reply Quote Context
    const enableReplyQuote = process.env.DC_TO_DC_REPLY_QUOTE !== 'false';
    if (enableReplyQuote && message.reference?.messageId) {
      const wbInfo = await getDcWebhookInfo(dcWebhookUrl);
      const quoteHeader = await formatReplyQuote(message, wbInfo?.guildId, wbInfo?.channelId);
      if (quoteHeader) {
        content = quoteHeader + content;
      }
    }

    // Auto-Ping
    const autoPing = target.dcAutoPing || process.env.DC_TO_DC_AUTO_PING;
    if (autoPing && autoPing.trim() !== '') {
      content = (content ? content + '\n\n' : '') + autoPing.trim();
    }

    // Lampiran file (tahan gagal per-item: jika gagal crop/download 1 file, fallback ke URL asli)
    const files = [];
    if (message.attachments?.size > 0) {
      const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
      for (const a of message.attachments.values()) {
        try {
          const p = await processDiscordMedia(a, targetChannelId);
          if (typeof p === 'string') {
            content = (content ? content + '\n' : '') + p;
          } else if (p && p.attachment) {
            files.push(p);
          }
        } catch (mediaErr) {
          logger.warn(`DC→DC: Gagal proses media (${a.name}), fallback ke URL asli`, mediaErr.message?.substring(0, 80));
          if (a.url) content = (content ? content + '\n' : '') + a.url;
        }
      }
    }

    // Sticker Discord (webhook tidak punya field sticker, teruskan sebagai link gambar sticker)
    if (message.stickers?.size > 0) {
      for (const st of message.stickers.values()) {
        const stUrl = st.url || (st.id ? `https://media.discordapp.net/stickers/${st.id}.png` : null);
        if (stUrl) content = (content ? content + '\n' : '') + stUrl;
      }
    }

    const validEmbeds = extractValidDiscordEmbeds(message.embeds, Boolean(content));
    const textChunks = splitDcWebhookText(content, DC_WEBHOOK_MAX_TEXT);
    const fileGroups = chunkDcWebhookFiles(files);

    const parts = textChunks.map(t => ({ content: t }));
    if (parts.length === 0) parts.push({ content: '' });
    if (validEmbeds.length > 0) parts[0].embeds = validEmbeds;
    if (fileGroups.length > 0) {
      parts[parts.length - 1].files = fileGroups[0];
      for (let i = 1; i < fileGroups.length; i++) {
        parts.push({ content: '', files: fileGroups[i] });
      }
    }

    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      if (!part.content && !(part.embeds?.length > 0) && !(part.files?.length > 0)) continue;
      const sentId = await postDiscordWebhookPart(dcWebhookUrl, target.dcThreadId, part, username, avatarUrl);
      if (sentId) dcMsgIdOut = sentId;
      if (parts.length > 1 && pi < parts.length - 1) await sleep(350);
    }

    if (dcMsgIdOut) {
      logger.info('✅ Ter-forward ke DC Webhook', makeLabel(message, 'DC'));
    }
    return dcMsgIdOut;
  };

  const hasTgTarget = Boolean(tgChatId);
  const hasDcTarget = Boolean(dcWebhookUrl);

  // Eksekusi Paralel (Telegram & Discord Webhook dikirim bersamaan)
  const [tgResult, dcResult] = await Promise.allSettled([
    forwardToTelegram(),
    forwardToDiscord()
  ]);

  const tgErr = tgResult.status === 'rejected' ? tgResult.reason : null;
  const dcErr = dcResult.status === 'rejected' ? dcResult.reason : null;

  if (dcErr) {
    logger.error('❌ Gagal forward ke DC Webhook', dcErr.message || String(dcErr));
  }
  if (tgErr) {
    logger.error('❌ Gagal forward ke Telegram', tgErr.message || String(tgErr));
  }

  // Simpan mapping untuk delete/edit/reply sync jika minimal salah satu berhasil
  if (tgMsgId || dcMsgIdOut) {
    const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
    messageStore.set(message.id, tgChatId, tgMsgId, botKey, msgType, dcWebhookUrl, dcMsgIdOut);
    stats.recordForward(targetChannelId);
    if (channelStore?.recordActivity) {
      channelStore.recordActivity(targetChannelId);
    }
  }

  // Jika SEMUA target yang dikonfigurasi gagal, lempar error ke handleNewMessage agar masuk Multi-Token Fallback & DLQ!
  const allConfiguredFailed =
    (hasTgTarget && !hasDcTarget && tgErr) ||
    (!hasTgTarget && hasDcTarget && dcErr) ||
    (hasTgTarget && hasDcTarget && tgErr && dcErr);

  if (allConfiguredFailed) {
    throw (dcErr || tgErr);
  }

  // Jika pengiriman dual-target (TG + DC) tetapi hanya SALAH SATU yang gagal, antrekan target yang gagal saja ke DLQ
  if (hasTgTarget && hasDcTarget) {
    if (dcErr && !tgErr) {
      const onlyDcTarget = { ...target, tgChatId: '' };
      pushEvent('warning', `⚠️ TG terkirim, DC Webhook gagal di <b>#${escapeHtmlMin(message.channel?.name || message.channelId)}</b> — masuk antrean retry`);
      forwardQueue.addFailed(
        () => doForward(message, onlyDcTarget, tgManager, config, rateLimiter),
        makeLabel(message, 'DC')
      );
    } else if (tgErr && !dcErr) {
      const onlyTgTarget = { ...target, dcWebhookUrl: null };
      pushEvent('warning', `⚠️ DC Webhook terkirim, TG gagal di <b>#${escapeHtmlMin(message.channel?.name || message.channelId)}</b> — masuk antrean retry`);
      forwardQueue.addFailed(
        () => doForward(message, onlyTgTarget, tgManager, config, rateLimiter),
        makeLabel(message, botKey)
      );
    }
  }

  return tgMsgId || dcMsgIdOut;
}

// ─── Mini HTML escape untuk log string ───────────────────────────────────────
function escapeHtmlMin(str) {
  return String(str || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ─── Handler: Pesan Baru ──────────────────────────────────────────────────────
async function handleNewMessage(message, channelMap, tgManager, config, rateLimiter) {
  const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
  const target = channelMap.get(targetChannelId);
  if (!target) return;

  // Fetch partial message lebih dulu agar client yang gagal fetch tidak mengunci akun lain
  if (message.partial) {
    try { message = await message.fetch(); } catch { return; }
  }

  // ① Anti-duplicate (multi-akun & persisten)
  if (duplicateGuard.isDuplicate(message.id) || !messageStore.lock(message.id)) {
    logger.info('Duplikat dilewati', `msgId: ${message.id}`);
    return;
  }

  // Unwrap fitur Forwarded Message bawaan Discord (messageSnapshots)
  message = unwrapMessageSnapshot(message);

  // Skip bot jika tidak diforward
  if (message.author?.bot && !config.forwardBotMessages) return;

  // ② GODMODE LAYER 1 — Rate Limiter (Anti Flood)
  // Jika user kirim > X gambar/pesan dalam Y detik → FLOOD BAN
  if (message.author?.id && !message.author?.bot) {
    const mediaCount = message.attachments?.size || 0;
    if (mediaCount > 0) {
      const { flooded, count, max } = userRateLimiter.recordAndCheck(message.author.id, mediaCount);
      if (flooded) {
        await handleSpamDetected(
          message,
          `Flood spam: ${count} gambar dalam ${userRateLimiter.WINDOW_MS / 1000}s (maks: ${max})`,
          tgManager,
          true
        );
        return;
      }
    }
  }

  // ③ GODMODE LAYER 2 — Filter Standar (mute/block/blacklist/whitelist)
  const { filtered, reason } = shouldFilter(message, config);
  if (filtered) {
    logger.info(`Dilewati: ${reason}`, `#${message.channel?.name}`);
    // Jika blacklist → hapus + block + alert
    if (reason.startsWith('kata blacklist:')) {
      const autoDel = process.env.AUTO_DELETE_BLACKLIST !== 'false';
      await handleSpamDetected(message, reason, tgManager, { autoDelete: autoDel });
    }
    return;
  }

  // ④ GODMODE LAYER 3 — Regex Pattern Detection (teks + embed)
  {

    let fullText = (message.content || '');
    if (message.embeds?.length > 0) {
      for (const embed of message.embeds) {
        fullText += ' ' + (embed.title || '') + ' ' + (embed.description || '');
        if (embed.fields) fullText += embed.fields.map(f => f.name + ' ' + f.value).join(' ');
        if (embed.footer) fullText += ' ' + (embed.footer.text || '');
        if (embed.author) fullText += ' ' + (embed.author.name || '');
      }
    }
    const regexResult = spamPattern.detect(fullText);
    if (regexResult.detected) {
      await handleSpamDetected(
        message,
        `Pola spam: ${regexResult.label} ("${(regexResult.match || '').substring(0, 40)}")`,
        tgManager,
        { autoDelete: regexResult.autoDelete }
      );
      return;
    }
  }

  // ⑤ GODMODE LAYER 4 — OCR Scan Gambar (Blacklist + Hash + Regex)
  /* --- FITUR DIMATIKAN SEMENTARA SESUAI PERMINTAAN (AGAR BISA FORWARD GAMBAR) ---
  if (message.attachments?.size > 0) {
    const ocrScanner = require('../utils/ocrScanner');
    for (const attachment of message.attachments.values()) {
      const spamResult = await ocrScanner.isSpamImage(attachment, config.blacklistWords);
      if (spamResult) {
        const spamReason = typeof spamResult === 'string' ? spamResult : spamResult.reason;
        const autoDel = typeof spamResult === 'string' ? true : spamResult.autoDelete;

        await handleSpamDetected(
          message,
          `Spam gambar: "${spamReason}"`,
          tgManager,
          { autoDelete: autoDel }
        );
        return; // <--- INI YANG MEMBUAT GAMBAR GAGAL DITERUSKAN
      }
    }
  }
  ------------------------------------------------------------------------------- */

  // ③ Partial word filter — hanya hapus kata terlarang, pesan tetap diteruskan
  message = applyWordFilter(message);

  // Jika setelah filter konten menjadi kosong dan tidak ada media/embed/sticker, lewati
  if (!message.content && !(message.attachments?.size > 0) && !(message.embeds?.length > 0) && !(message.stickers?.size > 0)) {
    logger.info('Pesan kosong setelah word filter, dilewati', `#${message.channel?.name}`);
    return;
  }

  const authorName  = message.member?.displayName || message.author?.username || 'Unknown';
  const channelName = message.channel?.name || message.channelId;
  const { botKey, tgThreadId, tgChatId, dcWebhookUrl } = target;
  const hasMedia = (message.attachments?.size || 0) > 0;
  const destLabel = (tgChatId && dcWebhookUrl)
    ? `TG Bot#${botKey} + DC`
    : (dcWebhookUrl ? 'DC Webhook' : `TG Bot#${botKey}`);

  logger.forward(
    `${authorName} → ${destLabel}`,
    `#${channelName} | media: ${message.attachments?.size || 0}${tgThreadId ? ' | topic' : ''}`
  );

  // ── Forward Delay (per-channel / per-category) ────────────────────────────
  const effectiveDelay = channelStore.getEffectiveDelay(targetChannelId);
  if (effectiveDelay > 0) {
    logger.info(`⏳ Delay ${effectiveDelay}ms sebelum forward`, `#${channelName}`);
    pushEvent('info', `⏳ Delay ${(effectiveDelay/1000).toFixed(1)}s — ${escapeHtmlMin(channelName)}`);
    await new Promise(r => setTimeout(r, effectiveDelay));
  }

  try {
    const outId = await doForward(message, target, tgManager, config, rateLimiter);
    logger.success(`Diteruskan → ${destLabel}`, `msgId: ${outId}`);
    // Push ke SSE live log
    if (hasMedia) {
      pushEvent('media', `🖼️ Media sent: <b>#${channelName}</b> → ${destLabel}`);
    } else {
      const preview = (message.content || message.embeds?.[0]?.title || '').substring(0, 60).replace(/</g,'&lt;');
      pushEvent('success', `🟢 Forwarded: "${preview}" → <b>#${channelName}</b> (${destLabel})`);
    }
  } catch (err) { // MULTI_TOKEN_FALLBACK
    const errMsg = err?.message || String(err);
    logger.error('Gagal meneruskan pesan (akun pertama)', errMsg);
    stats.recordFailed();

    // ── Multi-token fallback: coba akun lain yang bisa akses channel ini ──────
    // Cek apakah error karena masalah koneksi/akun (bukan konten)
    const isAccountError = /missing access|401|403|unknown|not found|connect/i.test(errMsg);
    let fallbackSuccess = false;

    if (isAccountError) {
      try {
        const allClients = discordRegistry.getClients();
        // Filter: hanya client yang BUKAN pengirim asli message ini
        const otherClients = allClients.filter(c => c !== message.client);
        
        for (const altClient of otherClients) {
          // Cek apakah client ini bisa lihat channel sumber
          const srcCh = altClient.channels?.cache?.get(message.channelId);
          if (!srcCh) continue; // client ini tidak bisa akses channel sumber
          
          logger.info(`🔄 Mencoba fallback dengan akun lain...`, `#${channelName}`);
          pushEvent('info', `🔄 Fallback akun lain untuk #${escapeHtmlMin(channelName)}`);
          
          try {
            // Clone message dari perspektif client alternatif (channel sudah ada di cache)
            const tgMsgId = await doForward(message, target, tgManager, config, rateLimiter);
            logger.success(`✅ Fallback berhasil via akun lain`, `msgId: ${tgMsgId}`);
            pushEvent('success', `✅ Fallback OK: #${escapeHtmlMin(channelName)}`);
            fallbackSuccess = true;
            break;
          } catch (fallbackErr) {
            logger.warn(`Fallback akun lain juga gagal`, fallbackErr?.message?.substring(0,60));
          }
        }
      } catch (fbErr) {
        logger.warn('Error saat coba fallback', fbErr?.message?.substring(0,60));
      }
    }

    if (!fallbackSuccess) {
      pushEvent('error', `🔴 Failed: <b>#${channelName}</b> — ${errMsg.substring(0,80)}`);
      // ③ Masukkan ke DLQ untuk retry otomatis
      const label = makeLabel(message, botKey);
      const msgSnapshot = message;
      const tgtSnapshot = { ...target };
      forwardQueue.addFailed(
        () => doForward(msgSnapshot, tgtSnapshot, tgManager, config, rateLimiter),
        label
      );
    }
  }
}

// ─── Handler: Pesan Dihapus ───────────────────────────────────────────────────
async function handleDeletedMessage(message, tgManager) {
  const stored = messageStore.get(message.id);
  if (!stored) return;

  const { tgChatId, tgMsgId, botKey, dcWebhookUrl, dcMsgId } = stored;

  if (tgChatId && tgMsgId) {
    const tgBot = tgManager.get(botKey);
    if (tgBot) {
      try {
        await tgBot.deleteMessage(tgChatId, tgMsgId);
        logger.info('🗑️  Delete sync OK', `tgMsgId: ${tgMsgId}`);
      } catch (err) {
        logger.warn('Gagal hapus pesan TG', err.message?.substring(0, 80));
      }
    }
  }

  if (dcWebhookUrl && dcMsgId) {
    try {
      const delTargetId = getTargetChannelId(message.channel) || message.channelId;
      const delThreadId = channelStore.find(delTargetId)?.dcThreadId || null;
      const delBase = String(dcWebhookUrl).split('?')[0];
      const delUrl = delThreadId
        ? `${delBase}/messages/${dcMsgId}?thread_id=${encodeURIComponent(delThreadId)}`
        : `${delBase}/messages/${dcMsgId}`;
      await axios.delete(delUrl, { timeout: 15000 });
      logger.info('🗑️  DC Delete sync OK', `dcMsgId: ${dcMsgId}`);
    } catch(err) {
      if (err.response?.status === 404 || err.response?.data?.code === 10008) {
        logger.info('🗑️  DC message already deleted / not found (404)');
      } else {
        logger.warn('Gagal hapus pesan DC', err.message?.substring(0, 80));
      }
    }
  }

  messageStore.delete(message.id);
}

// ─── Handler: Pesan Diedit ────────────────────────────────────────────────────
async function handleEditedMessage(oldMessage, newMessage, channelMap, tgManager, config, rateLimiter) {
  if (!config.forwardEdits) return;
  const oldEmbeds = JSON.stringify(oldMessage.embeds || []);
  const newEmbeds = JSON.stringify(newMessage.embeds || []);
  if (oldMessage.content === newMessage.content && oldEmbeds === newEmbeds) return;

  let message = newMessage;
  if (message.partial) {
    try { message = await message.fetch(); } catch { return; }
  }
  message = unwrapMessageSnapshot(message);

  if (blockedUsersStore.has(message.author?.id)) return;

  const stored = messageStore.get(message.id);

  if (stored) {
    const { tgChatId, tgMsgId, botKey, type, dcWebhookUrl, dcMsgId } = stored;
    
    let editedTg = false;
    if (tgChatId && tgMsgId) {
      const tgBot = tgManager.get(botKey);
      if (tgBot) {
        try {
          const newText = formatEditedMessage(message, config);

          if (type === 'media') {
            await tgBot.editMessageCaption(newText, {
              chat_id: tgChatId, message_id: tgMsgId, parse_mode: 'MarkdownV2',
            }).catch(() =>
              rateLimiter.add(() => safeSendMessage(tgBot, tgChatId, newText))
            );
          } else {
            await rateLimiter.add(() => safeEditMessage(tgBot, tgChatId, tgMsgId, newText));
          }

          stats.recordEdit();
          logger.info('✏️  Edit sync OK', `tgMsgId: ${tgMsgId}`);
          editedTg = true;
        } catch (err) {
          logger.warn('Edit sync gagal, kirim baru', err.message?.substring(0, 60));
        }
      }
    }

    if (dcWebhookUrl && dcMsgId) {
      try {
        let editContent = message.content ? message.content.trim() : null;
        if (editContent) {
          editContent = await translateDcToDcMentions(message.client, editContent, message.guild, dcWebhookUrl);
          if (editContent.length > 2000) editContent = editContent.substring(0, 1997) + '...';
        }
        const payload = { content: editContent };
        if (message.embeds?.length > 0) {
          payload.embeds = extractValidDiscordEmbeds(message.embeds, Boolean(editContent));
        } else {
          payload.embeds = [];
        }

        const editTargetId = getTargetChannelId(message.channel) || message.channelId;
        const editTarget = channelMap.get(editTargetId);
        const patchUrl = editTarget?.dcThreadId
          ? `${dcWebhookUrl.split('?')[0]}/messages/${dcMsgId}?thread_id=${encodeURIComponent(editTarget.dcThreadId)}`
          : `${dcWebhookUrl.split('?')[0]}/messages/${dcMsgId}`;

        await axios.patch(patchUrl, payload, { timeout: 20000 });
        logger.info('✏️  DC Edit sync OK', `dcMsgId: ${dcMsgId}`);
        if (!editedTg) return; // Prevent fallthrough if TG edit didn't happen but DC did
      } catch (err) {
        if (err.response?.status === 404 || err.response?.data?.code === 10008) {
          logger.info('✏️  DC message not found to edit (already deleted)');
        } else {
          logger.error('Gagal edit pesan DC', err.message?.substring(0, 80));
        }
      }
    }
    
    if (editedTg || (dcWebhookUrl && dcMsgId)) return;
  }

  // Fallback: kirim pesan edit sebagai pesan baru (termasuk jika pesan awal hanya placeholder kosong atau gagal terkirim)
  const targetChannelId = getTargetChannelId(message.channel) || message.channelId;
  const target = channelMap.get(targetChannelId);
  if (!target) return;

  const { tgChatId, botKey, dcWebhookUrl } = target;
  if (!tgChatId && !dcWebhookUrl) return;
  if (!dcWebhookUrl && tgChatId && !tgManager.get(botKey)) return;

  const { filtered } = shouldFilter(message, config);
  if (filtered) return;

  try {
    if (dcWebhookUrl) {
      await doForward(message, target, tgManager, config, rateLimiter);
      logger.info('✏️  Edit diteruskan (baru)', `#${message.channel?.name}`);
    } else {
      const text = formatEditedMessage(message, config);
      const tgBot = tgManager.get(botKey);
      await rateLimiter.add(() => safeSendMessage(tgBot, tgChatId, text));
      stats.recordEdit();
      logger.info('✏️  Edit diteruskan (baru)', `#${message.channel?.name}`);
    }
  } catch (err) {
    logger.error('Gagal forward edit', err.message);
  }
}

// ─── Handler: Reaction Discord ─────────────────────────────────────────────────────────
async function handleReaction(reaction, user, tgManager) {
  if (reaction.partial) {
    try { reaction = await reaction.fetch(); } catch { return; }
  }
  if (reaction.message.partial) {
    try { await reaction.message.fetch(); } catch { return; }
  }

  const stored = messageStore.get(reaction.message.id);
  if (!stored) return;

  const targetChannelId = getTargetChannelId(reaction.message.channel) || reaction.message.channelId;
  if (mutedChannels.isMuted(targetChannelId)) return;

  const { tgChatId, tgMsgId, botKey } = stored;
  const tgBot = tgManager.get(botKey);
  if (!tgBot) return;

  const emoji    = reaction.emoji.name || reaction.emoji.id || '?';
  const count    = reaction.count || 1;
  const username = user?.username || 'Someone';
  const countStr = count > 1 ? ` x${count}` : '';
  const text     = `${emoji}${countStr} — _${username}_`;

  try {
    await tgBot.sendMessage(tgChatId, text, {
      reply_to_message_id: tgMsgId,
      disable_notification: true,
    });
    logger.info(`Reaction forwarded: ${emoji} dari ${username}`);
  } catch {
    // Reaction tidak krusial, gagal diam saja
  }
}

// ─── Register semua event ─────────────────────────────────────────────────────
function registerHandlers(discordClient, tgManager, channelMap, config, rateLimiter) {
  discordClient.on('messageCreate', (msg) => {
    handleNewMessage(msg, channelMap, tgManager, config, rateLimiter)
      .catch(err => logger.error('Error messageCreate', err.message));
  });

  discordClient.on('messageDelete', (msg) => {
    handleDeletedMessage(msg, tgManager)
      .catch(err => logger.error('Error messageDelete', err.message));
  });

  discordClient.on('messageUpdate', (old, nw) => {
    handleEditedMessage(old, nw, channelMap, tgManager, config, rateLimiter)
      .catch(err => logger.error('Error messageUpdate', err.message));
  });

  if (process.env.FORWARD_REACTIONS === 'true') {
    discordClient.on('messageReactionAdd', (reaction, user) => {
      handleReaction(reaction, user, tgManager)
        .catch(err => logger.error('Error messageReactionAdd', err.message));
    });
    logger.info('Reaction forwarding aktif (FORWARD_REACTIONS=true)');
  }

  logger.success('Event handlers Discord terdaftar (create / delete / update / reaction)');
}

module.exports = {
  registerHandlers,
  handleNewMessage,
  handleDeletedMessage,
  handleEditedMessage,
  handleReaction,
  formatReplyQuote,
  stripDiscordInvites,
  translateDcToDcMentions,
  getTargetChannelId,
};
