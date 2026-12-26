import { SAMPLES, validPair } from './languages.js';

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
