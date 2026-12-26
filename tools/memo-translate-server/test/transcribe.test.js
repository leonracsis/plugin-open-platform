import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { createQuota, createServer } from '../server.js';
import { createSpeechClient, parseTranscription, SPEECH_LANGUAGES } from '../transcribe.js';

const cleanup = [];
afterEach(async () => { while (cleanup.length) await cleanup.pop()(); });

function page(payload, granule, serial, sequence, flags) {
  const data = Buffer.from(payload);
  const segments = [];
  for (let remaining = data.length; remaining >= 255; remaining -= 255) segments.push(255);
  segments.push(data.length % 255);
  const buffer = Buffer.alloc(27 + segments.length + data.length);
  buffer.write('OggS'); buffer[5] = flags;
  buffer.writeBigUInt64LE(BigInt(granule), 6);
  buffer.writeUInt32LE(serial, 14); buffer.writeUInt32LE(sequence, 18);
  buffer[26] = segments.length;
  buffer.set(segments, 27); buffer.set(data, 27 + segments.length);
  let crc = 0;
  for (const byte of buffer) {
    crc ^= byte << 24;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
  }
  buffer.writeUInt32LE(crc, 22);
  return buffer;
}

function pageOffsets(buffer) {
  const offsets = [];
  for (let offset = 0; offset < buffer.length;) {
    offsets.push(offset);
    const segments = buffer.subarray(offset + 27, offset + 27 + buffer[offset + 26]);
    offset += 27 + segments.length + segments.reduce((sum, length) => sum + length, 0);
  }
  return offsets;
}

function fixChecksum(buffer, offset) {
  const segments = buffer.subarray(offset + 27, offset + 27 + buffer[offset + 26]);
  const end = offset + 27 + segments.length + segments.reduce((sum, length) => sum + length, 0);
  buffer.writeUInt32LE(0, offset + 22);
  let crc = 0;
  for (let index = offset; index < end; index++) {
    crc ^= buffer[index] << 24;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0)) >>> 0;
  }
  buffer.writeUInt32LE(crc, offset + 22);
}

const realAudio = (name) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

function audio(frames = 2) {
  const head = Buffer.alloc(19);
  head.write('OpusHead'); head[8] = 1; head[9] = 1; head.writeUInt16LE(312, 10); head.writeUInt32LE(16000, 12);
  const tags = Buffer.alloc(16); tags.write('OpusTags');
  const pages = [page(head, 0, 17, 0, 2), page(tags, 0, 17, 1, 0)];
  for (let i = 0; i < frames; i++) pages.push(page(Buffer.from([0x08, 0x01]), (i + 1) * 960, 17, i + 2, i === frames - 1 ? 4 : 0));
  return Buffer.concat(pages);
}

async function fixture(options = {}) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-speech-'));
  const quota = createQuota(path.join(temporary, 'translate.json'));
  const transcriptionQuota = createQuota(path.join(temporary, 'speech.json'), () => new Date(), 30);
  const { speechClientFactory, ...serverOptions } = options;
  const speechClient = speechClientFactory?.();
  const server = createServer({ apiKey: 'test-key', quota, transcriptionQuota, ...serverOptions,
    ...(speechClient ? { speechClient } : {}) });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/transcribe`;
  const post = (value, headers = {}) => fetch(url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(value) });
  return { url, post };
}

const valid = { language: 'en', audioBase64: audio().toString('base64') };

test('validates all language mappings and the Ogg clock', () => {
  assert.deepEqual(SPEECH_LANGUAGES, { en: 'en-US', es: 'es-ES', fr: 'fr-FR', nl: 'nl-NL',
    fil: 'fil-PH', pt: 'pt-PT', zh: 'cmn-Hans-CN', ja: 'ja-JP' });
  for (const language of Object.keys(SPEECH_LANGUAGES)) {
    assert.equal(parseTranscription({ ...valid, language }).durationMs, 33.5);
  }
  assert.equal(parseTranscription({ ...valid, audioBase64: audio(500).toString('base64') }).durationMs, 9993.5);
  assert.throws(() => parseTranscription({ ...valid, audioBase64: audio(501).toString('base64') }), { status: 413 });
});

test('accepts real FFmpeg Ogg Opus with grouped 20 ms packets and trimmed EOS', async () => {
  const recording = realAudio('ffmpeg-20ms-mono.ogg');
  const offsets = pageOffsets(recording);
  assert.equal(recording.readUInt16LE(offsets[0] + 27 + 1 + 10), 312);
  assert.equal(recording[offsets[2] + 26], 50); // 50 packets share one audio page.
  assert.equal(recording.readBigUInt64LE(offsets[2] + 6), 48000n);
  assert.equal(recording.readBigUInt64LE(offsets[3] + 6), 48312n);
  const payload = { language: 'en', audioBase64: recording.toString('base64') };
  assert.equal(parseTranscription(payload).durationMs, 1000);
  let calls = 0;
  const { post } = await fixture({ speechClient: async () => { calls++; return 'recognized'; } });
  const response = await post(payload);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { transcript: 'recognized' });
  assert.equal(calls, 1);
});

test('accepts standard 60 ms Opus packets and an exact 10-second FFmpeg file', () => {
  assert.equal(parseTranscription({ ...valid,
    audioBase64: realAudio('ffmpeg-60ms-mono.ogg').toString('base64') }).durationMs, 1000);
  assert.equal(parseTranscription({ ...valid,
    audioBase64: realAudio('ffmpeg-10s-mono.ogg').toString('base64') }).durationMs, 10000);
});

test('rejects malformed real Ogg pages and playback beyond 10 seconds', () => {
  const original = realAudio('ffmpeg-20ms-mono.ogg');
  const offsets = pageOffsets(original);
  const badSequence = Buffer.from(original);
  badSequence.writeUInt32LE(9, offsets[2] + 18);
  fixChecksum(badSequence, offsets[2]);
  assert.throws(() => parseTranscription({ ...valid, audioBase64: badSequence.toString('base64') }), { status: 400 });
  const badToc = Buffer.from(original);
  badToc[offsets[2] + 27 + badToc[offsets[2] + 26]] = 0x18; // 60 ms TOC, unchanged 20 ms granules.
  fixChecksum(badToc, offsets[2]);
  assert.throws(() => parseTranscription({ ...valid, audioBase64: badToc.toString('base64') }), { status: 400 });
  const over = realAudio('ffmpeg-10s-mono.ogg');
  const last = pageOffsets(over).at(-1);
  over.writeBigUInt64LE(over.readBigUInt64LE(last + 6) + 1n, last + 6);
  fixChecksum(over, last);
  assert.throws(() => parseTranscription({ ...valid, audioBase64: over.toString('base64') }), { status: 413 });
});

test('rejects malformed, oversized, non-Opus, and tampered audio before Google', async () => {
  let calls = 0;
  const { post } = await fixture({ speechClient: async () => { calls++; return 'ok'; } });
  const tampered = audio(); tampered[tampered.length - 1] ^= 1;
  for (const value of [{ ...valid, language: 'de' }, { ...valid, audioBase64: 'bad' },
    { ...valid, audioBase64: Buffer.from('not ogg').toString('base64') },
    { ...valid, audioBase64: tampered.toString('base64') }]) {
    assert.equal((await post(value)).status, 400);
  }
  assert.equal((await post({ ...valid, audioBase64: audio(501).toString('base64') })).status, 413);
  assert.equal((await post({ ...valid, audioBase64: 'A'.repeat(180 * 1024) })).status, 413);
  assert.equal(calls, 0);
});

test('missing ADC token does not prevent translation', async () => {
  const calls = [];
  const { post, url } = await fixture({
    speechClient: createSpeechClient({ auth: { getAccessToken: async () => null } }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('translation.googleapis.com')) return { ok: true,
        json: async () => ({ data: { translations: [{ translatedText: 'Hola' }] } }) };
      if (url.endsWith('/token')) return { ok: true, json: async () => ({ access_token: 'test-token', expires_in: 3600 }) };
      return { ok: true, json: async () => ({ results: [{ alternatives: [{ transcript: 'Hello' }] },
        { alternatives: [{ transcript: 'world' }] }] }) };
    },
  });
  // Missing speech credentials do not affect the existing translation endpoint.
  const response = await post(valid);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'Speech credentials are unavailable' });
  assert.equal(calls.length, 0);
  const translation = await fetch(url.replace('/transcribe', '/translate'), { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Hello', source: 'en', target: 'es' }) });
  assert.equal(translation.status, 200);
  assert.deepEqual(await translation.json(), { translatedText: 'Hola' });
});

test('uses ADC token for OGG_OPUS recognition and returns transcript', async () => {
  const calls = [];
  let authCalls = 0;
  const { post } = await fixture({ speechClientFactory: () => createSpeechClient({
    auth: { getAccessToken: async () => { authCalls++; return 'test-token'; } },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, json: async () => ({ results: [{ alternatives: [{ transcript: 'Hello world' }] }] }) };
    },
  }) });
  for (let i = 0; i < 2; i++) {
    const response = await post({ ...valid, language: 'zh' });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { transcript: 'Hello world' });
  }
  assert.equal(authCalls, 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://speech.googleapis.com/v1/speech:recognize');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-token');
  assert.deepEqual(JSON.parse(calls[0].init.body), { config: { encoding: 'OGG_OPUS',
    sampleRateHertz: 16000, languageCode: 'cmn-Hans-CN' }, audio: { content: valid.audioBase64 } });
});

test('caps accepted transcriptions at 30 per UTC day and preserves CORS', async () => {
  let calls = 0;
  const { post, url } = await fixture({ speechClient: async () => { calls++; return 'ok'; } });
  const origin = 'http://127.0.0.1:50195';
  const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.equal((await post(valid, { Origin: 'http://evil.test' })).status, 403);
  for (let i = 0; i < 30; i++) assert.equal((await post(valid)).status, 200);
  assert.equal((await post(valid)).status, 429);
  assert.equal(calls, 30);
});

test('persists the 30-per-day speech limit and resets on the next UTC day', () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-speech-quota-'));
  cleanup.push(async () => fs.rmSync(temporary, { recursive: true, force: true }));
  const file = path.join(temporary, 'quota.json');
  let day = new Date('2026-01-01T12:00:00Z');
  const clock = () => day;
  const quota = createQuota(file, clock, 30);
  for (let i = 0; i < 30; i++) assert.equal(quota.reserve(), true);
  assert.equal(createQuota(file, clock, 30).reserve(), false);
  day = new Date('2026-01-02T00:00:00Z');
  assert.equal(createQuota(file, clock, 30).reserve(), true);
});

test('handles speech errors and timeouts without leaking upstream details or retrying', async () => {
  let calls = 0;
  const failed = await fixture({ speechClient: async () => { calls++; throw new Error('secret upstream detail'); } });
  const response = await failed.post(valid);
  assert.equal(response.status, 502);
  assert.ok(!(await response.text()).includes('secret'));
  assert.equal(calls, 1);
  const timed = await fixture({ speechClient: async () => { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; } });
  assert.equal((await timed.post(valid)).status, 504);
});

test('does not retry failed ADC or Speech API calls', async () => {
  let authCalls = 0;
  const badAuth = await fixture({ speechClientFactory: () => createSpeechClient({
    auth: { getAccessToken: async () => { authCalls++; throw new Error('private ADC detail'); } },
  }) });
  const authResponse = await badAuth.post(valid);
  assert.equal(authResponse.status, 502);
  assert.ok(!(await authResponse.text()).includes('private ADC detail'));
  assert.equal(authCalls, 1);

  let speechCalls = 0;
  const badSpeech = await fixture({ speechClientFactory: () => createSpeechClient({
    auth: { getAccessToken: async () => 'token' },
    fetchImpl: async () => {
      speechCalls++;
      return { ok: false, status: 503 };
    },
  }) });
  assert.equal((await badSpeech.post(valid)).status, 502);
  assert.equal(speechCalls, 1);
});

test('times out a stalled Speech API call after one attempt', async () => {
  let speechCalls = 0;
  const { post } = await fixture({ speechClientFactory: () => createSpeechClient({
    auth: { getAccessToken: async () => 'token' },
    timeoutMs: 20,
    fetchImpl: async (_url, init) => {
      speechCalls++;
      return new Promise((_resolve, reject) => init.signal.addEventListener('abort',
        () => reject(init.signal.reason), { once: true }));
    },
  }) });
  assert.equal((await post(valid)).status, 504);
  assert.equal(speechCalls, 1);
});

test('times out stalled ADC acquisition without making a Speech request', async () => {
  let speechCalls = 0;
  const { post } = await fixture({ speechClientFactory: () => createSpeechClient({
    auth: { getAccessToken: () => new Promise(() => {}) }, timeoutMs: 20,
    fetchImpl: async () => { speechCalls++; },
  }) });
  assert.equal((await post(valid)).status, 504);
  assert.equal(speechCalls, 0);
});
