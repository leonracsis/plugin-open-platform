import { LANGUAGES, SAMPLES, validPair } from './languages.js';

// Each future provider implements these three interfaces independently.
export const simulatedRecognition = Object.freeze({
  id: 'sample-recognition',
  async recognize({ mode, source }) {
    if (!SAMPLES[mode]?.[source]) throw new Error('No sample for this language');
    return { text: SAMPLES[mode][source], simulated: true };
  },
});

export const simulatedTranslation = Object.freeze({
  id: 'sample-translation',
  async translate({ mode, source, target }) {
    if (!validPair(source, target) || !SAMPLES[mode]?.[target])
      throw new Error('Choose two different supported languages');
    return { text: SAMPLES[mode][target], simulated: true };
  },
});

const GOOGLE_LOCAL_URL = 'http://127.0.0.1:8765/translate';
const GOOGLE_LOCAL_TRANSCRIBE_URL = 'http://127.0.0.1:8765/transcribe';
const LANGUAGE_IDS = new Set(LANGUAGES.map(({ id }) => id));

function base64Bytes(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}

export function createGoogleLocalRecognition(opusToOgg, fetchImpl = globalThis.fetch,
  warn = (...args) => console.warn(...args), timeoutMs = 20000) {
  return Object.freeze({
    id: 'google-local-recognition',
    async recognize({ recording, source, signal }) {
      if (!LANGUAGE_IDS.has(source)) throw new Error('Choose a supported source language.');
      if (!(recording?.data instanceof Uint8Array) || !Array.isArray(recording.frameLengths) ||
          recording.frameLengths.length < 1 || recording.frameLengths.length > 500 ||
          recording.data.byteLength > 64 * 1024) throw new Error('Recording is empty or exceeds 10 seconds.');
      if (signal?.aborted) throw new Error('Transcription cancelled.');
      const ogg = opusToOgg(recording);
      if (ogg.size > 128 * 1024) throw new Error('Recording is too large for transcription.');
      const audioBase64 = base64Bytes(new Uint8Array(await ogg.arrayBuffer()));
      if (signal?.aborted) throw new Error('Transcription cancelled.');
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      try {
        let response;
        try {
          response = await fetchImpl(GOOGLE_LOCAL_TRANSCRIBE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ language: source, audioBase64 }),
            signal: controller.signal,
          });
        } catch (error) {
          warn('MemoTranslate Google Local transcription fetch failed', {
            origin: globalThis.location?.origin ?? '(unknown)',
            category: timedOut ? 'timeout' : signal?.aborted ? 'cancelled' : error?.name ?? 'network',
          });
          if (timedOut) throw new Error('Google Local transcription timed out. Check the Mac backend.');
          if (signal?.aborted) throw new Error('Transcription cancelled.');
          throw new Error('Cannot connect to Google Local transcription at 127.0.0.1:8765. Check the Mac backend, Studio network permission, and CORS.');
        }
        if (!response.ok) {
          warn('MemoTranslate Google Local transcription HTTP failure', {
            origin: globalThis.location?.origin ?? '(unknown)', status: response.status,
          });
          const errors = {
            400: 'Google Local rejected the audio or source language.',
            403: 'Google Local denied this Studio origin. Check its CORS setting.',
            413: 'Recording exceeds the backend audio or 10-second limit.',
            429: 'Google Local transcription daily limit reached (30 requests).',
            502: 'Google Cloud Speech-to-Text failed. Check the backend and Cloud configuration.',
            503: 'Google Local transcription credentials or quota storage are unavailable.',
            504: 'Google Cloud Speech-to-Text timed out.',
          };
          throw new Error(errors[response.status] ?? `Google Local transcription returned HTTP ${response.status}.`);
        }
        let data;
        try { data = await response.json(); }
        catch { throw new Error('Google Local transcription returned invalid JSON.'); }
        if (typeof data?.transcript !== 'string') throw new Error('Google Local response has no transcript.');
        if (!data.transcript.trim()) throw new Error('No speech recognized. Try recording again.');
        return { text: data.transcript, simulated: false };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      }
    },
  });
}

export async function processGoogleLocalRecording({ recording, source, target, signal,
  recognition, translation, onPhase, onTranscript }) {
  if (!validPair(source, target)) throw new Error('Choose two different supported languages.');
  onPhase('Transcribing');
  const recognized = await recognition.recognize({ recording, source, signal });
  if (signal?.aborted) throw new Error('Transcription cancelled.');
  onTranscript(recognized.text);
  onPhase('Translating');
  const translated = await translation.translate({ text: recognized.text, source, target, signal });
  if (signal?.aborted) throw new Error('Translation cancelled.');
  return translated.text;
}

export function createSingleFlight(operation) {
  let pending = null;
  return (...args) => {
    if (pending) return pending;
    pending = Promise.resolve().then(() => operation(...args)).finally(() => { pending = null; });
    return pending;
  };
}

export function createGoogleLocalTranslation(fetchImpl = globalThis.fetch,
  warn = (...args) => console.warn(...args)) {
  return Object.freeze({
    id: 'google-local',
    async translate({ text, source, target, signal }) {
      if (!validPair(source, target) || typeof text !== 'string' || !text.trim())
        throw new Error('Choose two different supported languages and provide text');
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      if (signal?.aborted) controller.abort();
      else signal?.addEventListener('abort', onAbort, { once: true });
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 12000);
      try {
        let response;
        try {
          response = await fetchImpl(GOOGLE_LOCAL_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, source, target }),
            signal: controller.signal,
          });
        } catch (error) {
          warn('MemoTranslate Google Local fetch failed', {
            origin: globalThis.location?.origin ?? '(unknown)',
            category: timedOut ? 'timeout' : signal?.aborted ? 'cancelled' : error?.name ?? 'network',
          });
          if (timedOut) throw new Error('Google Local timed out. Check the Mac backend.');
          if (signal?.aborted) throw new Error('Google Local request cancelled.');
          throw new Error('Cannot connect to Google Local at 127.0.0.1:8765. Start the Mac backend and check Studio network permission and CORS.');
        }
        if (!response.ok) {
          warn('MemoTranslate Google Local HTTP failure', {
            origin: globalThis.location?.origin ?? '(unknown)', status: response.status,
          });
          const errors = {
            400: 'Google Local rejected the text or languages.',
            403: 'Google Local denied this Studio origin. Check its CORS setting.',
            413: 'Google Local rejected text over 1000 characters.',
            429: 'Google Local daily limit reached (50 requests).',
            502: 'Google Cloud Translation failed. Check the backend API key and Google Cloud configuration.',
            503: 'Google Local quota storage is unavailable.',
            504: 'Google Cloud Translation timed out.',
          };
          throw new Error(errors[response.status] ?? `Google Local returned HTTP ${response.status}.`);
        }
        let data;
        try { data = await response.json(); }
        catch { throw new Error('Google Local returned invalid JSON.'); }
        if (typeof data?.translatedText !== 'string')
          throw new Error('Google Local response has no translatedText.');
        return { text: data.translatedText, simulated: false };
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
      }
    },
  });
}

export function createSpeechEngine(browser = globalThis) {
  const available = typeof browser.SpeechSynthesisUtterance === 'function' &&
    typeof browser.speechSynthesis?.speak === 'function';
  return {
    id: available ? 'webview-speech-synthesis' : 'simulated-playback',
    available,
    stop() { if (available) browser.speechSynthesis.cancel(); },
    speak(text, language, volume, onState) {
      if (!available) {
        onState('simulated');
        return false;
      }
      browser.speechSynthesis.cancel();
      const utterance = new browser.SpeechSynthesisUtterance(text);
      utterance.lang = language;
      utterance.volume = volume;
      utterance.onstart = () => onState('speaking');
      utterance.onend = () => onState('ready');
      utterance.onerror = (event) => onState(`error: ${event.error || 'playback failed'}`);
      browser.speechSynthesis.speak(utterance);
      return true;
    },
  };
}
