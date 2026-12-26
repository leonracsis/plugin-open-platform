import http from 'node:http';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSpeechClient, MAX_TRANSCRIBE_BODY_BYTES, parseTranscription } from './transcribe.js';

const GOOGLE_URL = 'https://translation.googleapis.com/language/translate/v2';
const LANGUAGE_CODES = Object.freeze({
  en: 'en', es: 'es', fr: 'fr', nl: 'nl', fil: 'fil',
  pt: 'pt', zh: 'zh-CN', ja: 'ja',
});
const MAX_BODY_BYTES = 16 * 1024;
const DAILY_LIMIT = 50;
const DEFAULT_ORIGINS = ['http://127.0.0.1:4173', 'http://localhost:4173', 'tauri://localhost'];
const directory = path.dirname(fileURLToPath(import.meta.url));

// Desktop Studio serves its plugin WebView from a loopback port assigned at startup.
// Match only this host and the macOS ephemeral port range, then echo the exact origin.
function isDesktopStudioOrigin(origin) {
  const match = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})$/.exec(origin);
  if (!match) return false;
  const port = Number(match[1]);
  return port >= 49152 && port <= 65535;
}

function safeOriginForLog(origin) {
  if (origin === undefined) return '(none)';
  if (origin === 'null') return 'null';
  try {
    const parsed = new URL(origin);
    return parsed.username || parsed.password ? '(redacted)' : `${parsed.protocol}//${parsed.host}`;
  } catch { return '(invalid)'; }
}

function json(response, status, body, headers = {}) {
  const encoded = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(encoded),
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(encoded);
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error('Request body too large');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON');
    error.status = 400;
    throw error;
  }
}

function validPayload(value) {
  return value && !Array.isArray(value) && typeof value === 'object' &&
    typeof value.text === 'string' && value.text.trim().length > 0 &&
    Array.from(value.text).length <= 1000 &&
    typeof value.source === 'string' &&
    typeof value.target === 'string' &&
    Object.hasOwn(LANGUAGE_CODES, value.source) &&
    Object.hasOwn(LANGUAGE_CODES, value.target) &&
    value.source !== value.target;
}

export function createQuota(file, now = () => new Date(), dailyLimit = DAILY_LIMIT) {
  return {
    reserve() {
      const day = now().toISOString().slice(0, 10);
      let state = { day, count: 0 };
      try {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof saved.day !== 'string' || !Number.isInteger(saved.count) ||
            saved.count < 0 || saved.count > dailyLimit) {
          throw new Error('Invalid quota state');
        }
        if (saved.day === day) state = saved;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (state.count >= dailyLimit) return false;
      state.count += 1;
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, file);
      } finally {
        try { fs.unlinkSync(temporary); } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
      }
      return true;
    },
  };
}

export function createServer({
  apiKey = process.env.GOOGLE_TRANSLATE_API_KEY,
  allowedOrigins = DEFAULT_ORIGINS,
  allowDesktopStudioOrigin = allowedOrigins === DEFAULT_ORIGINS,
  diagnosticLog = process.env.MEMO_TRANSLATE_DIAGNOSTICS === '1'
    ? (record) => process.stdout.write(`[MemoTranslate CORS] ${JSON.stringify(record)}\n`) : null,
  quota = createQuota(path.join(directory, '.data', 'quota.json')),
  transcriptionQuota = createQuota(path.join(directory, '.data', 'transcription-quota.json'), () => new Date(), 30),
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  speechClient = createSpeechClient({ fetchImpl, timeoutMs }),
} = {}) {
  if (!apiKey || typeof apiKey !== 'string') throw new Error('GOOGLE_TRANSLATE_API_KEY is required');
  const origins = new Set(allowedOrigins);
  return http.createServer(async (request, response) => {
    const origin = request.headers.origin;
    const allowed = origin === undefined || origins.has(origin) ||
      (allowDesktopStudioOrigin && isDesktopStudioOrigin(origin));
    if (diagnosticLog && (request.url === '/translate' || request.url === '/transcribe')) {
      diagnosticLog({ method: request.method, origin: safeOriginForLog(origin),
        cors: allowed ? 'allowed' : 'denied' });
    }
    if (!allowed) {
      json(response, 403, { error: 'Origin not allowed' });
      return;
    }
    const cors = origin === undefined ? {} : {
      'Access-Control-Allow-Origin': origin,
      'Vary': 'Origin',
    };
    if (request.url !== '/translate' && request.url !== '/transcribe') {
      json(response, 404, { error: 'Not found' }, cors);
      return;
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        ...cors,
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
      });
      response.end();
      return;
    }
    if (request.method !== 'POST') {
      json(response, 405, { error: 'Method not allowed' }, { ...cors, Allow: 'POST, OPTIONS' });
      return;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? '')) {
      json(response, 415, { error: 'Content-Type must be application/json' }, cors);
      return;
    }
    let payload;
    try {
      payload = await readJson(request, request.url === '/transcribe' ? MAX_TRANSCRIBE_BODY_BYTES : MAX_BODY_BYTES);
    } catch (error) {
      json(response, error.status ?? 400, { error: error.status === 413 ? 'Request body too large' : 'Invalid JSON' }, cors);
      return;
    }
    if (request.url === '/transcribe') {
      let recording;
      try { recording = parseTranscription(payload); }
      catch (error) { json(response, error.status ?? 400, { error: error.message }, cors); return; }
      try {
        if (!transcriptionQuota.reserve()) {
          json(response, 429, { error: 'Daily transcription limit reached' }, cors);
          return;
        }
      } catch {
        json(response, 503, { error: 'Transcription quota unavailable' }, cors);
        return;
      }
      try {
        const transcript = await speechClient(recording);
        json(response, 200, { transcript }, cors);
      } catch (error) {
        const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        json(response, timedOut ? 504 : error?.status ?? 502,
          { error: timedOut ? 'Speech provider timed out' : error?.status ? error.message : 'Speech provider unavailable' }, cors);
      }
      return;
    }
    if (!validPayload(payload)) {
      json(response, 400, { error: 'Expected nonempty text (max 1000 characters) and distinct supported source/target languages' }, cors);
      return;
    }
    try {
      if (!quota.reserve()) {
        json(response, 429, { error: 'Daily translation limit reached' }, cors);
        return;
      }
    } catch {
      json(response, 503, { error: 'Translation quota unavailable' }, cors);
      return;
    }
    try {
      const upstream = await fetchImpl(GOOGLE_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          q: payload.text,
          source: LANGUAGE_CODES[payload.source],
          target: LANGUAGE_CODES[payload.target],
          format: 'text',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!upstream.ok) {
        json(response, 502, { error: 'Translation provider failed' }, cors);
        return;
      }
      const data = await upstream.json();
      const translatedText = data?.data?.translations?.[0]?.translatedText;
      if (typeof translatedText !== 'string') {
        json(response, 502, { error: 'Invalid translation provider response' }, cors);
        return;
      }
      json(response, 200, { translatedText }, cors);
    } catch (error) {
      json(response, error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 504 : 502,
        { error: error?.name === 'TimeoutError' || error?.name === 'AbortError'
          ? 'Translation provider timed out' : 'Translation provider unavailable' }, cors);
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const portText = process.env.MEMO_TRANSLATE_PORT ?? '8765';
  const port = Number(portText);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid MEMO_TRANSLATE_PORT');
  const origins = process.env.MEMO_TRANSLATE_ALLOWED_ORIGINS;
  const server = createServer({
    allowedOrigins: origins === undefined ? DEFAULT_ORIGINS : origins.split(',').map((s) => s.trim()).filter(Boolean),
  });
  server.listen(port, '127.0.0.1', () => {
    process.stdout.write(`MemoTranslate backend listening at http://127.0.0.1:${port}\n`);
  });
}
