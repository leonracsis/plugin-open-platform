import { LANGUAGES, validPair } from './languages.js';

export const STATE_CHANNEL = 19810;
export const CONTROL_CHANNEL = 19811;
export const ACK_CHANNEL = 19812;
export const MODE = Object.freeze({ listen: 0, respond: 1 });
export const STATUS = Object.freeze({ ready: 0, listening: 1, translating: 2,
  translated: 3, speaking: 4, error: 5 });
export const MIC = Object.freeze({ none: 0, glasses: 1, iphone: 2, simulated: 3 });
export const PROVIDER = Object.freeze({ simulation: 0, 'google-local': 1 });
export const RESULT = Object.freeze({ none: 0, simulated: 1, google: 2, error: 3 });
export const PHASE = Object.freeze({ Ready: 0, Listening: 1, 'Processing audio': 2,
  Transcribing: 3, Translating: 4, Complete: 5, Error: 6, Speaking: 7 });
export const ACTION = Object.freeze({ toggle: 1, switchMode: 2, replay: 3 });
const encoder = new TextEncoder();

function bounded(text) {
  const bytes = encoder.encode(text);
  if (bytes.length <= 180) return bytes;
  let end = 180;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end);
}

export function encodeState(state, sequence) {
  if (!validPair(state.source, state.target) || !(state.mode in MODE) ||
      !(state.status in STATUS) || !(state.mic in MIC) ||
      !(state.provider in PROVIDER) || !(state.recognitionResult in RESULT) ||
      !(state.translationResult in RESULT) || !(state.phase in PHASE) ||
      !Number.isInteger(sequence) || sequence < 0 || sequence > 255)
    throw new RangeError('Invalid MemoTranslate subtitle state');
  const original = bounded(state.original || '');
  const translated = bounded(state.translated || '');
  if ((state.provider === 'simulation' &&
       (state.recognitionResult === 'google' || state.translationResult === 'google')) ||
      (state.recognitionResult === 'google' && original.length === 0) ||
      (state.translationResult === 'google' &&
       (translated.length === 0 || !['simulated', 'google'].includes(state.recognitionResult))))
    throw new RangeError('Inconsistent MemoTranslate result provenance');
  const packet = new Uint8Array(13 + original.length + translated.length);
  packet.set([2, sequence, MODE[state.mode], STATUS[state.status], MIC[state.mic],
    LANGUAGES.findIndex(({ id }) => id === state.source),
    LANGUAGES.findIndex(({ id }) => id === state.target),
    PROVIDER[state.provider], RESULT[state.recognitionResult], RESULT[state.translationResult],
    PHASE[state.phase], original.length, translated.length]);
  packet.set(original, 13);
  packet.set(translated, 13 + original.length);
  return packet;
}

export function decodeControl({ channel, data }) {
  if (channel !== CONTROL_CHANNEL || !(data instanceof Uint8Array) || data.length !== 3 ||
      data[0] !== 1 || !Object.values(ACTION).includes(data[2])) return null;
  return { sequence: data[1], action: data[2] };
}

export function encodeAck(sequence, kind, accepted = true) {
  return Uint8Array.of(1, sequence, kind, accepted ? 0 : 1);
}

export function decodeAck({ channel, data }) {
  if (channel !== ACK_CHANNEL || !(data instanceof Uint8Array) || data.length !== 4 ||
      data[0] !== 1 || data[2] > 1 || data[3] > 1) return null;
  return { sequence: data[1], kind: data[2], accepted: data[3] === 0 };
}
