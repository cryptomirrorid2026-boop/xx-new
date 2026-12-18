// ============================================================
//   HANDLERS / TGTODISCORDHANDLER.JS  v2 — Userbot Edition
//   Core logic: Forward pesan Telegram → Discord Webhook
//
//   MENGGUNAKAN: Telegram User Account (MTProto via GramJS)
//   BUKAN: Telegram Bot API
//   → Bisa monitor grup/channel apapun yang akun user ikuti
//   → Nama, avatar, forward info persis asli dari Telegram
//
//   FITUR:
//     - Text, Photo, Video, Audio, Document, Sticker, Voice, GIF
//     - Nama & avatar pengirim ASLI (via username Discord webhook)
//     - Avatar asli dari profil Telegram (di-download via userbot)
//     - Edit sync (TG edited_message → PATCH Discord webhook msg)
//     - Pseudo-delete: hapus di TG → edit Discord jadi ~~[DIHAPUS]~~
//     - Anti-duplikat (per message ID)
//     - Mute channel support
//     - Blacklist / Whitelist kata
//     - Support banyak akun TG (TG_USER_SESSIONS=session1,session2)
// ============================================================

'use strict';

const { TelegramClient, utils: tgUtils } = require('telegram');
const { NewMessage, Raw } = require('telegram/events');
const { EditedMessage }    = require('telegram/events/EditedMessage');
const { DeletedMessage }   = require('telegram/events/DeletedMessage');
const { StringSession }    = require('telegram/sessions');
const { Api }              = require('telegram');
const { UpdateConnectionState } = require('telegram/network');
const bigInt               = require('big-integer');
const axios                = require('axios');
const FormData             = require('form-data');
const path                 = require('path');
const fs                   = require('fs');

const logger            = require('../utils/logger');
const stats             = require('../utils/stats');
const tg2dcStore        = require('../utils/tgToDiscordStore');
const tg2dcMsgStore     = require('../utils/tgToDiscordMessageStore');
const mutedChannels     = require('../utils/mutedChannels');
const mappingStore      = require('../utils/mappingStore');
const tgUserbotRegistry = require('../utils/tgUserbotRegistry');
const discordRegistry   = require('../utils/discordRegistry');
const forwardQueue      = require('../utils/forwardQueue');

let _pushEventFn = null;

function setPushEventFn(fn) {
  _pushEventFn = typeof fn === 'function' ? fn : null;
}

function _emitEvent(type, message) {
  if (_pushEventFn) {
    try { _pushEventFn(type, message); } catch (_) {}
  }
}

function _emitStatusUpdate() {
  const rawSessions = process.env.TG_USER_SESSIONS || process.env.TG_USER_SESSION || '';
  _emitEvent('tg_userbot_status_updated', tgUserbotRegistry.getSummary(rawSessions));
}

// ─── Cache avatar (chatId → Buffer base64 PNG) ──────────────────────────────
// Menghindari re-download avatar setiap pesan
const avatarCache = new Map();

// Global Discord Client reference for dynamic role search
let _discordClient = null;

// ─── Cache webhook info (Webhook URL → info) ─────────────────────
const webhookCache = new Map();

async function getDiscordWebhookInfo(webhookUrl) {
  if (webhookCache.has(webhookUrl)) return webhookCache.get(webhookUrl);
  try {
    const res = await axios.get(webhookUrl, { timeout: 10_000 });
    if (res.data && res.data.channel_id) {
      const info = { channel_id: res.data.channel_id, guild_id: res.data.guild_id };
      webhookCache.set(webhookUrl, info);
      return info;
    }
  } catch (err) {
    logger.warn('Gagal fetch webhook info', err.message?.substring(0, 80));
  }
  return null;
}

async function resolveDynamicRole(guildId, roleName) {
  if (!guildId) return null;
  const guild = discordRegistry.findGuild(guildId) || _discordClient?.guilds?.cache?.get(guildId) || null;
  if (!guild) return null;
  
  let role = guild.roles.cache.find(r => r.name.toLowerCase() === roleName.toLowerCase());
  if (role) return role.id;
  
  // Throttle: fetch roles via REST maksimal 1x per 10 menit per guild (proteksi akun user)
  global.__tg2dcRoleFetch = global.__tg2dcRoleFetch || new Map();
  const lastFetch = global.__tg2dcRoleFetch.get(guildId) || 0;
  if (Date.now() - lastFetch < 10 * 60 * 1000) return null;
  global.__tg2dcRoleFetch.set(guildId, Date.now());

  try {
    const roles = await guild.roles.fetch();
    role = roles.find(r => r.name.toLowerCase() === roleName.toLowerCase());
    return role ? role.id : null;
  } catch {
    return null;
  }
}

// ─── Helper: Dapatkan Public URL dari tunnel atau env ────────────────────────
function getPublicUrl() {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/$/, '');
  }
  try {
    const tunnelPath = path.join(__dirname, '..', 'data', 'tunnel.json');
    if (fs.existsSync(tunnelPath)) {
      const data = JSON.parse(fs.readFileSync(tunnelPath, 'utf8'));
      if (data?.cloudflare && data?.cfStatus === 'online') {
        return data.cloudflare.replace(/\/$/, '');
      }
      if (data && data.url) {
        return data.url.replace(/\/$/, '');
      }
    }
  } catch (err) {
    // Abaikan
  }
  return null;
}

// Discord menolak username webhook dengan kata terlarang atau panjang < 2 karakter
function sanitizeWebhookUsername(name) {
  let n = String(name || 'Telegram Mirror')
    .replace(/discord/gi, 'dіscord')
    .replace(/clyde/gi, 'clydе')
    .replace(/```/g, '')
    .trim();
  if (!n) n = 'Telegram Mirror';
  if (n.length < 2) n = `${n} •`;
  return n.substring(0, 80);
}

// Pecah teks > 1950 karakter agar tidak ditolak limit 2000 karakter Discord Webhook
function splitDiscordText(text, maxLen = 1950) {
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

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

// ─── Anti-duplikat menggunakan duplicateGuard global ─────────────────────────
const tgDuplicateGuard = new (require('../utils/duplicateGuard').DuplicateGuard)(60000); // 60s TTL

// ─── Konversi entities Telegram (formatting) ke Discord Markdown ─────────────
function convertEntities(text, entities) {
  if (!text || !entities || entities.length === 0) return escapeForDiscord(text);

  // Telegram MTProto entity offset & length menggunakan indeks UTF-16 code units (sama dengan text.length)
  const len = text.length;
  const sorted = [...entities].sort((a, b) => a.offset - b.offset);
  const tags = Array.from({ length: len }, () => ({ open: [], close: [] }));

  for (const entity of sorted) {
    const start = Math.max(0, Number(entity.offset) || 0);
    const length = Number(entity.length) || 0;
    const end = Math.min(len, start + length);
    if (length <= 0 || start >= len || end <= start) continue;

    let openTag  = '';
    let closeTag = '';

    if (entity.className === 'MessageEntityBold') {
      openTag = '**'; closeTag = '**';
    } else if (entity.className === 'MessageEntityItalic') {
      openTag = '*'; closeTag = '*';
    } else if (entity.className === 'MessageEntityCode') {
      openTag = '`'; closeTag = '`';
    } else if (entity.className === 'MessageEntityPre') {
      openTag = '```\n'; closeTag = '\n```';
    } else if (entity.className === 'MessageEntityStrike') {
      openTag = '~~'; closeTag = '~~';
    } else if (entity.className === 'MessageEntitySpoiler') {
      openTag = '||'; closeTag = '||';
    } else if (entity.className === 'MessageEntityUrl') {
      // URL: biarkan apa adanya
    } else if (entity.className === 'MessageEntityTextUrl' && entity.url) {
      openTag  = '[';
      closeTag = `](${entity.url})`;
    } else if (entity.className === 'MessageEntityUnderline') {
      openTag = '__'; closeTag = '__';
    }

    if (openTag) {
      tags[start].open.push(openTag);
      tags[end - 1].close.unshift(closeTag);
    }
  }

  let out = '';
  for (let ci = 0; ci < len; ci++) {
    if (tags[ci].open.length) out += tags[ci].open.join('');
    const ch = text[ci];
    out += ch === '\\' ? '\\\\' : ch;
    if (tags[ci].close.length) out += tags[ci].close.join('');
  }

  return out;
}

function escapeForDiscord(text) {
  if (!text) return '';
  // Minimal escaping untuk Discord — jangan escape terlalu banyak
  return text;
}

// ─── Pastikan entity sender & chat termuat di message GramJS ──────────────────
async function ensureMessageEntities(message) {
  if (!message) return;
  if (!message.sender && typeof message.getSender === 'function') {
    try { await message.getSender(); } catch (_) {}
  }
  if (!message.chat && typeof message.getChat === 'function') {
    try { await message.getChat(); } catch (_) {}
  }
}

// ─── Ambil nama tampilan pengirim ─────────────────────────────────────────────
function getSenderName(message) {
  const sender = message.sender;
  if (!sender) {
    // Anonymous channel post
    const chat = message.chat;
    if (chat) return chat.title || chat.username || 'Telegram Channel';
    return 'Telegram User';
  }

  if (sender.className === 'User') {
    const parts = [sender.firstName, sender.lastName].filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : (sender.username || `User_${sender.id}`);
  }

  if (sender.className === 'Channel' || sender.className === 'Chat') {
    return sender.title || sender.username || 'Telegram Channel';
  }

  return 'Telegram User';
}

// ─── Download avatar profil via GramJS (dengan cache) ────────────────────────
async function getSenderAvatarUrl(client, message) {
  try {
    const sender = message.sender || message.chat;
    if (!sender) return getFallbackAvatar(getSenderName(message));

    const senderId = String(sender.id);
    if (avatarCache.has(senderId)) return avatarCache.get(senderId);

    // Ngrok free tier menampilkan halaman interstitial HTML tanpa custom header sehingga gambar gagal dimuat Discord
    const publicBaseUrl = getPublicUrl();
    const isUsablePublicUrl = publicBaseUrl && !/ngrok-free\.dev|ngrok\.io/i.test(publicBaseUrl);

    if (isUsablePublicUrl) {
      const photoBuffer = await client.downloadProfilePhoto(sender, { isBig: false });
      if (photoBuffer && photoBuffer.length > 0) {
        const tmpDir = path.join(__dirname, '..', 'data', 'avatars');
        if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

        const avatarPath = path.join(tmpDir, `${senderId}.jpg`);
        fs.writeFileSync(avatarPath, photoBuffer);

        const avatarUrl = `${publicBaseUrl}/avatars/${senderId}.jpg`;
        avatarCache.set(senderId, avatarUrl);
        return avatarUrl;
      }
    }

    const fallback = getFallbackAvatar(getSenderName(message));
    avatarCache.set(senderId, fallback);
    return fallback;
  } catch (err) {
    // Gagal download avatar → pakai fallback
  }

  return getFallbackAvatar(getSenderName(message));
}

function getFallbackAvatar(name) {
  return `https://api.dicebear.com/7.x/initials/png?seed=${encodeURIComponent(name)}&size=64`;
}

// ─── Download media dari pesan TG ────────────────────────────────────────────
async function downloadMedia(client, message) {
  try {
    const buffer = await client.downloadMedia(message, {
      progressCallback: () => {},
    });
    if (!buffer) return null;

    // Tentukan nama file & content type
    let fileName    = 'file';
    let contentType = 'application/octet-stream';

    const media = message.media;
    if (media?.className === 'MessageMediaPhoto') {
      fileName = 'photo.jpg'; contentType = 'image/jpeg';
    } else if (media?.className === 'MessageMediaDocument') {
      const doc  = media.document;
      const fnAttr = doc.attributes?.find(a => a.className === 'DocumentAttributeFilename');
      const vidAttr = doc.attributes?.find(a => a.className === 'DocumentAttributeVideo');
      const audAttr = doc.attributes?.find(a => a.className === 'DocumentAttributeAudio');
      const stkAttr = doc.attributes?.find(a => a.className === 'DocumentAttributeSticker');
      const animAttr = doc.attributes?.find(a => a.className === 'DocumentAttributeAnimated');

      if (stkAttr) {
        fileName = 'sticker.webp'; contentType = 'image/webp';
      } else if (animAttr) {
        fileName = fnAttr?.fileName || 'animation.gif';
        contentType = doc.mimeType || 'image/gif';
      } else if (vidAttr) {
        fileName = fnAttr?.fileName || 'video.mp4';
        contentType = doc.mimeType || 'video/mp4';
      } else if (audAttr) {
        if (audAttr.voice) {
          fileName = 'voice.ogg'; contentType = 'audio/ogg';
        } else {
          fileName = fnAttr?.fileName || 'audio.mp3';
          contentType = doc.mimeType || 'audio/mpeg';
        }
      } else {
        fileName = fnAttr?.fileName || 'document';
        contentType = doc.mimeType || 'application/octet-stream';
      }
    }

    return { buffer, fileName, contentType };
  } catch (err) {
    logger.warn('TG→DC: Gagal download media', err.message?.substring(0, 80));
    return null;
  }
}

// ─── Kirim ke Discord Webhook (dengan auto-retry 429 & rebuild FormData) ─────
async function sendToDiscordWebhook(webhookUrl, payload, fileAttachment = null) {
  const cleanUrl = String(webhookUrl || '').trim();
  const urlWithWait = cleanUrl.includes('?')
    ? `${cleanUrl}&wait=true`
    : `${cleanUrl}?wait=true`;

  let currentPayload = { ...payload };
  if (currentPayload.username) {
    currentPayload.username = sanitizeWebhookUsername(currentPayload.username);
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      let res;
      if (fileAttachment && fileAttachment.buffer) {
        // Bangun FormData baru di tiap percobaan (stream tidak bisa dipakai ulang)
        const fd = new FormData();
        fd.append('file0', fileAttachment.buffer, {
          filename:    fileAttachment.fileName || 'file',
          contentType: fileAttachment.contentType || 'application/octet-stream',
        });
        fd.append('payload_json', JSON.stringify(currentPayload));
        res = await axios.post(urlWithWait, fd, {
          headers: fd.getHeaders(),
          timeout: 120_000,
          maxContentLength: Infinity,
          maxBodyLength: Infinity,
        });
      } else {
        res = await axios.post(urlWithWait, currentPayload, {
          headers: { 'Content-Type': 'application/json' },
          timeout: 30_000,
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
        logger.warn(`TG→DC: Discord Webhook rate-limit (429), tunggu ${waitMs}ms...`);
        await sleep(waitMs);
        continue;
      }
      if (status >= 500 && attempt < 2) {
        await sleep(1500);
        continue;
      }
      // Jika gagal 400 karena avatar_url ditolak Discord, coba sekali tanpa avatar_url
      if (status === 400 && currentPayload.avatar_url) {
        delete currentPayload.avatar_url;
        continue;
      }
      const errData = err.response?.data ? JSON.stringify(err.response.data) : err.message;
      throw new Error(`DC Webhook error (HTTP ${status || '?'}): ${errData?.substring(0, 160)}`);
    }
  }

  const errData = lastErr?.response?.data ? JSON.stringify(lastErr.response.data) : lastErr?.message;
  throw new Error(`DC Webhook error: ${errData?.substring(0, 160)}`);
}

// ─── Edit pesan di Discord Webhook ───────────────────────────────────────────
async function editDiscordWebhookMessage(webhookUrl, dcMsgId, payload) {
  try {
    await axios.patch(`${webhookUrl}/messages/${dcMsgId}`, payload, {
      headers: { 'Content-Type': 'application/json' },
      timeout: 15_000,
    });
    return true;
  } catch (err) {
    logger.warn(`TG→DC: Gagal edit DC webhook msg ${dcMsgId}`, err.message?.substring(0, 80));
    return false;
  }
}

// ─── Filter kata ──────────────────────────────────────────────────────────────
function passesWordFilter(text, config) {
  const content = (text || '').toLowerCase();

  if (config.blacklistWords?.length > 0) {
    for (const w of config.blacklistWords) {
      if (content.includes(w.toLowerCase())) return false;
    }
  }

  if (config.whitelistWords?.length > 0) {
    const hasWord = config.whitelistWords.some(w => content.includes(w.toLowerCase()));
    if (!hasWord && text) return false;
  }

  return true;
}

// ─── Translator Mentions & Roles ─────────────────────────────────────────────
async function translateMentions(text, targetGuildId) {
  if (!text) return text;
  
  const regex = /([@#])([a-zA-Z0-9_-]+)/g;
  let matches = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    matches.push({ full: match[0], prefix: match[1], keyword: match[2], index: match.index });
  }

  if (matches.length === 0) return text;

  for (let i = matches.length - 1; i >= 0; i--) {
    const { full, prefix, keyword, index } = matches[i];
    let dcId = null;

    if (prefix === '@') {
      dcId = mappingStore.getMention(full) || mappingStore.getMention(keyword);
      if (dcId) {
        text = text.slice(0, index) + `<@${dcId}>` + text.slice(index + full.length);
        continue;
      }
      
      dcId = mappingStore.getRole(full) || mappingStore.getRole(keyword) || await resolveDynamicRole(targetGuildId, keyword);
      if (dcId) {
        text = text.slice(0, index) + `<@&${dcId}>` + text.slice(index + full.length);
        continue;
      }
    } else if (prefix === '#') {
      dcId = mappingStore.getRole(full) || mappingStore.getRole(keyword) || await resolveDynamicRole(targetGuildId, keyword);
      if (dcId) {
        text = text.slice(0, index) + `<@&${dcId}>` + text.slice(index + full.length);
        continue;
      }
    }
  }

  return text;
}

// ─── Ambil teks pesan (dengan entity formatting) ──────────────────────────────
async function getMessageText(message, targetGuildId) {
  const raw = message.message || '';
  if (!raw) return '';
  // Konversi entities TG → Discord markdown
  return await translateMentions(convertEntities(raw, message.entities), targetGuildId);
}

// ─── Ambil chat ID dari event GramJS ─────────────────────────────────────────
function getChatId(message) {
  // GramJS: peerId bisa PeerChannel, PeerChat, PeerUser
  const peer = message.peerId;
  if (!peer) return null;

  try {
    return String(tgUtils.getPeerId(peer));
  } catch {
    if (peer.className === 'PeerChannel') return `-100${peer.channelId}`;
    if (peer.className === 'PeerChat')    return `-${peer.chatId}`;
    if (peer.className === 'PeerUser')    return String(peer.userId);
    return null;
  }
}

// Alternatif: ambil dari chatId property GramJS (lebih andal)
function resolveChatId(message) {
  // GramJS message.chatId sudah berupa BigInt dengan format benar
  if (message.chatId !== undefined && message.chatId !== null) {
    return String(message.chatId);
  }
  return getChatId(message);
}

// ─── Ambil Topic / Thread ID & status Forum dari pesan Telegram ──────────────
function resolveTgThreadContext(message, chatId = '') {
  const bareId = tg2dcStore.extractBareTgId
    ? tg2dcStore.extractBareTgId(chatId)
    : String(chatId || '').replace(/^-100|^-/, '');

  const knownChat = bareId ? _resolvedChatEntities.get(bareId) : null;
  const isKnownForum = Boolean(message?.chat?.forum || knownChat?.isForum);
  const isKnownNonForum = Boolean(
    (message?.chat && !message.chat.forum) ||
    (knownChat && !knownChat.isForum)
  );

  // Grup biasa / Broadcast channel TIDAK punya Forum Topic (replyTo hanya balasan chat biasa)
  if (isKnownNonForum) {
    return { threadId: null, isNonForum: true };
  }

  const r = message?.replyTo;
  if (!r) return { threadId: null, isNonForum: false };

  // 1. replyToTopId selalu menunjuk ke ID Topic utama (termasuk pada nested reply / quote)
  if (r.replyToTopId) {
    return { threadId: String(r.replyToTopId), isNonForum: false };
  }

  if (r.replyToMsgId) {
    const candidate = String(r.replyToMsgId);
    const knownTopics = bareId ? _knownForumTopics.get(bareId) : null;

    // 2. Jika daftar Topic Forum sudah di-cache dari GetForumTopics, pastikan ID ini memang Topic ID asli
    if (knownTopics && knownTopics.size > 0) {
      if (knownTopics.has(candidate) || (chatId && tg2dcStore.hasThreadMapping(chatId, candidate))) {
        return { threadId: candidate, isNonForum: false };
      }
      // Jika bukan Topic ID (berarti user me-reply pesan biasa di dalam General Topic #1)
      return { threadId: null, isNonForum: false };
    }

    // 3. Fallback jika flag forumTopic aktif atau cocok dengan Topic ID di mapping
    if (r.forumTopic || isKnownForum || (chatId && tg2dcStore.hasThreadMapping(chatId, candidate))) {
      return { threadId: candidate, isNonForum: false };
    }
  }

  return { threadId: null, isNonForum: false };
}

function getTgThreadId(message, chatId = '') {
  return resolveTgThreadContext(message, chatId).threadId;
}

// Format Poll Telegram menjadi teks rapi di Discord
function formatPollText(message) {
  const poll = message?.media?.poll;
  if (!poll) return '';
  const question = poll.question?.text || poll.question || 'Poll';
  const answers = Array.isArray(poll.answers)
    ? poll.answers.map((a, idx) => `${idx + 1}. ${a.text?.text || a.text || ''}`).join('\n')
    : '';
  return `📊 **POLL: ${question}**${answers ? `\n${answers}` : ''}`;
}

// ─── Proses & Forward Pesan Baru ─────────────────────────────────────────────
async function processNewMessage(event, client, config) {
  const message = event.message;
  if (!message) return;

  // Abaikan pesan service murni (join/leave/pin/topic created kosong)
  if (message.className === 'MessageService') return;
  if (message.action && !message.message && !message.media) return;

  const chatId = resolveChatId(message);
  if (!chatId) return;

  // Jika chatId terdaftar di mapping, muat entity chat/sender terlebih dahulu agar deteksi forum & nama akurat
  if (tg2dcStore.hasChat(chatId)) {
    await ensureMessageEntities(message);
  } else {
    return;
  }

  const { threadId: tgThreadId, isNonForum } = resolveTgThreadContext(message, chatId);

  // Cek mapping TG→DC (cocokkan chatId + tgThreadId jika ada)
  const target = tg2dcStore.findByTgChat(chatId, tgThreadId, { isNonForum });
  if (!target) {
    if (!event.fromPoller) {
      logger.info(`TG→DC: Chat ${chatId} terdaftar, tetapi Topic ${tgThreadId || 'General/None'} tidak dimapping — skip msgId:${message.id}`);
    }
    return;
  }

  const msgId = String(message.id);

  // Anti-duplikat menggunakan in-memory guard + SQLite constraint-based lock
  if (!event.isRetry && (tgDuplicateGuard.isDuplicate(`${chatId}:${msgId}`) || !tg2dcMsgStore.lock(chatId, msgId))) {
    if (!event.fromPoller) {
      logger.info(`TG→DC: Duplikat dilewati msgId: ${msgId}`);
    }
    return;
  }

  const { dcWebhookUrl, name: channelName } = target;

  try {
    // Mute check
    const muteKey = `tg:${chatId}`;
    if (mutedChannels.isMuted(muteKey) || mutedChannels.isMuted(`tg:${target.tgChatId}`)) {
      logger.info(`TG→DC: Channel TG ${chatId} di-mute, skip`);
      return;
    }

    // Filter pesan dari bot jika benar-benar dinonaktifkan (scheduled posts tetap diteruskan!)
    if (message.sender?.bot && config.forwardBotMessages === false) {
      logger.info(`TG→DC: Pesan dari bot @${message.sender.username || message.sender.id} dilewati (forwardBotMessages=false)`);
      return;
    }

    const webhookInfo = await getDiscordWebhookInfo(dcWebhookUrl);
    const targetGuildId = webhookInfo ? webhookInfo.guild_id : null;

    // Ambil teks (atau format Poll / Geo / Dice jika ada)
    let textContent = await getMessageText(message, targetGuildId);
    const mediaClass = message.media?.className || '';
    if (mediaClass === 'MessageMediaPoll') {
      const pollText = formatPollText(message);
      textContent = [textContent, pollText].filter(Boolean).join('\n\n');
    } else if ((mediaClass === 'MessageMediaGeo' || mediaClass === 'MessageMediaGeoLive' || mediaClass === 'MessageMediaVenue') && message.media?.geo) {
      const { lat, long } = message.media.geo;
      if (lat !== undefined && long !== undefined) {
        const locTitle = message.media?.title ? `**${message.media.title}**\n` : '';
        const locUrl = `📍 ${locTitle}https://maps.google.com/?q=${lat},${long}`;
        textContent = [textContent, locUrl].filter(Boolean).join('\n\n');
      }
    } else if (mediaClass === 'MessageMediaDice') {
      const diceLine = `${message.media?.emoticon || '🎲'} **Hasil:** ${message.media?.value ?? ''}`;
      textContent = [textContent, diceLine].filter(Boolean).join('\n\n');
    }

    // Word filter
    if (!passesWordFilter(textContent, config)) {
      logger.info(`TG→DC: Pesan difilter (word filter) di chat ${chatId}`);
      return;
    }

    // Cek ada konten yang perlu di-download (Photo / Document)
    const hasDownloadableMedia = Boolean(
      mediaClass === 'MessageMediaPhoto' || mediaClass === 'MessageMediaDocument'
    );
    if (!textContent && !hasDownloadableMedia) return;

    // Nama & avatar pengirim
    const senderName = sanitizeWebhookUsername(getSenderName(message));
    const avatarUrl  = await getSenderAvatarUrl(client, message);

    logger.forward(`TG→DC: ${senderName} → DC [${channelName}]`, `chat: ${chatId}${tgThreadId ? ` topic:${tgThreadId}` : ''} msgId: ${msgId}`);

    // ── Bangun forward info (jika pesan di-forward dari tempat lain) ──
    let forwardPrefix = '';
    if (message.fwdFrom) {
      const fwd = message.fwdFrom;
      let srcName = 'Unknown';
      if (fwd.fromName)             srcName = fwd.fromName;
      else if (fwd.savedFromPeer)   srcName = '(tersimpan)';
      forwardPrefix = `> 📨 **Diteruskan dari:** ${srcName}\n`;
    }

    // ── Bangun Header & Footer sesuai konfigurasi ──
    let header = '';
    if (target.channelTag) {
      const targetChannelId = webhookInfo ? webhookInfo.channel_id : null;
      if (targetChannelId) {
        header = `💬 | <#${targetChannelId}> 💭\n\n`;
      }
    }

    let footer = '';
    if (target.autoPingText) {
      if (target.autoPingPosition === 'top') {
        header += `${target.autoPingText}\n\n`;
      } else {
        footer = `\n\n${target.autoPingText}`;
      }
    }

    const fullContent = (header + forwardPrefix + textContent + footer).trim();
    const textChunks = splitDiscordText(fullContent, 1950);

    // ── Payload dasar webhook ──
    const basePayload = {
      username:   senderName,
      avatar_url: avatarUrl,
      allowed_mentions: {
        parse: target.ghostPing ? ['roles', 'everyone'] : ['users', 'roles', 'everyone']
      }
    };

    let dcMsgId = null;

    // Kirim potongan teks awal terlebih dahulu jika pesan > 1950 karakter
    if (textChunks.length > 1) {
      for (let ci = 0; ci < textChunks.length - 1; ci++) {
        dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, { ...basePayload, content: textChunks[ci] });
        await sleep(350);
      }
    }

    const finalChunkText = textChunks.length > 0 ? textChunks[textChunks.length - 1] : '';
    const payload = { ...basePayload };
    if (finalChunkText) payload.content = finalChunkText;

    // ── Media download & upload ke Discord ──
    if (hasDownloadableMedia) {
      const publicUrl = getPublicUrl();
      const fileParams = message.file;

      // Jika file > 25 MB dan ada public URL, unduh langsung ke static downloads folder
      if (fileParams && fileParams.size > 25 * 1024 * 1024 && publicUrl) {
        try {
          const downloadsDir = path.join(__dirname, '..', 'public', 'downloads');
          if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });

          const ext = fileParams.ext || 'bin';
          const safeName = `tg_${Date.now()}_${Math.random().toString(36).substring(2, 8)}.${ext}`;
          const filePath = path.join(downloadsDir, safeName);

          logger.info(`TG→DC: Mendownload file besar (${(fileParams.size / 1024 / 1024).toFixed(1)} MB) langsung ke disk...`);
          await client.downloadMedia(message, { outputFile: filePath });

          if (fs.existsSync(filePath)) {
            const fileUrl = `${publicUrl}/downloads/${safeName}`;
            payload.content = ((payload.content ? payload.content + '\n' : '') +
              `📎 **[Video/File Besar: ${fileParams.name || 'file'} (${(fileParams.size / 1024 / 1024).toFixed(1)} MB)]**\n${fileUrl}`).substring(0, 2000);
            dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload);
          }
        } catch (err) {
          logger.error('TG→DC: Gagal memproses file besar via static URL', err.message);
        }
      }

      // Jika belum terkirim (belum dapat dcMsgId dari file >25MB), jalankan flow normal
      let sentMedia = Boolean(fileParams && fileParams.size > 25 * 1024 * 1024 && dcMsgId);
      if (!sentMedia) {
        const dl = await downloadMedia(client, message);

        if (dl && dl.buffer) {
          // Cek ukuran (Discord webhook limit 25 MB)
          if (dl.buffer.length <= 25 * 1024 * 1024) {
            dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload, {
              buffer:      dl.buffer,
              fileName:    dl.fileName,
              contentType: dl.contentType,
            });
          } else {
            // File terlalu besar dan tidak ada public URL
            const sizeStr = (dl.buffer.length / 1024 / 1024).toFixed(1);
            payload.content = ((payload.content ? payload.content + '\n' : '') +
              `📎 *[File terlalu besar untuk Discord: ${dl.fileName} (${sizeStr} MB)]*`).substring(0, 2000);
            if (payload.content) dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload);
          }
        } else {
          // Gagal download — kirim teks saja
          if (payload.content) dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload);
          else {
            payload.content = `📎 *[Media tidak dapat diunduh]*`;
            dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload);
          }
        }
      }
    } else {
      // Teks saja
      if (payload.content) dcMsgId = await sendToDiscordWebhook(dcWebhookUrl, payload);
    }

    if (dcMsgId) {
      tg2dcMsgStore.set(chatId, msgId, dcWebhookUrl, dcMsgId);
      stats.recordForward(chatId);
      logger.success(`TG→DC: ✅ OK → DC msg ${dcMsgId} [${channelName}]`);
      _emitEvent('success', `TG→DC: <b>${senderName}</b> → <b>${channelName}</b> ✅`);
    }
  } catch (err) {
    tg2dcMsgStore.delete(chatId, msgId);
    tgDuplicateGuard.release(`${chatId}:${msgId}`);
    logger.error(`TG→DC: ❌ Gagal forward dari chat ${chatId}`, err.message?.substring(0, 140));
    _emitEvent('error', `TG→DC gagal forward [${channelName}]: ${err.message?.substring(0, 140)}`);
    stats.recordFailed();

    // Antrekan ke DLQ untuk retry otomatis jika bukan kegagalan permanen webhook 404/401
    if (!event.isRetry && !/HTTP 401|HTTP 404|Unknown Webhook/i.test(err.message || '')) {
      forwardQueue.addFailed(
        () => processNewMessage({ message, fromPoller: true, isRetry: true }, client, config),
        `[TG→DC ${channelName}] chat:${chatId} msgId:${msgId}`
      );
    }
  }
}

// ─── Proses Pesan Diedit ──────────────────────────────────────────────────────
async function processEditedMessage(event, config) {
  const message = event.message;
  if (!message) return;

  const chatId = resolveChatId(message);
  if (!chatId) return;

  const msgId = String(message.id);

  // Cari DC message ID dari store
  const stored = tg2dcMsgStore.get(chatId, msgId);
  if (!stored || stored.dcMsgId === 'pending') return;

  const { dcWebhookUrl, dcMsgId } = stored;
  const textContent = await getMessageText(message);

  if (!passesWordFilter(textContent, config)) return;

  const editPayload = {
    content: `✏️ **[DIEDIT]**\n${textContent || ''}`.substring(0, 2000),
  };

  const ok = await editDiscordWebhookMessage(dcWebhookUrl, dcMsgId, editPayload);
  if (ok) {
    stats.recordEdit();
    logger.info(`TG→DC: Edit sync ✅ → DC msg ${dcMsgId}`);
  }
}

// ─── Proses Pesan Dihapus ─────────────────────────────────────────────────────
async function processDeletedMessage(event, config) {
  // GramJS DeletedMessage memberikan array ID pesan yang dihapus
  // dan chatId (jika dari channel/supergroup)
  const deletedIds = event.deletedIds || [];
  const chatPeer   = event.peer;

  if (!chatPeer || deletedIds.length === 0) return;

  // Resolve chatId dari peer
  let chatId = null;
  try {
    chatId = String(tgUtils.getPeerId(chatPeer));
  } catch {
    if (chatPeer.channelId) chatId = `-100${chatPeer.channelId}`;
    else if (chatPeer.chatId) chatId = `-${chatPeer.chatId}`;
  }

  if (!chatId) return;

  for (const msgId of deletedIds) {
    const stored = tg2dcMsgStore.get(chatId, String(msgId));
    if (!stored || stored.dcMsgId === 'pending') continue;

    const { dcWebhookUrl, dcMsgId } = stored;

    // Pseudo-delete: edit pesan Discord menjadi [DIHAPUS]
    const deletePayload = { content: `~~[PESAN DIHAPUS]~~` };
    const ok = await editDiscordWebhookMessage(dcWebhookUrl, dcMsgId, deletePayload);

    if (ok) {
      logger.info(`TG→DC: Delete sync ✅ → DC msg ${dcMsgId} (pseudo-delete)`);
      tg2dcMsgStore.delete(chatId, String(msgId));
    }
  }
}

// ─── Instances userbot & state poller aktif ──────────────────────────────────
const _userbots = [];
// Map<bareChatId, { client, entity, inputPeer, chatId, title, isForum, archived }>
const _resolvedChatEntities = new Map();
// Map<bareChatId, Map<topicIdStr, { id, title, topMessage }>>
const _knownForumTopics = new Map();
const _lastPolledMsgId = new Map(); // bareChatId -> number
const _lastPolledTopicMsgId = new Map(); // `${bareId}:${topicId}` -> number
const _missingChatWarned = new Set();
let _pollerTimer = null;
let _pollerBusy = false;
let _activeConfig = null;

/**
 * Baca variabel dari .env langsung (fallback ke process.env) agar tidak terjebak cache lama PM2.
 */
function _readFreshEnv() {
  const out = { ...process.env };
  try {
    const envPath = path.join(__dirname, '..', '.env');
    if (fs.existsSync(envPath)) {
      const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq > 0) {
          const k = line.slice(0, eq).trim();
          const v = line.slice(eq + 1).trim();
          out[k] = v;
        }
      }
    }
  } catch (_) {}
  return out;
}

/**
 * Ambil seluruh dialog pada satu folder (undefined = Main Chats, 1 = Archived Chats)
 * langsung via raw MTProto Api.messages.GetDialogs.
 * Menghindari bug crash GramJS `new Dialog()` saat ada chat kosong (topMessage === 0)
 * sekaligus memuat grup yang di-Archive user!
 */
async function _fetchFolderDialogsRaw(client, folderId = undefined, maxPages = 5) {
  let offsetDate = 0;
  let offsetId = 0;
  let offsetPeer = new Api.InputPeerEmpty();
  let excludePinned = false;
  let cachedCount = 0;

  for (let page = 0; page < maxPages; page++) {
    const reqArgs = {
      offsetDate,
      offsetId,
      offsetPeer,
      limit: 100,
      hash: bigInt.zero,
    };
    if (excludePinned) reqArgs.excludePinned = true;
    if (folderId !== undefined) reqArgs.folderId = folderId;

    let res;
    try {
      res = await client.invoke(new Api.messages.GetDialogs(reqArgs));
    } catch (_) {
      break;
    }
    if (!res || res instanceof Api.messages.DialogsNotModified) break;

    const chats = Array.isArray(res.chats) ? res.chats : [];
    const messages = Array.isArray(res.messages) ? res.messages : [];
    const dialogs = Array.isArray(res.dialogs) ? res.dialogs : [];

    const entityByPeerId = new Map();
    for (const chat of chats) {
      if (!chat || chat instanceof Api.ChatEmpty || chat instanceof Api.ChannelForbidden || chat instanceof Api.ChatForbidden) {
        continue;
      }
      let peerIdStr = '';
      try {
        peerIdStr = String(tgUtils.getPeerId(chat));
      } catch {
        continue;
      }
      if (!peerIdStr) continue;
      entityByPeerId.set(peerIdStr, chat);

      let inputPeer = null;
      try { inputPeer = tgUtils.getInputPeer(chat); } catch {}

      const bare = tg2dcStore.extractBareTgId
        ? tg2dcStore.extractBareTgId(peerIdStr)
        : peerIdStr.replace(/^-100|^-/, '');

      if (bare) {
        _resolvedChatEntities.set(bare, {
          client,
          entity: chat,
          inputPeer,
          chatId: peerIdStr,
          title: chat.title || chat.username || peerIdStr,
          isForum: Boolean(chat.forum),
          archived: folderId === 1,
        });
        cachedCount++;
      }
    }

    if (dialogs.length < 100 || !(res instanceof Api.messages.DialogsSlice)) {
      break;
    }

    // Cari dialog terakhir yang punya topMessage valid untuk pagination halaman berikutnya
    const msgByKey = new Map();
    for (const m of messages) {
      if (!m || !m.id) continue;
      let pStr = '';
      try { if (m.peerId) pStr = String(tgUtils.getPeerId(m.peerId)); } catch {}
      msgByKey.set(`${pStr}:${m.id}`, m);
      msgByKey.set(`:${m.id}`, m);
    }

    let nextOffsetFound = false;
    for (let di = dialogs.length - 1; di >= 0; di--) {
      const d = dialogs[di];
      if (!d || d instanceof Api.DialogFolder || !d.peer) continue;
      let dPeerStr = '';
      try { dPeerStr = String(tgUtils.getPeerId(d.peer)); } catch { continue; }
      const topMsg = msgByKey.get(`${dPeerStr}:${d.topMessage}`) || msgByKey.get(`:${d.topMessage}`);
      const ent = entityByPeerId.get(dPeerStr);
      if (topMsg && ent) {
        try {
          offsetPeer = tgUtils.getInputPeer(ent);
          offsetId = Number(topMsg.id) || 0;
          offsetDate = Number(topMsg.date) || 0;
          excludePinned = true;
          nextOffsetFound = true;
          break;
        } catch {}
      }
    }

    if (!nextOffsetFound) break;
  }

  return cachedCount;
}

/**
 * Ambil & cache daftar Topic asli pada sebuah Forum Supergroup via Api.channels.GetForumTopics
 */
async function _syncForumTopics(bareId, resolved) {
  if (!bareId || !resolved?.isForum || !resolved?.client?.connected) return null;
  const peer = resolved.inputPeer || resolved.entity;
  if (!peer) return null;

  try {
    const res = await resolved.client.invoke(new Api.channels.GetForumTopics({
      channel: peer,
      offsetDate: 0,
      offsetId: 0,
      offsetTopic: 0,
      limit: 100,
    }));
    const topics = Array.isArray(res?.topics) ? res.topics : [];
    const topicMap = _knownForumTopics.get(bareId) || new Map();
    for (const t of topics) {
      if (!t || t.id === undefined) continue;
      topicMap.set(String(t.id), {
        id: Number(t.id),
        title: t.title || `Topic #${t.id}`,
        topMessage: Number(t.topMessage || 0),
      });
    }
    // General topic selalu ID 1
    if (!topicMap.has('1')) {
      topicMap.set('1', { id: 1, title: 'General', topMessage: 0 });
    }
    _knownForumTopics.set(bareId, topicMap);
    return topicMap;
  } catch (_) {
    return _knownForumTopics.get(bareId) || null;
  }
}

/**
 * Sinkronisasi state MTProto & daftar dialog (Main + Archived Chats) userbot.
 * WAJIB di GramJS dengan StringSession agar server Telegram mulai push UpdateNewChannelMessage
 * dan entity cache (accessHash) terisi penuh.
 */
async function _syncUserbotDialogs(client, accountNum = 1) {
  if (!client || !client.connected) return;
  try {
    // 1. Inisialisasi state update MTProto di server Telegram
    await client.invoke(new Api.updates.GetState()).catch(() => null);

    // 2. Muat dialog dari Main Folder (undefined) DAN Archived Chats (folderId = 1)
    const mainCount = await _fetchFolderDialogsRaw(client, undefined, 5);
    const archivedCount = await _fetchFolderDialogsRaw(client, 1, 5);

    // 3. Pre-sync daftar Forum Topics untuk seluruh grup Forum yang terdaftar di mapping
    const uniqueChats = tg2dcStore.getUniqueChats ? tg2dcStore.getUniqueChats() : [];
    for (const item of uniqueChats) {
      const resolved = _resolvedChatEntities.get(item.bareId);
      if (resolved?.isForum) {
        await _syncForumTopics(item.bareId, resolved);
      }
    }

    logger.info(`TG→DC: Sinkronisasi dialog Akun #${accountNum} selesai (${mainCount} utama + ${archivedCount} arsip = ${_resolvedChatEntities.size} grup/channel unik ter-cache).`);
  } catch (err) {
    logger.warn(`TG→DC: Gagal sinkronisasi dialog Akun #${accountNum}`, err.message?.substring(0, 100));
  }
}

/**
 * Resolve entity sebuah chat Telegram dari cache dialog atau langsung ke API.
 */
async function _resolveMappedChatEntity(bareId, tgChatId) {
  const existing = _resolvedChatEntities.get(bareId);
  if (existing && existing.client?.connected) return existing;

  for (const client of _userbots) {
    if (!client?.connected) continue;
    const candidates = [tgChatId, `-100${bareId}`, `-${bareId}`];
    for (const cand of candidates) {
      if (!cand) continue;
      try {
        const entity = await client.getEntity(cand);
        if (entity) {
          let peerIdStr = String(tgChatId);
          try { peerIdStr = String(tgUtils.getPeerId(entity)); } catch {}
          let inputPeer = null;
          try { inputPeer = tgUtils.getInputPeer(entity); } catch {}
          const entry = {
            client,
            entity,
            inputPeer,
            chatId: peerIdStr,
            title: entity.title || entity.username || peerIdStr,
            isForum: Boolean(entity.forum),
            archived: false,
          };
          _resolvedChatEntities.set(bareId, entry);
          if (entry.isForum) await _syncForumTopics(bareId, entry);
          return entry;
        }
      } catch (_) {}
    }
  }
  return null;
}

/**
 * Audit semua mapping TG→DC terhadap akun Telegram yang aktif & kirim ringkasannya ke log/dashboard.
 */
async function diagnoseMappings() {
  const mappings = tg2dcStore.list();
  const report = [];

  for (let i = 0; i < mappings.length; i++) {
    const ch = mappings[i];
    const bareId = tg2dcStore.extractBareTgId ? tg2dcStore.extractBareTgId(ch.tgChatId) : String(ch.tgChatId).replace(/^-100|^-/, '');
    let resolved = await _resolveMappedChatEntity(bareId, ch.tgChatId);
    if (!resolved && _userbots.length > 0) {
      for (let u = 0; u < _userbots.length; u++) {
        await _syncUserbotDialogs(_userbots[u], u + 1);
      }
      resolved = await _resolveMappedChatEntity(bareId, ch.tgChatId);
    }

    if (!resolved) {
      report.push({
        index: i,
        name: ch.name,
        tgChatId: ch.tgChatId,
        tgThreadId: ch.tgThreadId,
        ok: false,
        reason: 'Akun Telegram userbot belum bergabung / tidak menemukan grup ini',
      });
      continue;
    }

    let topicOk = true;
    let topicTitle = null;
    let note = null;

    if (resolved.isForum) {
      const topicMap = await _syncForumTopics(bareId, resolved);
      if (ch.tgThreadId) {
        const tInfo = topicMap?.get(String(ch.tgThreadId));
        if (tInfo) {
          topicTitle = tInfo.title;
        } else if (topicMap && topicMap.size > 0) {
          topicOk = false;
          const sampleTopics = Array.from(topicMap.values()).slice(0, 8).map(t => `${t.title}=${t.id}`).join(', ');
          note = `Topic ID ${ch.tgThreadId} tidak ditemukan di forum "${resolved.title}". Topic tersedia: ${sampleTopics}`;
        }
      }
    } else if (ch.tgThreadId) {
      note = `Grup "${resolved.title}" bukan Forum (tidak memakai Topic). Bot otomatis mengaktifkan fallback agar semua pesan grup tetap ter-forward.`;
    }

    report.push({
      index: i,
      name: ch.name,
      tgChatId: ch.tgChatId,
      resolvedChatId: resolved.chatId,
      chatTitle: resolved.title,
      isForum: resolved.isForum,
      archived: Boolean(resolved.archived),
      tgThreadId: ch.tgThreadId,
      topicTitle,
      ok: topicOk,
      note,
      reason: topicOk ? null : note,
    });
  }

  return {
    userbotOnline: _userbots.some(c => c?.connected),
    cachedDialogs: _resolvedChatEntities.size,
    totalMappings: mappings.length,
    readyCount: report.filter(r => r.ok).length,
    mappings: report,
  };
}

/**
 * Uji end-to-end 1 mapping TG→DC (cek akses grup Telegram + Topic + kirim hasil diagnosa ke Discord Webhook)
 */
async function testMappingConnection(ch) {
  if (!ch || !ch.dcWebhookUrl) {
    throw new Error('Discord Webhook URL belum diisi pada mapping ini');
  }

  const bareId = tg2dcStore.extractBareTgId ? tg2dcStore.extractBareTgId(ch.tgChatId) : String(ch.tgChatId).replace(/^-100|^-/, '');
  const hasOnlineUserbot = _userbots.some(c => c?.connected);
  if (!hasOnlineUserbot) {
    throw new Error('Telegram Userbot belum online. Periksa menu Bots & Tokens → Telegram Userbot.');
  }

  let resolved = await _resolveMappedChatEntity(bareId, ch.tgChatId);
  if (!resolved) {
    for (let u = 0; u < _userbots.length; u++) {
      await _syncUserbotDialogs(_userbots[u], u + 1);
    }
    resolved = await _resolveMappedChatEntity(bareId, ch.tgChatId);
  }

  if (!resolved) {
    throw new Error(`Akun Telegram userbot tidak menemukan grup/channel ID ${ch.tgChatId}. Pastikan akun userbot sudah JOIN ke grup tersebut dan Chat ID benar.`);
  }

  let topicStatusLine = '🌐 Mode: Semua pesan grup/channel (Tanpa Topic)';
  if (resolved.isForum) {
    const topicMap = await _syncForumTopics(bareId, resolved);
    if (ch.tgThreadId) {
      const tInfo = topicMap?.get(String(ch.tgThreadId));
      if (!tInfo && topicMap && topicMap.size > 0) {
        const available = Array.from(topicMap.values()).slice(0, 10).map(t => `${t.title} (ID: ${t.id})`).join(', ');
        throw new Error(`Topic ID ${ch.tgThreadId} tidak ada di forum "${resolved.title}". Topic yang tersedia: ${available}`);
      }
      topicStatusLine = `🧵 Forum Topic: **${tInfo?.title || `#${ch.tgThreadId}`}** (ID: \`${ch.tgThreadId}\`) ✅`;
    } else {
      topicStatusLine = `🧵 Grup bertipe **Forum** (Tanpa filter Topic — menangkap General / semua topic yang cocok)`;
    }
  } else if (ch.tgThreadId) {
    topicStatusLine = `ℹ️ Grup **bukan Forum** (Topic \`${ch.tgThreadId}\` diabaikan otomatis agar semua pesan grup tetap diteruskan ✅)`;
  }

  // Uji baca 1 pesan terakhir dari grup / topic di Telegram untuk memastikan izin baca nyata
  let lastMsgSnippet = '*(Belum ada pesan di grup/topic ini)*';
  try {
    const peer = resolved.inputPeer || resolved.entity;
    const queryOpts = (resolved.isForum && ch.tgThreadId && String(ch.tgThreadId) !== '1')
      ? { replyTo: Number(ch.tgThreadId), limit: 1 }
      : { limit: 1 };
    const sample = await resolved.client.getMessages(peer, queryOpts);
    if (sample && sample.length > 0 && sample[0]) {
      const rawTxt = (sample[0].message || '').replace(/\s+/g, ' ').trim();
      const mediaTag = sample[0].media && sample[0].media.className !== 'MessageMediaEmpty'
        ? `[${sample[0].media.className.replace('MessageMedia', '')}] `
        : '';
      lastMsgSnippet = `\`#${sample[0].id}\` ${mediaTag}${rawTxt ? rawTxt.substring(0, 120) : '*(tanpa teks)*'}`;
    }
  } catch (_) {}

  const testPayload = {
    username: 'Test TG→DC Mirror',
    content: [
      `🧪 **VERIFIKASI END-TO-END TG→DC BERHASIL**`,
      `📌 Mapping: **${ch.name}**`,
      `📣 Grup Telegram: **${resolved.title}** (\`${resolved.chatId}\`${resolved.archived ? ' • 📁 Arsip' : ''}) ✅`,
      topicStatusLine,
      `💬 Pesan Terakhir Terbaca di TG: ${lastMsgSnippet}`,
    ].join('\n'),
  };

  await sendToDiscordWebhook(ch.dcWebhookUrl, testPayload);

  return {
    chatTitle: resolved.title,
    resolvedChatId: resolved.chatId,
    isForum: resolved.isForum,
    archived: Boolean(resolved.archived),
    lastMsgSnippet,
  };
}

/**
 * Active Smart Catch-Up Poller:
 * Supergroup besar (>200 member) & broadcast channel Telegram sering tidak dikirimkan
 * passive UpdateNewChannelMessage oleh server MTProto jika sesi diam.
 * Poller ringan ini memeriksa pesan terbaru di chat & forum topic yang dimapping setiap 6 detik
 * sebagai jaring pengaman 100% anti-terlewat (bebas duplikat berkat SQLite lock).
 */
function _startChannelCatchUpPoller(config) {
  if (_pollerTimer) clearInterval(_pollerTimer);

  const runPollCycle = async () => {
    if (_pollerBusy) return;
    _pollerBusy = true;
    try {
      const uniqueChats = tg2dcStore.getUniqueChats ? tg2dcStore.getUniqueChats() : [];
      if (uniqueChats.length === 0) return;

      for (const item of uniqueChats) {
        const { tgChatId, bareId, name } = item;
        if (!bareId) continue;

        let resolved = await _resolveMappedChatEntity(bareId, tgChatId);
        if (!resolved) {
          if (!_missingChatWarned.has(bareId)) {
            for (let idx = 0; idx < _userbots.length; idx++) {
              await _syncUserbotDialogs(_userbots[idx], idx + 1);
            }
            resolved = await _resolveMappedChatEntity(bareId, tgChatId);
          }
          if (!resolved) {
            if (!_missingChatWarned.has(bareId)) {
              _missingChatWarned.add(bareId);
              logger.warn(`TG→DC: ⚠️ Akun userbot belum tergabung atau tidak menemukan grup/channel "${name}" (${tgChatId})`);
              _emitEvent('warning', `⚠️ TG→DC: Akun Telegram belum bergabung / tidak menemukan grup <b>${name}</b> (<code>${tgChatId}</code>). Pastikan akun sudah join grup tersebut.`);
            }
            continue;
          }
        }

        _missingChatWarned.delete(bareId);
        const { client } = resolved;
        const peer = resolved.inputPeer || resolved.entity;
        if (!client?.connected || !peer) continue;

        try {
          const lastId = _lastPolledMsgId.get(bareId) || 0;
          const msgs = await client.getMessages(peer, { limit: lastId > 0 ? 50 : 5 });
          if (msgs && msgs.length > 0) {
            const ordered = [...msgs].filter(m => m && typeof m.id === 'number').sort((a, b) => a.id - b.id);
            if (ordered.length > 0) {
              const newestId = ordered[ordered.length - 1].id;
              if (lastId === 0) {
                // Seed awal berbasis ID tanpa bergantung pada jam OS VPS
                _lastPolledMsgId.set(bareId, newestId);
              } else if (newestId > lastId) {
                _lastPolledMsgId.set(bareId, newestId);
                for (const m of ordered) {
                  if (m.id <= lastId) continue;
                  const cId = resolveChatId(m) || resolved.chatId;
                  if (cId && !tg2dcMsgStore.get(cId, String(m.id))) {
                    await processNewMessage({ message: m, fromPoller: true }, client, config);
                  }
                }
              }
            }
          }

          // Jaring pengaman tambahan khusus Forum Supergroup:
          // Cek per-topic yang dimapping agar obrolan ramai di topic lain (>50 pesan/6s) tidak menenggelamkan pesan topic target
          if (resolved.isForum) {
            const chatMappings = tg2dcStore.findAllByChat(tgChatId).filter(c => c.dcWebhookUrl && c.tgThreadId && String(c.tgThreadId) !== '1');
            for (const mp of chatMappings) {
              const tKey = `${bareId}:${mp.tgThreadId}`;
              const lastTopicMsgId = _lastPolledTopicMsgId.get(tKey) || 0;
              try {
                const tMsgs = await client.getMessages(peer, { replyTo: Number(mp.tgThreadId), limit: lastTopicMsgId > 0 ? 10 : 2 });
                const tOrdered = [...(tMsgs || [])].filter(m => m && typeof m.id === 'number').sort((a, b) => a.id - b.id);
                if (tOrdered.length > 0) {
                  const newestTId = tOrdered[tOrdered.length - 1].id;
                  if (lastTopicMsgId === 0) {
                    _lastPolledTopicMsgId.set(tKey, newestTId);
                  } else if (newestTId > lastTopicMsgId) {
                    _lastPolledTopicMsgId.set(tKey, newestTId);
                    for (const tm of tOrdered) {
                      if (tm.id <= lastTopicMsgId) continue;
                      const cId = resolveChatId(tm) || resolved.chatId;
                      if (cId && !tg2dcMsgStore.get(cId, String(tm.id))) {
                        await processNewMessage({ message: tm, fromPoller: true }, client, config);
                      }
                    }
                  }
                }
              } catch (_) {}
            }
          }
        } catch (pollErr) {
          const msg = pollErr?.message || String(pollErr);
          if (/FLOOD/i.test(msg)) {
            await sleep(5000);
          }
        }

        await sleep(350);
      }
    } catch (err) {
      logger.warn('TG→DC: Catch-up poller error', err.message?.substring(0, 80));
    } finally {
      _pollerBusy = false;
    }
  };

  // Seed awal segera (tanpa menunggu 6 detik) agar pesan pertama setelah startup langsung tertangkap
  runPollCycle().catch(() => {});
  _pollerTimer = setInterval(runPollCycle, 6000);
  if (_pollerTimer.unref) _pollerTimer.unref();
}

// ─── Buat & Login Telegram Userbot ───────────────────────────────────────────
async function _createUserbot(sessionString, accountNum, config) {
  const freshEnv = _readFreshEnv();
  const apiId   = parseInt(freshEnv.TG_API_ID   || '0');
  const apiHash = freshEnv.TG_API_HASH || '';

  if (!apiId || !apiHash) {
    logger.error('TG→DC: TG_API_ID dan TG_API_HASH belum diset di .env!');
    logger.error('TG→DC: Dapatkan di https://my.telegram.org → App credentials');
    tgUserbotRegistry.setConfigState({ enabled: true, hasApiCreds: false, configError: 'TG_API_ID atau TG_API_HASH belum diset di .env' });
    tgUserbotRegistry.setStatus(accountNum, 'not_configured', {
      session: sessionString,
      error: 'TG_API_ID atau TG_API_HASH belum diset',
    });
    _emitEvent('error', 'TG→DC: TG_API_ID dan TG_API_HASH belum diset di .env!');
    _emitStatusUpdate();
    return null;
  }

  tgUserbotRegistry.setStatus(accountNum, 'connecting', { session: sessionString });
  _emitStatusUpdate();

  const session = new StringSession(sessionString.trim());

  const client = new TelegramClient(session, apiId, apiHash, {
    connectionRetries: 10,
    retryDelay:        2000,
    autoReconnect:     true,
    // Jangan tanya apapun ke stdin — sudah pakai session string
    // yang bisa di-generate dengan script generate-session.js
  });

  try {
    logger.info(`TG→DC: Menghubungkan akun Telegram #${accountNum}...`);
    await client.connect();

    const me = await client.getMe();
    const name = [me.firstName, me.lastName].filter(Boolean).join(' ') || me.username || 'Unknown';
    const username = me.username || '';
    const userId = String(me.id || '');
    logger.success(`TG→DC: ✅ Akun Telegram #${accountNum} online: ${name} (@${username || userId})`);

    // WAJIB: Sinkronisasi state MTProto & dialogs agar Telegram mengirim update grup/channel/forum
    await _syncUserbotDialogs(client, accountNum);

    tgUserbotRegistry.setStatus(accountNum, 'online', {
      name,
      username,
      userId,
      session: sessionString,
      client,
    });
    _emitEvent('success', `TG→DC: ✅ Akun Telegram #${accountNum} terhubung: <b>${name}</b> (@${username || userId})`);
    _emitStatusUpdate();

    return client;
  } catch (err) {
    const errMsg = err?.message || String(err);
    logger.error(`TG→DC: ❌ Akun Telegram #${accountNum} gagal login`, errMsg.substring(0, 100));
    logger.error('TG→DC: Pastikan TG_USER_SESSION sudah benar. Jalankan: node generate-tg-session.js');
    tgUserbotRegistry.setStatus(accountNum, 'error', {
      session: sessionString,
      error: errMsg,
    });
    _emitEvent('error', `TG→DC: ❌ Akun Telegram #${accountNum} gagal login: ${errMsg.substring(0, 120)}`);
    _emitStatusUpdate();
    try { await client.disconnect(); } catch {}
    return null;
  }
}

// ─── Register event handlers ke satu client ──────────────────────────────────
function _registerClientEvents(client, accountNum, config, sessionString = '') {
  // ── Monitor runtime errors (AUTH_KEY_DUPLICATED, SESSION_REVOKED, dll) ──
  client.onError = async (err) => {
    const errMsg = err?.message || String(err);
    logger.warn(`TG→DC: Client #${accountNum} error`, errMsg.substring(0, 100));
    if (/AUTH_KEY|SESSION_REVOKED|USER_DEACTIVATED|CONNECTION/i.test(errMsg)) {
      tgUserbotRegistry.setStatus(accountNum, 'error', {
        session: sessionString,
        error: errMsg,
      });
      _emitEvent('error', `TG→DC: Akun #${accountNum} error: ${errMsg.substring(0, 120)}`);
      _emitStatusUpdate();
    }
  };

  // ── Monitor perubahan status koneksi socket Telegram ──
  client.addEventHandler((update) => {
    if (update instanceof UpdateConnectionState) {
      if (update.state === UpdateConnectionState.connected) {
        tgUserbotRegistry.setStatus(accountNum, 'online', { session: sessionString, client });
        _emitStatusUpdate();
        _syncUserbotDialogs(client, accountNum).catch(() => {});
      } else if (update.state === UpdateConnectionState.disconnected || update.state === UpdateConnectionState.broken) {
        tgUserbotRegistry.setStatus(accountNum, 'error', {
          session: sessionString,
          error: 'Koneksi ke Telegram terputus (disconnected)',
        });
        _emitStatusUpdate();
      }
    }
  }, new Raw({}));

  // ── Pesan Baru ──
  client.addEventHandler(async (event) => {
    try {
      await processNewMessage(event, client, config);
    } catch (err) {
      logger.error('TG→DC: Error pesan baru', err.message?.substring(0, 80));
    }
  }, new NewMessage({}));

  // ── Pesan Diedit ──
  client.addEventHandler(async (event) => {
    try {
      await processEditedMessage(event, config);
    } catch (err) {
      logger.error('TG→DC: Error edited message', err.message?.substring(0, 80));
    }
  }, new EditedMessage({}));

  // ── Pesan Dihapus ──
  client.addEventHandler(async (event) => {
    try {
      await processDeletedMessage(event, config);
    } catch (err) {
      logger.error('TG→DC: Error deleted message', err.message?.substring(0, 80));
    }
  }, new DeletedMessage({}));

  logger.success(`TG→DC: Event handler aktif untuk akun #${accountNum}`);
}

// ─── Daftarkan Static file route untuk avatar (dipanggil dari webServer) ──────
function getAvatarDir() {
  return path.join(__dirname, '..', 'data', 'avatars');
}

// ─── Main: Inisialisasi semua userbot ────────────────────────────────────────
/**
 * @param {object} discordClient  - Client Discord.js (opsional, untuk fetch dynamic roles)
 * @param {object} config  - Config dari index.js (tg2dcConfig)
 */
async function registerTgToDiscordHandlers(discordClient, config) {
  if (discordClient) _discordClient = discordClient;
  const freshEnv = _readFreshEnv();
  _activeConfig = {
    enabled: freshEnv.TG_TO_DC_ENABLED !== 'false',
    forwardBotMessages: (freshEnv.FORWARD_BOT_MESSAGES !== 'false') || (freshEnv.TG_TO_DC_FORWARD_BOT_MESSAGES === 'true'),
    blacklistWords: config?.blacklistWords || [],
    whitelistWords: config?.whitelistWords || [],
  };

  // Bersihkan instance lama jika dipanggil ulang (hot-reload session)
  await disconnectAll();
  _userbots.length = 0;
  _resolvedChatEntities.clear();
  _knownForumTopics.clear();
  _missingChatWarned.clear();

  const apiId   = parseInt(freshEnv.TG_API_ID || '0');
  const apiHash = freshEnv.TG_API_HASH || '';
  const rawSessions = freshEnv.TG_USER_SESSIONS || freshEnv.TG_USER_SESSION || '';
  const sessions = rawSessions.split(',').map(s => s.trim()).filter(Boolean);

  tgUserbotRegistry.clearAccounts();
  tgUserbotRegistry.setConfigState({
    enabled: _activeConfig.enabled,
    hasApiCreds: Boolean(apiId && apiHash),
  });

  if (!_activeConfig.enabled) {
    logger.info('TG→DC: Dinonaktifkan (TG_TO_DC_ENABLED=false di .env)');
    _emitStatusUpdate();
    return;
  }

  if (sessions.length === 0) {
    logger.warn('TG→DC: Tidak ada TG_USER_SESSIONS di .env!');
    logger.warn('TG→DC: Buat session dengan: node generate-tg-session.js');
    logger.warn('TG→DC: TG→DC handler TIDAK aktif.');
    _emitEvent('warning', 'TG→DC: Tidak ada TG_USER_SESSIONS di .env — akun Telegram belum terhubung.');
    _emitStatusUpdate();
    return;
  }

  if (tg2dcStore.size === 0) {
    logger.info('TG→DC: Tidak ada mapping TG→DC. Tambah via /addtg2dc atau dashboard.');
    logger.info('TG→DC: Handler tetap aktif dan siap saat mapping ditambah.');
  }

  logger.info(`TG→DC: Memulai ${sessions.length} Telegram userbot...`);

  for (let i = 0; i < sessions.length; i++) {
    const client = await _createUserbot(sessions[i], i + 1, _activeConfig);
    if (!client) continue;

    _userbots.push(client);
    _registerClientEvents(client, i + 1, _activeConfig, sessions[i]);
  }

  if (_userbots.length === 0) {
    logger.error('TG→DC: Tidak ada userbot yang berhasil login. TG→DC tidak aktif.');
    _emitEvent('error', 'TG→DC: Tidak ada userbot yang berhasil login — cek status di menu Bots & Tokens.');
    _emitStatusUpdate();
    return;
  }

  tg2dcStore.startWatcher();
  _startChannelCatchUpPoller(_activeConfig);

  // Audit otomatis seluruh mapping TG→DC saat startup agar masalah grup/topic langsung terlihat di Activity Log
  diagnoseMappings().then(diag => {
    if (diag.totalMappings > 0) {
      const issues = diag.mappings.filter(m => !m.ok || m.note);
      logger.info(`TG→DC Audit: ${diag.readyCount}/${diag.totalMappings} mapping siap (${diag.cachedDialogs} grup/channel terdeteksi).`);
      if (diag.readyCount === diag.totalMappings && issues.length === 0) {
        _emitEvent('success', `✅ TG→DC Audit: Seluruh <b>${diag.totalMappings} mapping</b> terhubung ke grup & topic Telegram!`);
      } else {
        for (const iss of issues) {
          const msg = iss.reason || iss.note;
          if (msg) {
            logger.warn(`TG→DC Audit [${iss.name}]: ${msg}`);
            _emitEvent(iss.ok ? 'info' : 'warning', `${iss.ok ? 'ℹ️' : '⚠️'} TG→DC [<b>${iss.name}</b>]: ${msg}`);
          }
        }
      }
    }
  }).catch(() => {});

  logger.success(`TG→DC: ✅ ${_userbots.length} akun Telegram aktif (Real-time + Smart Poller aktif), siap mirror ke Discord`);
}

/**
 * Disconnect semua userbot (untuk graceful shutdown)
 */
async function disconnectAll() {
  if (_pollerTimer) {
    clearInterval(_pollerTimer);
    _pollerTimer = null;
  }
  for (const client of _userbots) {
    try { await client.disconnect(); } catch {}
  }
}

function getActiveUserbot() {
  return _userbots && _userbots.length > 0 ? _userbots[0] : null;
}

module.exports = {
  registerTgToDiscordHandlers,
  disconnectAll,
  getAvatarDir,
  getActiveUserbot,
  setPushEventFn,
  diagnoseMappings,
  testMappingConnection,
  processNewMessage,
  resolveTgThreadContext,
  convertEntities,
};
