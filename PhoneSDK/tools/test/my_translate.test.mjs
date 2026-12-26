import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, SAMPLES, validPair } from '../../examples/my_translate/languages.js';
import { simulatedRecognition, simulatedTranslation, createGoogleLocalTranslation,
  createSpeechEngine } from '../../examples/my_translate/engines.js';
import { ACK_CHANNEL, ACTION, CONTROL_CHANNEL, STATE_CHANNEL,
  decodeAck, decodeControl, encodeAck, encodeState } from '../../examples/my_translate/protocol.js';
import { createStateSync } from '../../examples/my_translate/state-sync.js';

function fakeClock() {
  let now = 0;
  let id = 0;
  const timers = new Map();
  return {
    setTimer(fn, delay) { const key = ++id; timers.set(key, { at: now + delay, fn }); return key; },
    clearTimer(key) { timers.delete(key); },
    async tick(duration) {
      const end = now + duration;
      while (true) {
        const next = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        now = next[1].at;
        timers.delete(next[0]);
        next[1].fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      now = end;
    },
  };
}

test('eight configured languages have both conversation samples', async () => {
  assert.deepEqual(LANGUAGES.map(({ id }) => id),
    ['en', 'es', 'fr', 'nl', 'fil', 'pt', 'zh', 'ja']);
  assert.equal(validPair('es', 'en'), true);
  assert.equal(validPair('es', 'es'), false);
  for (const { id } of LANGUAGES) {
    for (const mode of ['listen', 'respond']) {
      assert.ok(SAMPLES[mode][id]);
      assert.equal((await simulatedRecognition.recognize({ mode, source: id })).simulated, true);
      const target = id === 'en' ? 'es' : 'en';
      assert.equal((await simulatedTranslation.translate({ mode, source: id, target })).simulated, true);
    }
  }
});

test('Google Local posts selected text and languages and returns real translation', async () => {
  const calls = [];
  const local = createGoogleLocalTranslation(async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ translatedText: 'Hola' }) };
  });
  const result = await local.translate({ text: 'Hello', source: 'en', target: 'es' });
  assert.deepEqual(result, { text: 'Hola', simulated: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8765/translate');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(calls[0].options.body),
    { text: 'Hello', source: 'en', target: 'es' });
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[0].options.headers['x-goog-api-key'], undefined);
});

test('Google Local errors are explicit and never return simulated translation', async () => {
  const warnings = [];
  const warn = (...args) => warnings.push(args);
  for (const [status, expected] of [
    [403, 'CORS'], [429, 'daily limit'], [502, 'Google Cloud'], [504, 'timed out'],
  ]) {
    const local = createGoogleLocalTranslation(async () => ({ ok: false, status }), warn);
    await assert.rejects(local.translate({ text: 'Hello', source: 'en', target: 'es' }),
      (error) => error.message.includes(expected));
  }
  const offline = createGoogleLocalTranslation(async () => { throw new TypeError('Failed to fetch'); }, warn);
  await assert.rejects(offline.translate({ text: 'Hello', source: 'en', target: 'es' }),
    /Cannot connect to Google Local/);
  const malformed = createGoogleLocalTranslation(async () => ({ ok: true, json: async () => ({}) }), warn);
  await assert.rejects(malformed.translate({ text: 'Hello', source: 'en', target: 'es' }),
    /no translatedText/);
  let calls = 0;
  const invalid = createGoogleLocalTranslation(async () => { calls += 1; }, warn);
  await assert.rejects(invalid.translate({ text: 'Hello', source: 'en', target: 'en' }),
    /different supported languages/);
  assert.equal(calls, 0);
  assert.ok(warnings.some(([, details]) => details.status === 403));
  assert.ok(warnings.some(([, details]) => details.category === 'TypeError'));
  assert.ok(!JSON.stringify(warnings).includes('Hello'));
  assert.ok(!JSON.stringify(warnings).includes('test-key'));
});

test('state wire format preserves UTF-8 boundaries and protocol IDs', () => {
  const packet = encodeState({ mode: 'respond', status: 'translated', mic: 'glasses',
    source: 'zh', target: 'ja', original: '你'.repeat(100), translated: '駅はどこですか？' }, 42);
  assert.equal(STATE_CHANNEL, 19810);
  assert.equal(packet[0], 1);
  assert.equal(packet[1], 42);
  assert.equal(packet[7], 180);
  assert.equal(packet.length, 9 + packet[7] + packet[8]);
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(packet.subarray(9, 9 + packet[7])));
  assert.throws(() => encodeState({ mode: 'listen', status: 'ready', mic: 'none',
    source: 'en', target: 'en' }, 1), RangeError);
});

test('control and ACK packets reject malformed input', () => {
  assert.deepEqual(decodeControl({ channel: CONTROL_CHANNEL, data: Uint8Array.of(1, 7, ACTION.replay) }),
    { sequence: 7, action: 3 });
  assert.equal(decodeControl({ channel: CONTROL_CHANNEL, data: Uint8Array.of(1, 7, 9) }), null);
  assert.deepEqual(decodeAck({ channel: ACK_CHANNEL, data: encodeAck(7, 1) }),
    { sequence: 7, kind: 1, accepted: true });
  assert.equal(decodeAck({ channel: ACK_CHANNEL, data: Uint8Array.of(1, 7, 1, 2) }), null);
});

test('speech adapter labels unsupported playback as simulated', () => {
  const states = [];
  const speech = createSpeechEngine({});
  assert.equal(speech.available, false);
  assert.equal(speech.speak('sample', 'en-US', 0.8, state => states.push(state)), false);
  assert.deepEqual(states, ['simulated']);
});

test('rapid replaceable subtitle updates send one final snapshot, not four', async () => {
  const clock = fakeClock();
  const sent = [];
  const sync = createStateSync({ encode: encodeState, send: async packet => { sent.push(packet); },
    onError: error => { throw error; }, onTimeout: () => { throw new Error('Unexpected timeout'); },
    ...clock });
  const base = { mode: 'listen', status: 'ready', mic: 'none', source: 'es',
    target: 'en', original: '', translated: '' };
  sync.publish(base);
  sync.publish({ ...base, status: 'translating', mic: 'simulated' });
  sync.publish({ ...base, status: 'translating', mic: 'simulated', original: 'Hola' });
  sync.publish({ ...base, status: 'translated', mic: 'simulated', original: 'Hola', translated: 'Hello' });
  assert.equal(sent.length, 0);
  await clock.tick(35);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][3], 3);
  assert.equal(new TextDecoder().decode(sent[0].subarray(9 + sent[0][7])), 'Hello');
  assert.equal(sync.acknowledge(sent[0][1], true), true);
  sync.publish({ ...base, status: 'translated', mic: 'simulated', original: 'Hola', translated: 'Hello' });
  await clock.tick(1200);
  assert.equal(sent.length, 1);
  sync.close();
});

test('separated updates, lost ACK retries, and reconnect resync remain available', async () => {
  const clock = fakeClock();
  const sent = [];
  const sync = createStateSync({ encode: encodeState, send: async packet => { sent.push(packet); },
    onError: error => { throw error; }, onTimeout: () => { throw new Error('Unexpected timeout'); },
    ...clock });
  const base = { mode: 'respond', status: 'listening', mic: 'glasses', source: 'en',
    target: 'es', original: '', translated: '' };
  sync.publish(base);
  await clock.tick(35);
  assert.equal(sent.length, 1);
  sync.publish({ ...base, status: 'translated', translated: 'Hola' });
  await clock.tick(35);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[0][1], sent[1][1]);
  await clock.tick(1200);
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[2], sent[1]);
  assert.equal(sync.acknowledge(sent[1][1], true), true);
  await clock.tick(2400);
  assert.equal(sent.length, 3);
  sync.reset();
  sync.publish({ ...base, status: 'translated', translated: 'Hola' }, { force: true });
  await clock.tick(35);
  assert.equal(sent.length, 4);
  sync.close();
});
