import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { createQuota, createServer } from '../server.js';

const cleanup = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()();
});

async function fixture(fetchImpl = async () => ({
  ok: true,
  json: async () => ({ data: { translations: [{ translatedText: 'Hola' }] } }),
}), options = {}) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-translate-'));
  const quotaFile = path.join(temporary, 'quota.json');
  const server = createServer({ apiKey: 'test-key', fetchImpl, quota: createQuota(quotaFile), ...options });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (body, headers = {}) => fetch(`${base}/translate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { base, post, quotaFile };
}

const valid = { text: 'Hello', source: 'en', target: 'es' };

test('sends one Basic v2 request and returns translated text', async () => {
  const calls = [];
  const { post } = await fixture(async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ data: { translations: [{ translatedText: 'Hola' }] } }) };
  });
  const response = await post(valid);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { translatedText: 'Hola' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url,
    'https://translation.googleapis.com/language/translate/v2');
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'test-key');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    q: 'Hello', source: 'en', target: 'es', format: 'text',
  });
});

test('validates all eight app languages and maps Chinese', async () => {
  const calls = [];
  const { post } = await fixture(async (_url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ data: { translations: [{ translatedText: 'ok' }] } }) };
  });
  for (const language of ['en', 'es', 'fr', 'nl', 'fil', 'pt', 'zh', 'ja']) {
    const response = await post({ text: 'Hello', source: language, target: language === 'en' ? 'es' : 'en' });
    assert.equal(response.status, 200);
  }
  assert.equal(calls.length, 8);
  assert.equal(calls.find((call) => call.source === 'zh-CN')?.target, 'en');
  assert.equal(calls.find((call) => call.source === 'fil')?.target, 'en');
});

test('rejects malformed, empty, long, unknown, and same-language requests before Google', async () => {
  let calls = 0;
  const { base, post } = await fixture(async () => { calls += 1; });
  for (const payload of [
    { ...valid, text: '' },
    { ...valid, text: 'x'.repeat(1001) },
    { ...valid, source: 'de' },
    { ...valid, target: 'de' },
    { ...valid, target: 'en' },
    { ...valid, text: 5 },
  ]) {
    assert.equal((await post(payload)).status, 400);
  }
  assert.equal((await fetch(`${base}/translate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
  })).status, 400);
  assert.equal((await fetch(`${base}/translate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...valid, text: 'x'.repeat(17000) }),
  })).status, 413);
  assert.equal(calls, 0);
});

test('accepts exactly 1000 characters and blocks the 51st valid request', async () => {
  let calls = 0;
  const { post } = await fixture(async () => {
    calls += 1;
    return { ok: true, json: async () => ({ data: { translations: [{ translatedText: 'ok' }] } }) };
  });
  assert.equal((await post({ ...valid, text: 'x'.repeat(1000) })).status, 200);
  for (let index = 1; index < 50; index += 1) {
    assert.equal((await post(valid)).status, 200);
  }
  assert.equal((await post(valid)).status, 429);
  assert.equal(calls, 50);
});

test('allows only configured browser origins and preflight', async () => {
  let calls = 0;
  const { base, post } = await fixture(async () => { calls += 1; });
  const allowed = 'http://127.0.0.1:4173';
  const preflight = await fetch(`${base}/translate`, {
    method: 'OPTIONS', headers: { Origin: allowed, 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowed);
  assert.equal((await post(valid, { Origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(valid, { Origin: 'null' })).status, 403);
  assert.equal(calls, 0);
});

test('allows Desktop Studio local origins without a wildcard CORS response', async () => {
  const records = [];
  const { base, post } = await fixture(undefined, { diagnosticLog: (record) => records.push(record) });
  for (const origin of ['http://127.0.0.1:50195', 'tauri://localhost']) {
    const preflight = await fetch(`${base}/translate`, {
      method: 'OPTIONS', headers: {
        Origin: origin, 'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
    assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');
    const response = await post(valid, { Origin: origin });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }
  assert.deepEqual(records.map(({ cors }) => cors), ['allowed', 'allowed', 'allowed', 'allowed']);
  assert.ok(!JSON.stringify(records).includes('test-key'));
  assert.ok(!JSON.stringify(records).includes('Hello'));
});

test('rejects opaque and non-Studio origins, and explicit allowlists stay exact', async () => {
  const { base, post } = await fixture();
  for (const origin of [
    'null', 'http://127.0.0.1:8765', 'http://127.0.0.2:50195',
    'http://127.0.0.1.evil.test:50195', 'https://127.0.0.1:50195',
    'http://localhost:50195', 'http://evil.example',
  ]) {
    const preflight = await fetch(`${base}/translate`, {
      method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' },
    });
    assert.equal(preflight.status, 403, origin);
    assert.equal(preflight.headers.get('access-control-allow-origin'), null);
    assert.equal((await post(valid, { Origin: origin })).status, 403, origin);
  }
  const restricted = await fixture(undefined, { allowedOrigins: ['http://127.0.0.1:4173'] });
  assert.equal((await restricted.post(valid, { Origin: 'http://127.0.0.1:50195' })).status, 403);
});

test('counts attempted translations across restarts and resets on the next UTC day', async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-quota-'));
  cleanup.push(async () => fs.rmSync(temporary, { recursive: true, force: true }));
  const file = path.join(temporary, 'quota.json');
  let day = new Date('2026-01-01T10:00:00Z');
  const clock = () => day;
  const quota = createQuota(file, clock);
  for (let index = 0; index < 50; index += 1) assert.equal(quota.reserve(), true);
  assert.equal(createQuota(file, clock).reserve(), false);
  day = new Date('2026-01-02T00:00:00Z');
  assert.equal(createQuota(file, clock).reserve(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { day: '2026-01-02', count: 1 });
});

test('does not retry Google failures or timeouts', async () => {
  let failures = 0;
  const failed = await fixture(async () => { failures += 1; return { ok: false, status: 403 }; });
  assert.equal((await failed.post(valid)).status, 502);
  assert.equal(failures, 1);

  let timeouts = 0;
  const timed = await fixture(async (_url, { signal }) => {
    timeouts += 1;
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }, { timeoutMs: 20 });
  assert.equal((await timed.post(valid)).status, 504);
  assert.equal(timeouts, 1);

  let networkAttempts = 0;
  const network = await fixture(async () => {
    networkAttempts += 1;
    throw new Error('upstream secret detail');
  });
  const response = await network.post(valid);
  assert.equal(response.status, 502);
  assert.equal(networkAttempts, 1);
  assert.ok(!(await response.text()).includes('secret'));
});

test('rejects invalid provider response and unavailable quota without leaking details', async () => {
  const bad = await fixture(async () => ({ ok: true, json: async () => ({}) }));
  assert.equal((await bad.post(valid)).status, 502);
  const unavailable = await fixture(async () => { throw new Error('secret test detail'); }, {
    quota: { reserve() { throw new Error('quota failure'); } },
  });
  const response = await unavailable.post(valid);
  assert.equal(response.status, 503);
  assert.ok(!(await response.text()).includes('secret'));
});
