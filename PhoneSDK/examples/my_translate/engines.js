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
