import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES, SAMPLES, validPair } from '../../examples/my_translate/languages.js';
import { simulatedRecognition, simulatedTranslation, createGoogleLocalRecognition,
  createGoogleLocalTranslation, createSingleFlight, createSpeechEngine,
  processGoogleLocalRecording } from '../../examples/my_translate/engines.js';
import { opusRecordingToOgg } from '../../examples/my_translate/vendor/gm-plugin-web-sdk.esm.js';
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

const recording = { data: Uint8Array.of(8, 1, 8, 1), frameLengths: [2, 2], frameCount: 2 };

test('Google Local wraps SDK Opus as Ogg and posts the selected source language', async () => {
  const calls = [];
  const recognition = createGoogleLocalRecognition(opusRecordingToOgg, async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ transcript: 'Bonjour' }) };
  });
  const result = await recognition.recognize({ recording, source: 'fr' });
  assert.deepEqual(result, { text: 'Bonjour', simulated: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8765/transcribe');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.language, 'fr');
  const ogg = Buffer.from(body.audioBase64, 'base64');
  assert.equal(ogg.toString('ascii', 0, 4), 'OggS');
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[0].options.headers['x-goog-api-key'], undefined);
});

test('real transcript precedes translation and duplicate processing shares one request', async () => {
  const calls = [];
  let release;
  const recognition = { async recognize({ source }) {
    calls.push(['transcribe', source]);
    await new Promise((resolve) => { release = resolve; });
    return { text: 'Bonjour', simulated: false };
  } };
  const translation = { async translate({ text, source, target }) {
    calls.push(['translate', text, source, target]);
    return { text: 'Hello', simulated: false };
  } };
  const phases = [];
  const transcripts = [];
  const run = createSingleFlight(processGoogleLocalRecording);
  const options = { recording, source: 'fr', target: 'en', recognition, translation,
    onPhase: (phase) => phases.push(phase), onTranscript: (text) => transcripts.push(text) };
  const first = run(options);
  const duplicate = run(options);
  assert.equal(first, duplicate);
  await Promise.resolve();
  assert.deepEqual(calls, [['transcribe', 'fr']]);
  release();
  assert.equal(await first, 'Hello');
  assert.deepEqual(transcripts, ['Bonjour']);
  assert.deepEqual(phases, ['Transcribing', 'Translating']);
  assert.deepEqual(calls, [['transcribe', 'fr'], ['translate', 'Bonjour', 'fr', 'en']]);
});

test('transcription errors never invoke translation or sample recognition', async () => {
  let translationCalls = 0;
  const translation = { async translate() { translationCalls++; } };
  const warnings = [];
  const warn = (...args) => warnings.push(args);
  for (const [status, expected] of [[400, 'audio'], [403, 'CORS'], [413, '10-second'],
    [429, 'daily limit'], [502, 'Speech-to-Text'], [503, 'credentials'], [504, 'timed out']]) {
    const recognition = createGoogleLocalRecognition(opusRecordingToOgg,
      async () => ({ ok: false, status }), warn);
    await assert.rejects(processGoogleLocalRecording({ recording, source: 'en', target: 'es',
      recognition, translation, onPhase() {}, onTranscript() {} }),
    (error) => error.message.includes(expected));
  }
  const network = createGoogleLocalRecognition(opusRecordingToOgg,
    async () => { throw new TypeError('Failed to fetch'); }, warn);
  await assert.rejects(network.recognize({ recording, source: 'en' }), /Cannot connect/);
  const empty = createGoogleLocalRecognition(opusRecordingToOgg,
    async () => ({ ok: true, json: async () => ({ transcript: '' }) }), warn);
  await assert.rejects(empty.recognize({ recording, source: 'en' }), /No speech recognized/);
  assert.equal(translationCalls, 0);
  assert.ok(!JSON.stringify(warnings).includes('Bonjour'));
});

test('rejects empty recordings, unsupported languages, cancellation, and timeout before translation', async () => {
  let calls = 0;
  const recognition = createGoogleLocalRecognition(opusRecordingToOgg, async (_url, { signal }) => {
    calls++;
    return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  }, () => {}, 20);
  await assert.rejects(recognition.recognize({ recording: { data: new Uint8Array(), frameLengths: [] }, source: 'en' }), /empty/);
  await assert.rejects(recognition.recognize({ recording, source: 'xx' }), /supported source/);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(recognition.recognize({ recording, source: 'en', signal: aborted.signal }), /cancelled/);
  assert.equal(calls, 0);
  await assert.rejects(recognition.recognize({ recording, source: 'en' }), /timed out/);
  assert.equal(calls, 1);
});

test('cancellation after recording prevents stale transcript and translation updates', async () => {
  const abort = new AbortController();
  let translations = 0;
  let transcriptUpdates = 0;
  const recognition = { async recognize() {
    abort.abort();
    return { text: 'stale transcript', simulated: false };
  } };
  const translation = { async translate() { translations++; return { text: 'stale', simulated: false }; } };
  await assert.rejects(processGoogleLocalRecording({ recording, source: 'en', target: 'es',
    signal: abort.signal, recognition, translation, onPhase() {},
    onTranscript() { transcriptUpdates++; } }), /cancelled/);
  assert.equal(transcriptUpdates, 0);
  assert.equal(translations, 0);
});

test('state wire format preserves UTF-8 boundaries and protocol IDs', () => {
  const packet = encodeState({ mode: 'respond', status: 'translated', mic: 'glasses',
    source: 'zh', target: 'ja', provider: 'google-local', recognitionResult: 'google',
    translationResult: 'google', phase: 'Complete',
    original: '你'.repeat(100), translated: '駅はどこですか？' }, 42);
  assert.equal(STATE_CHANNEL, 19810);
  assert.equal(packet[0], 2);
  assert.equal(packet[1], 42);
  assert.deepEqual([...packet.subarray(7, 11)], [1, 2, 2, 5]);
  assert.equal(packet[11], 180);
  assert.equal(packet.length, 13 + packet[11] + packet[12]);
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(packet.subarray(13, 13 + packet[11])));
  assert.throws(() => encodeState({ mode: 'listen', status: 'ready', mic: 'none',
    source: 'en', target: 'en' }, 1), RangeError);
});

test('state provenance follows Google success, simulation, failures, and provider changes', () => {
  const base = { mode: 'listen', status: 'ready', mic: 'none', source: 'fr', target: 'en',
    provider: 'google-local', recognitionResult: 'none', translationResult: 'none',
    phase: 'Ready', original: '', translated: '' };
  const fields = (state, sequence) => [...encodeState(state, sequence).subarray(7, 11)];
  assert.deepEqual(fields(base, 1), [1, 0, 0, 0]);
  assert.deepEqual(fields({ ...base, status: 'listening', phase: 'Listening' }, 2), [1, 0, 0, 1]);
  assert.deepEqual(fields({ ...base, status: 'translating', phase: 'Translating',
    original: 'Bonjour', recognitionResult: 'google' }, 3), [1, 2, 0, 4]);
  assert.deepEqual(fields({ ...base, status: 'translated', phase: 'Complete',
    original: 'Bonjour', translated: 'Hello', recognitionResult: 'google',
    translationResult: 'google' }, 4), [1, 2, 2, 5]);
  assert.deepEqual(fields({ ...base, status: 'error', phase: 'Error',
    recognitionResult: 'error' }, 5), [1, 3, 0, 6]);
  assert.deepEqual(fields({ ...base, status: 'error', phase: 'Error', original: 'Bonjour',
    recognitionResult: 'google', translationResult: 'error' }, 6), [1, 2, 3, 6]);
  assert.deepEqual(fields({ ...base, status: 'translated', phase: 'Complete',
    original: 'sample', translated: 'example', recognitionResult: 'simulated',
    translationResult: 'google' }, 7), [1, 1, 2, 5]);
  assert.deepEqual(fields({ ...base, provider: 'simulation', status: 'translated',
    phase: 'Complete', original: 'sample', translated: 'example',
    recognitionResult: 'simulated', translationResult: 'simulated' }, 8), [0, 1, 1, 5]);
  assert.deepEqual(fields({ ...base, provider: 'simulation' }, 9), [0, 0, 0, 0]);
  assert.throws(() => encodeState({ ...base, recognitionResult: 'google' }, 10), RangeError);
  assert.throws(() => encodeState({ ...base, translationResult: 'google',
    translated: 'Hello' }, 11), RangeError);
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
    target: 'en', provider: 'simulation', recognitionResult: 'none',
    translationResult: 'none', phase: 'Ready', original: '', translated: '' };
  sync.publish(base);
  sync.publish({ ...base, status: 'translating', phase: 'Translating', mic: 'simulated' });
  sync.publish({ ...base, status: 'translating', phase: 'Translating', mic: 'simulated',
    original: 'Hola', recognitionResult: 'simulated' });
  sync.publish({ ...base, status: 'translated', phase: 'Complete', mic: 'simulated',
    original: 'Hola', translated: 'Hello', recognitionResult: 'simulated', translationResult: 'simulated' });
  assert.equal(sent.length, 0);
  await clock.tick(35);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][3], 3);
  assert.deepEqual([...sent[0].subarray(7, 11)], [0, 1, 1, 5]);
  assert.equal(new TextDecoder().decode(sent[0].subarray(13 + sent[0][11])), 'Hello');
  assert.equal(sync.acknowledge(sent[0][1], true), true);
  sync.publish({ ...base, status: 'translated', phase: 'Complete', mic: 'simulated',
    original: 'Hola', translated: 'Hello', recognitionResult: 'simulated', translationResult: 'simulated' });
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
    target: 'es', provider: 'google-local', recognitionResult: 'none',
    translationResult: 'none', phase: 'Listening', original: '', translated: '' };
  sync.publish(base);
  await clock.tick(35);
  assert.equal(sent.length, 1);
  sync.publish({ ...base, status: 'translated', phase: 'Complete', original: 'Hello',
    translated: 'Hola', recognitionResult: 'google', translationResult: 'google' });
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
  sync.publish({ ...base, status: 'translated', phase: 'Complete', original: 'Hello',
    translated: 'Hola', recognitionResult: 'google', translationResult: 'google' }, { force: true });
  await clock.tick(35);
  assert.equal(sent.length, 4);
  sync.close();
});
