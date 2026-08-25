'use strict';

/**
 * VideoSaver download worker.
 *
 * This file deliberately uses only Node.js built-ins.  The GUI starts it as a
 * child process and consumes one JSON object per stdout line.  Human-readable
 * diagnostics from child tools are captured and surfaced as structured errors,
 * so stdout always remains a valid JSON Lines stream.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { randomBytes } = require('node:crypto');

const APP_NAME = 'VideoSaver';
const VERSION = 1;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ' +
  'AppleWebKit/537.36 (KHTML, like Gecko) ' +
  'Chrome/138.0.0.0 Safari/537.36';
const PLAY_PATH_RE = /^\/play\/(\d+)-(\d+)-(\d+)\.html$/;
const MAX_PLAYLIST_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 8;
const SEGMENT_RETRIES = 5;
const DEFAULT_CONCURRENCY = 10;
const RETRY_BASE_MS = 500;
const REQUEST_TIMEOUT_MS = 45_000;
const PROGRESS_INTERVAL_MS = 200;
const RESERVED_WINDOWS_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

class VideoSaverError extends Error {
  constructor(code, message, options = {}) {
    super(message, options);
    this.name = 'VideoSaverError';
    this.code = code;
  }
}

function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}

function status(phase, message) {
  emit({ type: 'status', phase, message });
}

function normaliseHttpsUrl(raw, label = '网址') {
  let parsed;
  try {
    parsed = new URL(String(raw || '').trim());
  } catch {
    throw new VideoSaverError('INVALID_URL', `${label}不是有效的网址。`);
  }
  if (parsed.protocol !== 'https:') {
    throw new VideoSaverError('INVALID_URL', `${label}必须使用 HTTPS。`);
  }
  if (parsed.username || parsed.password) {
    throw new VideoSaverError('INVALID_URL', `${label}不能包含用户名或密码。`);
  }
  if (parsed.port && parsed.port !== '443') {
    throw new VideoSaverError('INVALID_URL', `${label}不能使用非标准端口。`);
  }
  return parsed;
}

/**
 * Classify a supported input without performing network I/O.
 * First release supports FreeOK play pages and direct HTTPS .m3u8 URLs only.
 */
function classifyInputUrl(raw) {
  const parsed = normaliseHttpsUrl(raw, '输入网址');
  const hostname = parsed.hostname.toLowerCase();
  const isFreeOkHost = hostname === 'freeokk.pro' || hostname === 'www.freeokk.pro';

  if (isFreeOkHost && PLAY_PATH_RE.test(parsed.pathname)) {
    return {
      kind: 'page',
      provider: 'freeokk',
      url: parsed.href,
    };
  }

  if (/\.m3u8$/i.test(parsed.pathname)) {
    return {
      kind: 'hls',
      provider: 'direct',
      url: parsed.href,
    };
  }

  throw new VideoSaverError(
    'UNSUPPORTED_URL',
    '当前首版只支持 FreeOK 播放页，以及直接的 HTTPS .m3u8 地址。',
  );
}

function isIdentifierChar(char) {
  return Boolean(char && /[A-Za-z0-9_$]/.test(char));
}

/**
 * Find a JavaScript variable assignment and parse its JSON object value.  The
 * scanner balances nested braces and ignores braces inside quoted strings.
 */
function extractAssignedObject(source, variableName = 'player_aaaa') {
  const text = String(source || '');
  let cursor = 0;

  while (cursor < text.length) {
    const found = text.indexOf(variableName, cursor);
    if (found === -1) break;
    cursor = found + variableName.length;

    if (isIdentifierChar(text[found - 1]) || isIdentifierChar(text[cursor])) continue;

    let position = cursor;
    while (/\s/.test(text[position] || '')) position += 1;
    if (text[position] !== '=') continue;
    position += 1;
    while (/\s/.test(text[position] || '')) position += 1;
    if (text[position] !== '{') continue;

    const start = position;
    let depth = 0;
    let quote = null;
    let escaped = false;

    for (; position < text.length; position += 1) {
      const char = text[position];
      if (quote) {
        if (escaped) {
          escaped = false;
        } else if (char === '\\') {
          escaped = true;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }

      if (char === '"' || char === "'" || char === '`') {
        quote = char;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          const candidate = text.slice(start, position + 1);
          try {
            return JSON.parse(candidate);
          } catch (error) {
            throw new VideoSaverError(
              'PAGE_PARSE_FAILED',
              `${variableName} 不是有效的 JSON：${error.message}`,
            );
          }
        }
      }
    }

    throw new VideoSaverError('PAGE_PARSE_FAILED', `${variableName} JSON 不完整。`);
  }

  throw new VideoSaverError('PAGE_PARSE_FAILED', `页面中没有找到 ${variableName}。`);
}

function deepFindValue(value, wantedKey, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return undefined;
  seen.add(value);

  for (const [key, child] of Object.entries(value)) {
    if (key === wantedKey) return child;
  }
  for (const child of Object.values(value)) {
    const result = deepFindValue(child, wantedKey, seen);
    if (result !== undefined) return result;
  }
  return undefined;
}

function deepFindString(value, wantedKey) {
  const result = deepFindValue(value, wantedKey);
  return typeof result === 'string' ? result : null;
}

function decodeJsStringAt(source, start) {
  const quote = source[start];
  if (quote !== '"' && quote !== "'" && quote !== '`') return null;
  let value = '';

  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === quote) return { value, end: index + 1 };
    if (char !== '\\') {
      value += char;
      continue;
    }

    index += 1;
    if (index >= source.length) return null;
    const escaped = source[index];
    const simple = {
      n: '\n',
      r: '\r',
      t: '\t',
      b: '\b',
      f: '\f',
      v: '\v',
      0: '\0',
      '\\': '\\',
      '"': '"',
      "'": "'",
      '/': '/',
    };
    if (Object.prototype.hasOwnProperty.call(simple, escaped)) {
      value += simple[escaped];
    } else if (escaped === 'u') {
      const hex = source.slice(index + 1, index + 5);
      if (!/^[0-9a-f]{4}$/i.test(hex)) return null;
      value += String.fromCharCode(Number.parseInt(hex, 16));
      index += 4;
    } else if (escaped === 'x') {
      const hex = source.slice(index + 1, index + 3);
      if (!/^[0-9a-f]{2}$/i.test(hex)) return null;
      value += String.fromCharCode(Number.parseInt(hex, 16));
      index += 2;
    } else if (escaped === '\n') {
      // JavaScript line continuation.
    } else if (escaped === '\r') {
      if (source[index + 1] === '\n') index += 1;
    } else {
      value += escaped;
    }
  }
  return null;
}

function extractAssignedString(source, variableName) {
  const text = String(source || '');
  let cursor = 0;
  while (cursor < text.length) {
    const found = text.indexOf(variableName, cursor);
    if (found === -1) return undefined;
    cursor = found + variableName.length;
    if (isIdentifierChar(text[found - 1]) || isIdentifierChar(text[cursor])) continue;
    let position = cursor;
    while (/\s/.test(text[position] || '')) position += 1;
    if (text[position] !== '=') continue;
    position += 1;
    while (/\s/.test(text[position] || '')) position += 1;
    const decoded = decodeJsStringAt(text, position);
    if (decoded) return decoded.value;
  }
  return undefined;
}

function decodeHtmlEntities(value) {
  return String(value || '')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, number) => String.fromCodePoint(Number(number)))
    .replace(/&#x([0-9a-f]+);/gi, (_, number) => String.fromCodePoint(Number.parseInt(number, 16)));
}

function parseHtmlTitle(html) {
  const match = String(html || '').match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return undefined;
  return decodeHtmlEntities(match[1])
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-_|]\s*(?:FreeOK|Free OK).*$/i, '')
    .trim();
}

function sanitizeFilename(value) {
  let result = String(value || '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '-')
    .replace(/-+/g, '-')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!result) result = 'video';
  if (RESERVED_WINDOWS_NAMES.test(result)) result = `_${result}`;
  // Leave room for suffixes, .part.mp4 and Windows path handling.
  return result.slice(0, 180).replace(/[. ]+$/g, '') || 'video';
}

function parseAttributeList(raw) {
  const attributes = {};
  let token = '';
  let quote = false;
  const parts = [];
  for (const char of String(raw || '')) {
    if (char === '"') quote = !quote;
    if (char === ',' && !quote) {
      parts.push(token);
      token = '';
    } else {
      token += char;
    }
  }
  if (token) parts.push(token);

  for (const part of parts) {
    const equals = part.indexOf('=');
    if (equals === -1) continue;
    const key = part.slice(0, equals).trim().toUpperCase();
    let value = part.slice(equals + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    attributes[key] = value;
  }
  return attributes;
}

function splitPlaylistLines(text) {
  return String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
}

function requireM3u8Header(text) {
  const first = splitPlaylistLines(text).find((line) => line.trim() !== '');
  if (!first || first.trim() !== '#EXTM3U') {
    throw new VideoSaverError('INVALID_PLAYLIST', '服务器返回的内容不是有效的 HLS 清单。');
  }
}

function rejectSessionKey(text) {
  const hasSessionKey = splitPlaylistLines(text).some((line) =>
    line.trim().toUpperCase().startsWith('#EXT-X-SESSION-KEY'),
  );
  if (hasSessionKey) {
    throw new VideoSaverError(
      'UNSUPPORTED_HLS',
      '首版暂不支持加密 HLS（EXT-X-SESSION-KEY）。',
    );
  }
}

function hasExternalAudioRendition(text, audioGroup) {
  if (!audioGroup) return false;
  return splitPlaylistLines(text).some((line) => {
    const trimmed = line.trim();
    if (!trimmed.toUpperCase().startsWith('#EXT-X-MEDIA:')) return false;
    const attributes = parseAttributeList(trimmed.slice(trimmed.indexOf(':') + 1));
    return (
      String(attributes.TYPE || '').toUpperCase() === 'AUDIO' &&
      attributes['GROUP-ID'] === audioGroup &&
      Boolean(attributes.URI)
    );
  });
}

function validateAdvertisedCodecs(codecs) {
  const values = String(codecs || '')
    .toLowerCase()
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (values.length === 0) return;

  const videoCodecs = values.filter((value) =>
    /^(?:avc1|avc3|hev1|hvc1|dvh1|dvhe|vp09|av01|mp4v)(?:\.|$)/.test(value),
  );
  const audioCodecs = values.filter((value) =>
    /^(?:mp4a|ac-3|ec-3|opus|vorbis|flac)(?:\.|$)/.test(value),
  );
  if (videoCodecs.length > 0 && !videoCodecs.every((value) => /^(?:avc1|avc3)(?:\.|$)/.test(value))) {
    throw new VideoSaverError('UNSUPPORTED_CODEC', '首版无损封装仅支持 H.264 视频。');
  }
  if (audioCodecs.length > 0 && !audioCodecs.every((value) => /^mp4a(?:\.|$)/.test(value))) {
    throw new VideoSaverError('UNSUPPORTED_CODEC', '首版无损封装仅支持 AAC 音频。');
  }
}

function resolveHttpsChildUrl(raw, baseUrl, label) {
  let resolved;
  try {
    resolved = new URL(String(raw || '').trim(), baseUrl);
  } catch {
    throw new VideoSaverError('INVALID_PLAYLIST', `${label}包含无效网址。`);
  }
  if (resolved.protocol !== 'https:') {
    throw new VideoSaverError('UNSAFE_PLAYLIST', `${label}不是 HTTPS，已拒绝处理。`);
  }
  if (resolved.username || resolved.password) {
    throw new VideoSaverError('UNSAFE_PLAYLIST', `${label}包含用户名或密码，已拒绝处理。`);
  }
  return resolved.href;
}

/** Select the highest resolution variant, using bandwidth as the tiebreaker. */
function selectHighestVariant(text, baseUrl) {
  requireM3u8Header(text);
  rejectSessionKey(text);
  const lines = splitPlaylistLines(text);
  if (lines.some((line) => line.trim().toUpperCase().startsWith('#EXT-X-DEFINE'))) {
    throw new VideoSaverError('UNSUPPORTED_HLS', '首版暂不支持变量替换（EXT-X-DEFINE）。');
  }
  const variants = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line.toUpperCase().startsWith('#EXT-X-STREAM-INF:')) continue;
    const attributes = parseAttributeList(line.slice(line.indexOf(':') + 1));
    let uriIndex = index + 1;
    while (uriIndex < lines.length && (!lines[uriIndex].trim() || lines[uriIndex].trim().startsWith('#'))) {
      uriIndex += 1;
    }
    if (uriIndex >= lines.length) {
      throw new VideoSaverError('INVALID_PLAYLIST', '主清单中的视频流缺少地址。');
    }

    const resolution = String(attributes.RESOLUTION || '').match(/^(\d+)x(\d+)$/i);
    const width = resolution ? Number(resolution[1]) : 0;
    const height = resolution ? Number(resolution[2]) : 0;
    const bandwidth = Number.parseInt(attributes.BANDWIDTH || attributes['AVERAGE-BANDWIDTH'] || '0', 10) || 0;
    variants.push({
      url: resolveHttpsChildUrl(lines[uriIndex].trim(), baseUrl, '主清单流地址'),
      width,
      height,
      bandwidth,
      codecs: attributes.CODECS || '',
      audioGroup: attributes.AUDIO || '',
      attributes,
    });
  }

  if (variants.length === 0) return null;
  variants.sort((left, right) => {
    const pixelDifference = right.width * right.height - left.width * left.height;
    return pixelDifference || right.bandwidth - left.bandwidth;
  });
  const selected = variants[0];
  if (hasExternalAudioRendition(text, selected.audioGroup)) {
    throw new VideoSaverError(
      'UNSUPPORTED_HLS',
      '首版暂不支持视频与音频分开的 HLS 独立音轨。',
    );
  }
  validateAdvertisedCodecs(selected.codecs);
  return selected;
}

function parseMediaPlaylist(text, baseUrl) {
  requireM3u8Header(text);
  const lines = splitPlaylistLines(text);
  const upper = lines.map((line) => line.trim().toUpperCase());

  const forbidden = [
    ['#EXT-X-KEY', '加密 HLS（EXT-X-KEY）'],
    ['#EXT-X-SESSION-KEY', '加密 HLS（EXT-X-SESSION-KEY）'],
    ['#EXT-X-MAP', '分段 MP4（EXT-X-MAP）'],
    ['#EXT-X-BYTERANGE', '字节范围分片（EXT-X-BYTERANGE）'],
    ['#EXT-X-GAP', '缺口分片（EXT-X-GAP）'],
    ['#EXT-X-I-FRAMES-ONLY', '仅 I 帧清单（EXT-X-I-FRAMES-ONLY）'],
    ['#EXT-X-DEFINE', '变量替换（EXT-X-DEFINE）'],
  ];
  for (const [prefix, description] of forbidden) {
    if (upper.some((line) => line.startsWith(prefix))) {
      throw new VideoSaverError('UNSUPPORTED_HLS', `首版暂不支持${description}。`);
    }
  }

  if (upper.some((line) => line.startsWith('#EXT-X-PART:') || line.startsWith('#EXT-X-PRELOAD-HINT:'))) {
    throw new VideoSaverError('UNSUPPORTED_HLS', '首版暂不支持低延迟 HLS 分片。');
  }

  const endList = upper.includes('#EXT-X-ENDLIST');
  const playlistTypeLine = upper.find((line) => line.startsWith('#EXT-X-PLAYLIST-TYPE:'));
  const playlistType = playlistTypeLine ? playlistTypeLine.slice(playlistTypeLine.indexOf(':') + 1).trim() : '';
  if (!endList) {
    throw new VideoSaverError('LIVE_NOT_SUPPORTED', '首版只下载已经结束并带有 ENDLIST 的点播 HLS。');
  }
  if (playlistType && !['VOD', 'EVENT'].includes(playlistType)) {
    throw new VideoSaverError('UNSUPPORTED_HLS', `不支持的 HLS 播放清单类型：${playlistType}。`);
  }

  const segments = [];
  let duration = 0;
  let pendingDuration = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed) continue;
    if (trimmed.toUpperCase().startsWith('#EXTINF:')) {
      const numeric = Number.parseFloat(trimmed.slice(trimmed.indexOf(':') + 1));
      pendingDuration = Number.isFinite(numeric) && numeric >= 0 ? numeric : 0;
      continue;
    }
    if (trimmed.startsWith('#')) continue;

    const segmentUrl = resolveHttpsChildUrl(trimmed, baseUrl, `第 ${segments.length + 1} 个分片`);
    segments.push({
      index: segments.length,
      lineIndex: index,
      url: segmentUrl,
      duration: pendingDuration,
      // This first release accepts classic MPEG-TS HLS only (EXT-X-MAP/fMP4 is rejected).
      // Keeping the .ts extension also satisfies FFmpeg's HLS safety checks.
      fileName: `${String(segments.length).padStart(8, '0')}.ts`,
    });
    duration += pendingDuration;
    pendingDuration = 0;
  }

  if (segments.length === 0) {
    throw new VideoSaverError('INVALID_PLAYLIST', '媒体清单中没有视频分片。');
  }

  return { lines, segments, duration, endList, playlistType: playlistType || 'VOD' };
}

const validateMediaPlaylist = parseMediaPlaylist;

function redactUrl(raw) {
  try {
    const parsed = new URL(raw);
    parsed.search = '';
    parsed.hash = '';
    return parsed.href;
  } catch {
    return '';
  }
}

function makeRequestHeaders(kind, referer) {
  const headers = {
    'user-agent': USER_AGENT,
    accept:
      kind === 'page'
        ? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        : 'application/vnd.apple.mpegurl,application/x-mpegURL,text/plain,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.7',
    'accept-encoding': 'identity',
  };
  if (referer) headers.referer = referer;
  return headers;
}

function combinedSignal(...signals) {
  const usable = signals.filter(Boolean);
  if (usable.length === 0) return undefined;
  if (usable.length === 1) return usable[0];
  return AbortSignal.any(usable);
}

async function fetchResponse(url, options = {}) {
  let currentUrl = normaliseHttpsUrl(url, '请求网址').href;
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const timeoutSignal = AbortSignal.timeout(options.timeoutMs || REQUEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: makeRequestHeaders(options.kind || 'playlist', options.referer),
        signal: combinedSignal(options.signal, timeoutSignal),
      });
    } catch (error) {
      if (options.signal?.aborted) throw cancellationError();
      if (error?.name === 'TimeoutError' || timeoutSignal.aborted) {
        throw new VideoSaverError('NETWORK_TIMEOUT', '网络请求超时。', { cause: error });
      }
      throw new VideoSaverError('NETWORK_ERROR', `网络请求失败：${error.message}`, { cause: error });
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new VideoSaverError('NETWORK_ERROR', '服务器重定向缺少目标地址。');
      if (response.body) await response.body.cancel().catch(() => {});
      currentUrl = resolveHttpsChildUrl(location, currentUrl, '重定向地址');
      continue;
    }
    if (!response.ok) {
      if (response.body) await response.body.cancel().catch(() => {});
      throw new VideoSaverError('HTTP_ERROR', `服务器返回 HTTP ${response.status}。`);
    }
    return { response, finalUrl: currentUrl, timeoutSignal };
  }
  throw new VideoSaverError('NETWORK_ERROR', '服务器重定向次数过多。');
}

async function fetchText(url, options = {}) {
  const { response, finalUrl, timeoutSignal } = await fetchResponse(url, options);
  const declaredLength = Number(response.headers.get('content-length') || 0);
  if (declaredLength > MAX_PLAYLIST_BYTES) {
    if (response.body) await response.body.cancel().catch(() => {});
    throw new VideoSaverError('PLAYLIST_TOO_LARGE', '播放清单异常大，已停止处理。');
  }

  if (!response.body) {
    throw new VideoSaverError('NETWORK_ERROR', '服务器响应缺少正文。');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_PLAYLIST_BYTES) {
        await reader.cancel().catch(() => {});
        throw new VideoSaverError('PLAYLIST_TOO_LARGE', '播放清单异常大，已停止处理。');
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    if (error instanceof VideoSaverError) throw error;
    if (options.signal?.aborted) throw cancellationError();
    if (error?.name === 'TimeoutError' || timeoutSignal.aborted) {
      throw new VideoSaverError('NETWORK_TIMEOUT', '网络请求超时。', { cause: error });
    }
    throw new VideoSaverError('NETWORK_ERROR', `读取服务器响应失败：${error.message}`, { cause: error });
  } finally {
    reader.releaseLock();
  }
  return { text: Buffer.concat(chunks, length).toString('utf8'), finalUrl };
}

async function resolveFreeOkPage(pageUrl, signal) {
  const page = await fetchText(pageUrl, { kind: 'page', signal });
  const redirected = classifyInputUrl(page.finalUrl);
  if (redirected.kind !== 'page' || redirected.provider !== 'freeokk') {
    throw new VideoSaverError('UNSAFE_REDIRECT', 'FreeOK 页面重定向到了不受支持的地址。');
  }

  const player = extractAssignedObject(page.text, 'player_aaaa');
  const encrypt = deepFindValue(player, 'encrypt');
  if (!(encrypt === 0 || encrypt === '0')) {
    throw new VideoSaverError('ENCRYPTED_SOURCE', '首版只支持 encrypt=0 的未加密视频源。');
  }
  const source = deepFindString(player, 'url');
  if (!source) throw new VideoSaverError('PAGE_PARSE_FAILED', '播放器数据中没有视频地址。');

  const decodedSource = decodeHtmlEntities(source).replace(/\\\//g, '/').trim();
  const playlist = normaliseHttpsUrl(decodedSource, '视频源地址');
  if (!/\.m3u8$/i.test(playlist.pathname)) {
    throw new VideoSaverError('UNSUPPORTED_SOURCE', 'FreeOK 页面中的视频源不是 HLS .m3u8。');
  }

  const title =
    deepFindString(player, 'vod_name') ||
    extractAssignedString(page.text, 'vod_name') ||
    parseHtmlTitle(page.text) ||
    'video';
  const part =
    deepFindString(player, 'vod_part') || extractAssignedString(page.text, 'vod_part') || '';

  return {
    sourceUrl: page.finalUrl,
    playlistUrl: playlist.href,
    title: decodeHtmlEntities(title).trim(),
    part: decodeHtmlEntities(part).trim(),
    referer: page.finalUrl,
  };
}

function titleFromPlaylistUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  const pieces = parsed.pathname.split('/').filter(Boolean);
  let candidate = pieces.at(-1) || 'video';
  candidate = candidate.replace(/\.m3u8$/i, '');
  if (/^(index|master|playlist|mixed)$/i.test(candidate) && pieces.length > 1) {
    candidate = pieces.at(-2);
  }
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // Keep the original path component when percent escapes are malformed.
  }
  return candidate || 'video';
}

async function resolveInput(input, signal, titleOverride) {
  if (input.kind === 'page') return resolveFreeOkPage(input.url, signal);
  return {
    sourceUrl: input.url,
    playlistUrl: input.url,
    title: titleOverride || titleFromPlaylistUrl(input.url),
    part: '',
    referer: '',
  };
}

async function resolveMediaPlaylist(initialUrl, signal, referer) {
  let currentUrl = initialUrl;
  let selected = { width: 0, height: 0, bandwidth: 0, codecs: '' };
  const visited = new Set();

  for (let depth = 0; depth < 5; depth += 1) {
    if (visited.has(currentUrl)) {
      throw new VideoSaverError('INVALID_PLAYLIST', 'HLS 清单发生循环引用。');
    }
    visited.add(currentUrl);
    const loaded = await fetchText(currentUrl, { kind: 'playlist', signal, referer });
    currentUrl = loaded.finalUrl;
    requireM3u8Header(loaded.text);
    const variant = selectHighestVariant(loaded.text, currentUrl);
    if (!variant) {
      return {
        playlistUrl: currentUrl,
        playlistText: loaded.text,
        variant: selected,
      };
    }
    selected = variant;
    currentUrl = variant.url;
  }
  throw new VideoSaverError('INVALID_PLAYLIST', 'HLS 主清单嵌套层级过深。');
}

function cancellationError() {
  return new VideoSaverError('CANCELLED', '下载已取消。');
}

function throwIfCancelled(signal) {
  if (signal?.aborted) throw cancellationError();
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancellationError());
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(cancellationError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

function safeConcurrency(value) {
  const parsed = Number.parseInt(value || DEFAULT_CONCURRENCY, 10);
  return Math.min(12, Math.max(8, Number.isFinite(parsed) ? parsed : DEFAULT_CONCURRENCY));
}

async function createJobTemp() {
  const base = path.resolve(os.tmpdir(), APP_NAME);
  await fsp.mkdir(base, { recursive: true });
  const jobDir = await fsp.mkdtemp(path.join(base, 'job-'));
  const token = randomBytes(24).toString('hex');
  const marker = {
    app: APP_NAME,
    version: VERSION,
    token,
    pid: process.pid,
    createdAt: new Date().toISOString(),
    directory: path.resolve(jobDir),
  };
  await fsp.writeFile(path.join(jobDir, '.videosaver-job.json'), JSON.stringify(marker), {
    encoding: 'utf8',
    flag: 'wx',
  });
  await fsp.mkdir(path.join(jobDir, 'segments'));
  return { base, jobDir: path.resolve(jobDir), token };
}

async function safeCleanupJob(temp) {
  if (!temp) return;
  const base = path.resolve(temp.base);
  const jobDir = path.resolve(temp.jobDir);
  const root = path.parse(jobDir).root;
  const markerPath = path.join(jobDir, '.videosaver-job.json');

  if (jobDir === root || path.dirname(jobDir) !== base || !path.basename(jobDir).startsWith('job-')) {
    throw new VideoSaverError('UNSAFE_CLEANUP', '临时目录安全校验失败，未执行清理。');
  }

  let marker;
  try {
    const markerStat = await fsp.lstat(markerPath);
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) throw new Error('marker type');
    marker = JSON.parse(await fsp.readFile(markerPath, 'utf8'));
  } catch {
    throw new VideoSaverError('UNSAFE_CLEANUP', '临时目录标记缺失，未执行清理。');
  }

  if (
    marker.app !== APP_NAME ||
    marker.version !== VERSION ||
    marker.token !== temp.token ||
    path.resolve(marker.directory) !== jobDir
  ) {
    throw new VideoSaverError('UNSAFE_CLEANUP', '临时目录标记不匹配，未执行清理。');
  }

  const realBase = await fsp.realpath(base);
  const realJob = await fsp.realpath(jobDir);
  if (path.dirname(realJob) !== realBase) {
    throw new VideoSaverError('UNSAFE_CLEANUP', '临时目录真实路径越界，未执行清理。');
  }
  await fsp.rm(realJob, { recursive: true, force: false });
  try {
    await fsp.rmdir(base);
  } catch (error) {
    if (!['ENOTEMPTY', 'ENOENT'].includes(error.code)) throw error;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM still means a process with this PID exists, but is owned elsewhere.
    return error && error.code === 'EPERM';
  }
}

/** Remove only abandoned, strongly marked task directories from earlier runs. */
async function cleanupAbandonedJobs() {
  const base = path.resolve(os.tmpdir(), APP_NAME);
  let entries;
  try {
    entries = await fsp.readdir(base, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    return;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('job-')) continue;
    const jobDir = path.resolve(base, entry.name);
    if (path.dirname(jobDir) !== base) continue;
    const markerPath = path.join(jobDir, '.videosaver-job.json');

    try {
      const markerStat = await fsp.lstat(markerPath);
      if (!markerStat.isFile() || markerStat.isSymbolicLink()) continue;
      const marker = JSON.parse(await fsp.readFile(markerPath, 'utf8'));
      if (
        marker.app !== APP_NAME ||
        marker.version !== VERSION ||
        typeof marker.token !== 'string' ||
        marker.token.length < 32 ||
        path.resolve(marker.directory || '') !== jobDir ||
        isProcessAlive(Number(marker.pid))
      ) {
        continue;
      }

      const realBase = await fsp.realpath(base);
      const realJob = await fsp.realpath(jobDir);
      if (path.dirname(realJob) !== realBase) continue;
      await fsp.rm(realJob, { recursive: true, force: false });
    } catch {
      // A locked or malformed directory is left untouched instead of broadening cleanup.
    }
  }

  try {
    await fsp.rmdir(base);
  } catch (error) {
    if (!error || !['ENOTEMPTY', 'ENOENT'].includes(error.code)) return;
  }
}

class ProgressTracker {
  constructor(total) {
    this.total = total;
    this.completed = 0;
    this.completedBytes = 0;
    this.activeBytes = new Map();
    this.startedAt = Date.now();
    this.lastEmit = 0;
  }

  setActive(index, bytes) {
    this.activeBytes.set(index, bytes);
    this.report(false);
  }

  resetActive(index) {
    this.activeBytes.delete(index);
  }

  finish(index, bytes) {
    this.activeBytes.delete(index);
    this.completed += 1;
    this.completedBytes += bytes;
    this.report(true);
  }

  report(force) {
    const now = Date.now();
    if (!force && now - this.lastEmit < PROGRESS_INTERVAL_MS) return;
    this.lastEmit = now;
    let active = 0;
    for (const bytes of this.activeBytes.values()) active += bytes;
    const currentBytes = this.completedBytes + active;
    const elapsedSeconds = Math.max((now - this.startedAt) / 1000, 0.001);
    emit({
      type: 'progress',
      phase: 'download',
      completed: this.completed,
      total: this.total,
      bytes: currentBytes,
      percent: Number(((this.completed / this.total) * 100).toFixed(2)),
      speedBps: Math.round(currentBytes / elapsedSeconds),
    });
  }
}

async function downloadSegment(segment, destination, tracker, signal, referer) {
  const partial = `${destination}.part`;
  const maxAttempts = SEGMENT_RETRIES + 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    throwIfCancelled(signal);
    await fsp.rm(partial, { force: true }).catch(() => {});
    tracker.resetActive(segment.index);
    let bytesWritten = 0;

    try {
      const { response } = await fetchResponse(segment.url, {
        kind: 'segment',
        signal,
        referer,
        timeoutMs: 90_000,
      });
      const declaredLength = Number.parseInt(response.headers.get('content-length') || '0', 10) || 0;
      if (!response.body) throw new VideoSaverError('NETWORK_ERROR', '分片响应没有内容。');

      const counter = new Transform({
        transform(chunk, encoding, callback) {
          bytesWritten += chunk.length;
          tracker.setActive(segment.index, bytesWritten);
          callback(null, chunk);
        },
      });
      const output = fs.createWriteStream(partial, { flags: 'wx' });
      await pipeline(Readable.fromWeb(response.body), counter, output, { signal });
      if (bytesWritten <= 0) throw new VideoSaverError('EMPTY_SEGMENT', '下载到空分片。');
      if (declaredLength && declaredLength !== bytesWritten) {
        throw new VideoSaverError('TRUNCATED_SEGMENT', '分片长度与服务器声明不一致。');
      }
      await fsp.rename(partial, destination);
      tracker.finish(segment.index, bytesWritten);
      return;
    } catch (error) {
      tracker.resetActive(segment.index);
      await fsp.rm(partial, { force: true }).catch(() => {});
      if (signal.aborted) throw cancellationError();
      if (attempt >= maxAttempts) {
        throw new VideoSaverError(
          'SEGMENT_FAILED',
          `第 ${segment.index + 1} 个分片在 ${SEGMENT_RETRIES} 次重试后仍下载失败：${error.message}`,
          { cause: error },
        );
      }
      emit({
        type: 'retry',
        index: segment.index + 1,
        attempt,
        maxAttempts,
        url: redactUrl(segment.url),
        message: `第 ${segment.index + 1} 个分片下载失败，正在重试（${attempt}/${SEGMENT_RETRIES}）。`,
      });
      const jitter = Math.floor(Math.random() * 250);
      await delay(Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), 8_000) + jitter, signal);
    }
  }
}

async function downloadAllSegments(media, segmentsDir, concurrency, signal, referer) {
  const tracker = new ProgressTracker(media.segments.length);
  const failureController = new AbortController();
  const workerSignal = combinedSignal(signal, failureController.signal);
  let nextIndex = 0;
  let firstError;

  async function worker() {
    while (!firstError) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= media.segments.length) return;
      const segment = media.segments[index];
      try {
        await downloadSegment(
          segment,
          path.join(segmentsDir, segment.fileName),
          tracker,
          workerSignal,
          referer,
        );
      } catch (error) {
        if (!firstError) firstError = error;
        failureController.abort();
        return;
      }
    }
  }

  await Promise.allSettled(Array.from({ length: concurrency }, () => worker()));
  if (signal.aborted) throw cancellationError();
  if (firstError) throw firstError;
  tracker.report(true);
  return tracker.completedBytes;
}

function makeLocalPlaylist(media) {
  const rewritten = [...media.lines];
  for (const segment of media.segments) {
    rewritten[segment.lineIndex] = `segments/${segment.fileName}`;
  }
  return `${rewritten.join('\n').replace(/\n+$/g, '')}\n`;
}

async function ensureExecutable(filePath, displayName) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    throw new VideoSaverError('TOOLS_MISSING', `缺少 ${displayName}：${filePath}`);
  }
  if (!stat.isFile()) throw new VideoSaverError('TOOLS_MISSING', `${displayName} 路径不是文件。`);
}

async function resolveBundledTools() {
  // In the portable package downloader.js sits beside tools/.  Keeping the
  // source-layout candidates also makes local development and smoke checks
  // straightforward without changing the packaged layout.
  const candidateDirectories = [
    path.resolve(__dirname, 'tools'),
    path.resolve(__dirname, '..', 'tools'),
    path.resolve(__dirname, '..', 'vendor', 'ffmpeg'),
  ];
  for (const directory of candidateDirectories) {
    const ffmpegPath = path.join(directory, 'ffmpeg.exe');
    const ffprobePath = path.join(directory, 'ffprobe.exe');
    try {
      await Promise.all([
        ensureExecutable(ffmpegPath, 'ffmpeg.exe'),
        ensureExecutable(ffprobePath, 'ffprobe.exe'),
      ]);
      return { ffmpegPath, ffprobePath };
    } catch (error) {
      if (error.code !== 'TOOLS_MISSING') throw error;
    }
  }
  throw new VideoSaverError(
    'TOOLS_MISSING',
    '缺少 tools\\ffmpeg.exe 或 tools\\ffprobe.exe，请保留便携版的完整目录结构。',
  );
}

function shortToolError(stderr) {
  const cleaned = String(stderr || '').replace(/\r/g, '').trim();
  if (!cleaned) return '外部工具没有返回详细信息。';
  return cleaned.split('\n').slice(-8).join(' | ').slice(0, 1800);
}

async function runTool(executable, args, signal, activeProcessRef) {
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    activeProcessRef.current = child;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024);
    });

    const abort = () => child.kill('SIGTERM');
    signal.addEventListener('abort', abort, { once: true });
    child.once('error', (error) => {
      signal.removeEventListener('abort', abort);
      if (activeProcessRef.current === child) activeProcessRef.current = null;
      reject(new VideoSaverError('TOOL_START_FAILED', `无法启动 ${path.basename(executable)}：${error.message}`));
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (activeProcessRef.current === child) activeProcessRef.current = null;
      if (signal.aborted) {
        reject(cancellationError());
      } else if (code === 0) {
        resolve({ stderr });
      } else {
        reject(
          new VideoSaverError(
            'TOOL_FAILED',
            `${path.basename(executable)} 执行失败（退出码 ${code}）：${shortToolError(stderr)}`,
          ),
        );
      }
    });
  });
}

async function probeMedia(ffprobePath, inputPath, isPlaylist, signal, activeProcessRef) {
  const args = ['-v', 'error'];
  if (isPlaylist) {
    args.push('-allowed_extensions', 'ALL', '-protocol_whitelist', 'file,crypto,data');
  }
  args.push('-show_streams', '-show_format', '-of', 'json', inputPath);

  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(ffprobePath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeProcessRef.current = child;
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 8 * 1024 * 1024) child.kill('SIGTERM');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 128 * 1024) stderr = stderr.slice(-128 * 1024);
    });
    const abort = () => child.kill('SIGTERM');
    signal.addEventListener('abort', abort, { once: true });
    child.once('error', (error) => {
      signal.removeEventListener('abort', abort);
      if (activeProcessRef.current === child) activeProcessRef.current = null;
      reject(new VideoSaverError('TOOL_START_FAILED', `无法启动 ffprobe：${error.message}`));
    });
    child.once('close', (code) => {
      signal.removeEventListener('abort', abort);
      if (activeProcessRef.current === child) activeProcessRef.current = null;
      if (signal.aborted) return reject(cancellationError());
      if (code !== 0) {
        return reject(
          new VideoSaverError('VERIFY_FAILED', `ffprobe 检查失败：${shortToolError(stderr)}`),
        );
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new VideoSaverError('VERIFY_FAILED', 'ffprobe 返回了无效结果。'));
      }
    });
  });
}

function requireH264Aac(probe) {
  const streams = Array.isArray(probe?.streams) ? probe.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  if (!video || String(video.codec_name).toLowerCase() !== 'h264') {
    throw new VideoSaverError('UNSUPPORTED_CODEC', '首版无损封装仅支持 H.264 视频。');
  }
  if (!audio || String(audio.codec_name).toLowerCase() !== 'aac') {
    throw new VideoSaverError('UNSUPPORTED_CODEC', '首版无损封装仅支持 AAC 音频。');
  }
  return { video, audio };
}

async function reserveOutput(outputDir, rawBaseName) {
  await fsp.mkdir(outputDir, { recursive: true });
  const stat = await fsp.stat(outputDir);
  if (!stat.isDirectory()) throw new VideoSaverError('OUTPUT_INVALID', '输出位置不是文件夹。');

  const baseName = sanitizeFilename(rawBaseName);
  for (let number = 1; number < 100_000; number += 1) {
    const suffix = number === 1 ? '' : ` (${number})`;
    const stem = path.join(outputDir, `${baseName}${suffix}`);
    const finalPath = `${stem}.mp4`;
    const partPath = `${stem}.part.mp4`;
    const lockPath = `${stem}.videosaver.lock`;
    let handle;
    let createdLock = false;
    try {
      const token = randomBytes(24).toString('hex');
      handle = await fsp.open(lockPath, 'wx');
      createdLock = true;
      try {
        await handle.writeFile(
          JSON.stringify({
            app: APP_NAME,
            version: VERSION,
            token,
            pid: process.pid,
            createdAt: new Date().toISOString(),
            finalPath: path.resolve(finalPath),
            partPath: path.resolve(partPath),
            lockPath: path.resolve(lockPath),
          }),
          'utf8',
        );
      } finally {
        await handle.close();
        handle = null;
      }
      if (fs.existsSync(finalPath) || fs.existsSync(partPath)) {
        await fsp.rm(lockPath, { force: true });
        continue;
      }
      return { finalPath, partPath, lockPath };
    } catch (error) {
      if (handle) await handle.close().catch(() => {});
      if (createdLock) await fsp.rm(lockPath, { force: true }).catch(() => {});
      if (error.code === 'EEXIST') continue;
      throw new VideoSaverError('OUTPUT_ERROR', `无法预留输出文件：${error.message}`, { cause: error });
    }
  }
  throw new VideoSaverError('OUTPUT_ERROR', '同名文件过多，无法生成新的文件名。');
}

/** Remove only abandoned output reservations created by this app in one exact directory. */
async function cleanupAbandonedReservations(outputDir) {
  const directory = path.resolve(outputDir);
  let entries;
  try {
    entries = await fsp.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw new VideoSaverError('OUTPUT_ERROR', `无法检查输出目录：${error.message}`, { cause: error });
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.videosaver.lock')) continue;
    const lockPath = path.resolve(directory, entry.name);
    if (path.dirname(lockPath) !== directory) continue;

    try {
      const lockStat = await fsp.lstat(lockPath);
      if (!lockStat.isFile() || lockStat.isSymbolicLink()) continue;
      const marker = JSON.parse(await fsp.readFile(lockPath, 'utf8'));
      const expectedStem = lockPath.slice(0, -'.videosaver.lock'.length);
      const expectedFinal = path.resolve(`${expectedStem}.mp4`);
      const expectedPart = path.resolve(`${expectedStem}.part.mp4`);
      if (
        marker.app !== APP_NAME ||
        marker.version !== VERSION ||
        typeof marker.token !== 'string' ||
        marker.token.length < 32 ||
        path.resolve(marker.lockPath || '') !== lockPath ||
        path.resolve(marker.finalPath || '') !== expectedFinal ||
        path.resolve(marker.partPath || '') !== expectedPart ||
        path.dirname(expectedFinal) !== directory ||
        path.dirname(expectedPart) !== directory ||
        isProcessAlive(Number(marker.pid))
      ) {
        continue;
      }

      try {
        const partStat = await fsp.lstat(expectedPart);
        if (partStat.isFile() && !partStat.isSymbolicLink()) {
          await fsp.rm(expectedPart, { force: true });
        }
      } catch (error) {
        if (!error || error.code !== 'ENOENT') continue;
      }
      await fsp.rm(lockPath, { force: true });
    } catch {
      // Malformed, active, or locked reservations are left untouched.
    }
  }
}

function buildBaseName(title, part) {
  const cleanTitle = String(title || '').trim() || 'video';
  const cleanPart = String(part || '').trim();
  if (!cleanPart || cleanTitle.toLocaleLowerCase().includes(cleanPart.toLocaleLowerCase())) {
    return cleanTitle;
  }
  return `${cleanTitle}.${cleanPart}`;
}

async function verifyFastStart(filePath) {
  const handle = await fsp.open(filePath, 'r');
  try {
    const stat = await handle.stat();
    let offset = 0;
    let moov = -1;
    let mdat = -1;
    const header = Buffer.alloc(16);

    while (offset + 8 <= stat.size) {
      const { bytesRead } = await handle.read(header, 0, 16, offset);
      if (bytesRead < 8) break;
      let boxSize = header.readUInt32BE(0);
      const type = header.toString('ascii', 4, 8);
      let headerSize = 8;
      if (boxSize === 1) {
        if (bytesRead < 16) break;
        const extended = header.readBigUInt64BE(8);
        if (extended > BigInt(Number.MAX_SAFE_INTEGER)) break;
        boxSize = Number(extended);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = stat.size - offset;
      }
      if (boxSize < headerSize || offset + boxSize > stat.size) break;
      if (type === 'moov') moov = offset;
      if (type === 'mdat') {
        mdat = offset;
        break;
      }
      offset += boxSize;
    }
    if (moov < 0 || mdat < 0 || moov > mdat) {
      throw new VideoSaverError('VERIFY_FAILED', 'MP4 未通过快速起播（faststart）检查。');
    }
  } finally {
    await handle.close();
  }
}

function validateDuration(probe, expectedDuration) {
  const duration = Number.parseFloat(probe?.format?.duration || '0');
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new VideoSaverError('VERIFY_FAILED', '生成的 MP4 没有有效时长。');
  }
  if (expectedDuration > 0) {
    const tolerance = Math.max(8, Math.min(30, expectedDuration * 0.005));
    if (Math.abs(duration - expectedDuration) > tolerance) {
      throw new VideoSaverError(
        'VERIFY_FAILED',
        `MP4 时长检查失败（清单 ${expectedDuration.toFixed(3)} 秒，文件 ${duration.toFixed(3)} 秒）。`,
      );
    }
  }
  return duration;
}

function parseCli(argv, environment) {
  const knownModes = new Set(['download', 'inspect', 'smoke']);
  let mode = 'download';
  let urlFromArgs = '';
  let outputFromArgs = '';

  if (argv[0] && knownModes.has(argv[0].toLowerCase())) {
    mode = argv[0].toLowerCase();
    urlFromArgs = argv[1] || '';
    outputFromArgs = argv[2] || '';
  } else {
    urlFromArgs = argv[0] || '';
    outputFromArgs = argv[1] || '';
  }

  return {
    mode,
    url: environment.VIDEOSAVER_URL || urlFromArgs,
    output: environment.VIDEOSAVER_OUTPUT || environment.OUTPUT || outputFromArgs || process.cwd(),
    title: environment.VIDEOSAVER_TITLE || '',
    concurrency: safeConcurrency(environment.VIDEOSAVER_CONCURRENCY),
  };
}

function runSmokeChecks() {
  const checks = [];
  const assert = (condition, name) => {
    if (!condition) throw new VideoSaverError('SMOKE_FAILED', `冒烟测试失败：${name}`);
    checks.push(name);
  };

  const page = classifyInputUrl('https://www.freeokk.pro/play/53750-3-1.html');
  assert(page.kind === 'page' && page.provider === 'freeokk', 'FreeOK URL 分类');
  const hls = classifyInputUrl('https://cdn.example.test/path/master.m3u8?token=abc');
  assert(hls.kind === 'hls', '直接 HLS URL 分类');
  const nested = extractAssignedObject(
    '<script>const player_aaaa = {"outer":{"url":"https://cdn.example/x.m3u8"},"encrypt":0};</script>',
  );
  assert(deepFindString(nested, 'url') === 'https://cdn.example/x.m3u8', '嵌套播放器 JSON');
  const variant = selectHighestVariant(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080\nhigh.m3u8\n',
    'https://cdn.example/master.m3u8',
  );
  assert(variant.width === 1920 && variant.url.endsWith('/high.m3u8'), '最高画质选择');
  const media = parseMediaPlaylist(
    '#EXTM3U\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:5,\na.ts?x=1\n#EXT-X-DISCONTINUITY\n#EXTINF:6,\nb.ts?x=2\n#EXT-X-ENDLIST\n',
    'https://cdn.example/media/list.m3u8',
  );
  assert(media.segments.length === 2 && media.duration === 11, '点播媒体清单');
  assert(sanitizeFilename('a:b/c?') === 'a-b-c-', 'Windows 文件名清理');
  return checks;
}

async function inspectJob(config, controller) {
  status('resolve', '正在解析网址…');
  const classified = classifyInputUrl(config.url);
  const source = await resolveInput(classified, controller.signal, config.title);
  status('playlist', '正在读取并选择最高画质…');
  const resolved = await resolveMediaPlaylist(source.playlistUrl, controller.signal, source.referer);
  const media = parseMediaPlaylist(resolved.playlistText, resolved.playlistUrl);
  const data = {
    title: source.title,
    part: source.part,
    sourceUrl: source.sourceUrl,
    playlistUrl: resolved.playlistUrl,
    duration: media.duration,
    segments: media.segments.length,
    width: resolved.variant.width || 0,
    height: resolved.variant.height || 0,
    bandwidth: resolved.variant.bandwidth || 0,
  };
  emit({ type: 'metadata', ...data });
  emit({
    type: 'complete',
    mode: 'inspect',
    path: null,
    fileName: null,
    size: 0,
    duration: data.duration,
    title: data.title,
    part: data.part,
  });
}

async function downloadJob(config, controller, activeProcessRef) {
  let temp;
  let reservation;
  let completed = false;
  let cleanupError;
  let result;

  try {
    status('resolve', '正在解析网址…');
    const classified = classifyInputUrl(config.url);
    const source = await resolveInput(classified, controller.signal, config.title);
    status('playlist', '正在读取并选择最高画质…');
    const resolved = await resolveMediaPlaylist(source.playlistUrl, controller.signal, source.referer);
    const media = parseMediaPlaylist(resolved.playlistText, resolved.playlistUrl);
    emit({
      type: 'metadata',
      title: source.title,
      part: source.part,
      sourceUrl: source.sourceUrl,
      playlistUrl: resolved.playlistUrl,
      duration: media.duration,
      segments: media.segments.length,
      width: resolved.variant.width || 0,
      height: resolved.variant.height || 0,
      bandwidth: resolved.variant.bandwidth || 0,
    });

    const outputDirectory = path.resolve(config.output);
    await fsp.mkdir(outputDirectory, { recursive: true });
    await cleanupAbandonedReservations(outputDirectory);
    const tools = await resolveBundledTools();
    reservation = await reserveOutput(
      outputDirectory,
      buildBaseName(source.title, source.part),
    );

    temp = await createJobTemp();
    const localPlaylist = path.join(temp.jobDir, 'local.m3u8');
    await fsp.writeFile(localPlaylist, makeLocalPlaylist(media), 'utf8');

    status('download', `正在下载 ${media.segments.length} 个视频分片…`);
    await downloadAllSegments(
      media,
      path.join(temp.jobDir, 'segments'),
      config.concurrency,
      controller.signal,
      source.referer || resolved.playlistUrl,
    );
    throwIfCancelled(controller.signal);

    status('verify', '正在检查源视频编码…');
    const sourceProbe = await probeMedia(
      tools.ffprobePath,
      localPlaylist,
      true,
      controller.signal,
      activeProcessRef,
    );
    requireH264Aac(sourceProbe);

    status('remux', '正在无损封装为 MP4…');
    await runTool(
      tools.ffmpegPath,
      [
        '-hide_banner',
        '-nostdin',
        '-loglevel',
        'error',
        '-y',
        '-allowed_extensions',
        'ALL',
        '-protocol_whitelist',
        'file,crypto,data',
        '-i',
        localPlaylist,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0',
        '-c',
        'copy',
        '-bsf:a',
        'aac_adtstoasc',
        '-movflags',
        '+faststart',
        '-avoid_negative_ts',
        'make_zero',
        reservation.partPath,
      ],
      controller.signal,
      activeProcessRef,
    );

    status('verify', '正在执行完整文件检查…');
    const outputProbe = await probeMedia(
      tools.ffprobePath,
      reservation.partPath,
      false,
      controller.signal,
      activeProcessRef,
    );
    requireH264Aac(outputProbe);
    const outputDuration = validateDuration(outputProbe, media.duration);
    await verifyFastStart(reservation.partPath);
    await runTool(
      tools.ffmpegPath,
      [
        '-hide_banner',
        '-nostdin',
        '-v',
        'error',
        '-i',
        reservation.partPath,
        '-map',
        '0',
        '-c',
        'copy',
        '-f',
        'null',
        process.platform === 'win32' ? 'NUL' : '/dev/null',
      ],
      controller.signal,
      activeProcessRef,
    );
    throwIfCancelled(controller.signal);

    await fsp.rename(reservation.partPath, reservation.finalPath);
    completed = true;
    const finalStat = await fsp.stat(reservation.finalPath);
    result = {
      type: 'complete',
      mode: 'download',
      path: reservation.finalPath,
      fileName: path.basename(reservation.finalPath),
      size: finalStat.size,
      duration: outputDuration,
      title: source.title,
      part: source.part,
    };
  } finally {
    status('cleanup', '正在安全清理临时文件…');
    if (reservation) {
      if (!completed) await fsp.rm(reservation.partPath, { force: true }).catch(() => {});
      await fsp.rm(reservation.lockPath, { force: true }).catch(() => {});
    }
    if (temp) {
      try {
        await safeCleanupJob(temp);
      } catch (error) {
        cleanupError = error;
      }
    }
    if (cleanupError) {
      const cleanupMessage = `临时文件未能完全清理：${cleanupError.message}`;
      emit({ type: 'warning', code: cleanupError.code || 'CLEANUP_WARNING', message: cleanupMessage });
      if (result) result.cleanupWarning = cleanupMessage;
    }
  }

  emit(result);
}

function installCancellationInput(controller, activeProcessRef) {
  process.stdin.setEncoding('utf8');
  let buffered = '';
  const onData = (chunk) => {
    buffered += chunk;
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() || '';
    for (const line of lines) {
      if (line.trim().toLowerCase() === 'cancel' && !controller.signal.aborted) {
        controller.abort();
        activeProcessRef.current?.kill('SIGTERM');
      }
    }
  };
  const onSigint = () => {
    if (!controller.signal.aborted) controller.abort();
    activeProcessRef.current?.kill('SIGTERM');
  };
  process.stdin.on('data', onData);
  process.on('SIGINT', onSigint);
  return () => {
    process.stdin.off('data', onData);
    process.off('SIGINT', onSigint);
    process.stdin.pause();
  };
}

async function main() {
  const config = parseCli(process.argv.slice(2), process.env);
  if (config.mode === 'smoke') {
    status('smoke', '正在运行内部冒烟测试…');
    const checks = runSmokeChecks();
    emit({ type: 'complete', mode: 'smoke', ok: true, checks: checks.length });
    return;
  }
  if (!config.url) {
    throw new VideoSaverError('URL_REQUIRED', '请粘贴一个视频网址。');
  }

  const controller = new AbortController();
  const activeProcessRef = { current: null };
  const disposeCancellationInput = installCancellationInput(controller, activeProcessRef);
  try {
    if (config.mode === 'inspect') {
      await inspectJob(config, controller);
    } else {
      await cleanupAbandonedJobs();
      await downloadJob(config, controller, activeProcessRef);
    }
  } finally {
    disposeCancellationInput();
  }
}

if (require.main === module) {
  main().catch((error) => {
    const code = error instanceof VideoSaverError ? error.code : 'INTERNAL_ERROR';
    const message = error instanceof Error ? error.message : String(error);
    emit({ type: 'error', code, message });
    process.exitCode = code === 'CANCELLED' ? 2 : 1;
  });
}

module.exports = {
  VideoSaverError,
  buildBaseName,
  classifyInputUrl,
  cleanupAbandonedJobs,
  cleanupAbandonedReservations,
  deepFindString,
  deepFindValue,
  extractAssignedObject,
  extractAssignedString,
  parseAttributeList,
  parseMediaPlaylist,
  sanitizeFilename,
  selectHighestVariant,
  validateAdvertisedCodecs,
  validateMediaPlaylist,
};
