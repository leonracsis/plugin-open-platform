import { createGMPlugin, opusRecordingToOgg } from './vendor/gm-plugin-web-sdk.esm.js';
import { LANGUAGES, validPair } from './languages.js';
import { createGoogleLocalRecognition, createGoogleLocalTranslation, createSingleFlight, createSpeechEngine,
  processGoogleLocalRecording,
  simulatedRecognition, simulatedTranslation } from './engines.js';
import { ACK_CHANNEL, ACTION, STATE_CHANNEL,
  decodeAck, decodeControl, encodeAck, encodeState } from './protocol.js';
import { createStateSync } from './state-sync.js';

const gm = createGMPlugin();
const speech = createSpeechEngine();
const googleLocalTranslation = createGoogleLocalTranslation();
const googleLocalRecognition = createGoogleLocalRecognition(opusRecordingToOgg);
const processGoogleRecording = createSingleFlight(processGoogleLocalRecording);
const $ = (id) => document.getElementById(id);
const storageKey = 'memo-translate-preferences-v1';
const state = { source: 'es', target: 'en', mode: 'listen', provider: 'simulation', micPreference: 'automatic',
  mic: 'none', status: 'ready', phase: 'Ready', recognitionResult: 'none', translationResult: 'none',
  original: '', translated: '', translationError: '' };
let bridgeReady = false;
let connected = false;
let audioAvailable = false;
let opening = false;
let processing = false;
let session = null;
let captureAbort = null;
let translationAbort = null;
let captureTimer = 0;
let generation = 0;
let lastControlSequence = null;
let offMessage = null;
let offConnection = null;
let offCapture = null;
let offLifecycle = null;
let stopped = false;
const stateSync = createStateSync({
  encode: encodeState,
  send: (packet) => gm.plugin.sendMessage(STATE_CHANNEL, packet),
  onError: (error) => notice(`Glasses update unavailable: ${error.message || error}`),
  onTimeout: () => notice('Glasses did not acknowledge the subtitle update. Phone transcript is retained.'),
});

function notice(text) { $('notice').textContent = text; }
function render() {
  $('source').value = state.source;
  $('target').value = state.target;
  $('mic').value = state.micPreference;
  $('provider').value = state.provider;
  $('mode').textContent = `Mode: ${state.mode === 'listen' ? 'Listen' : 'Respond'}`;
  $('active-mic').textContent = `Active microphone: ${state.mic}`;
  $('recording').textContent = `Recording: ${opening ? 'opening' : session ? 'capturing Opus' : 'idle'}`;
  $('translation').textContent = `Status: ${state.phase}`;
  $('recognition-kind').textContent = state.recognitionResult === 'google' ? 'Google Speech-to-Text'
    : state.recognitionResult === 'error' ? 'recognition error'
      : state.recognitionResult === 'simulated' || state.provider === 'simulation'
        ? 'simulated recognition' : 'pending';
  $('translation-kind').textContent = state.translationResult === 'google' ? 'Google Translate'
    : state.translationResult === 'error' ? 'translation error'
      : state.translationResult === 'simulated' || state.provider === 'simulation'
        ? 'simulated translation' : 'pending';
  $('translation-error').textContent = state.translationError;
  $('original').textContent = state.original || '—';
  $('translated').textContent = state.translated || '—';
  $('speak').disabled = $('repeat').disabled = !state.translated || state.mode !== 'respond' || state.status === 'error';
  $('stop').disabled = !opening && !session;
  $('listen').disabled = $('respond').disabled = opening || Boolean(session) || processing;
  $('demo-listen').disabled = $('demo-respond').disabled = opening || Boolean(session) || processing;
  $('swap').disabled = opening || Boolean(session) || processing;
  $('source').disabled = $('target').disabled = opening || Boolean(session) || processing;
  $('mic').disabled = opening || Boolean(session) || processing;
  $('provider').disabled = opening || Boolean(session) || processing;
}

function sendState(force = false) {
  if (!bridgeReady || !connected || stopped) return;
  stateSync.publish(state, { force });
}

function update(next = {}) {
  Object.assign(state, next);
  render();
  sendState();
}

function showError(message) {
  update({ status: 'error', phase: 'Error', recognitionResult: 'error',
    translated: message, translationError: '' });
  notice(message);
}

function invalidateTranslation() {
  generation += 1;
  translationAbort?.abort();
  translationAbort = null;
}

async function savePreferences() {
  if (!bridgeReady) return;
  try {
    await gm.storage.set(storageKey, { source: state.source, target: state.target,
      provider: state.provider, micPreference: state.micPreference,
      volume: Number($('volume').value) });
  } catch { notice('Storage unavailable; language preferences will last only for this page.'); }
}

function swapDirection() {
  if (opening || session || processing) return;
  invalidateTranslation();
  update({ source: state.target, target: state.source, status: 'ready', phase: 'Ready',
    recognitionResult: 'none', translationResult: 'none', original: '', translated: '', translationError: '' });
  void savePreferences();
}

function chooseMode(mode) {
  if (mode !== state.mode) {
    invalidateTranslation();
    update({ mode, source: state.target, target: state.source,
      status: 'ready', phase: 'Ready', recognitionResult: 'none', translationResult: 'none',
      original: '', translated: '', translationError: '' });
    void savePreferences();
  }
}

async function showSample(mode, reason = 'Demo sample', mic = 'simulated') {
  if (processing && mic !== 'glasses') return;
  const ownsProcessing = !processing;
  processing = true;
  const token = generation;
  const { source, target, provider } = state;
  const abort = new AbortController();
  translationAbort = abort;
  update({ status: 'translating', phase: 'Translating', recognitionResult: 'none',
    translationResult: 'none', mic, translated: '', translationError: '' });
  try {
    const recognized = await simulatedRecognition.recognize({ mode, source });
    if (token !== generation || stopped) return;
    update({ original: recognized.text, recognitionResult: 'simulated' });
    const translated = provider === 'google-local'
      ? await googleLocalTranslation.translate({ text: recognized.text, source, target, signal: abort.signal })
      : await simulatedTranslation.translate({ mode, source, target });
    if (token !== generation || stopped) return;
    update({ translated: translated.text, status: 'translated', phase: 'Complete',
      translationResult: provider === 'google-local' ? 'google' : 'simulated' });
    notice(provider === 'google-local'
      ? `${reason}. Recognition is simulated; Google Local translated the sample text.`
      : `${reason}. Recognition and translation are simulated; no cloud service was called.`);
  } catch (error) {
    if (token !== generation || stopped) return;
    const message = error.message || String(error);
    if (provider === 'google-local') {
      update({ status: 'error', phase: 'Error', translated: '', translationError: message,
        recognitionResult: state.recognitionResult === 'simulated' ? 'simulated' : 'error',
        translationResult: state.recognitionResult === 'simulated' ? 'error' : 'none' });
      notice(message);
    } else {
      update({ status: 'error', phase: 'Error', translated: message, translationError: '',
        recognitionResult: state.recognitionResult === 'simulated' ? 'simulated' : 'error',
        translationResult: state.recognitionResult === 'simulated' ? 'error' : 'none' });
      notice(message);
    }
  } finally {
    if (translationAbort === abort) translationAbort = null;
    if (ownsProcessing) processing = false;
    if (!stopped) render();
  }
}

async function stopCapture(reason = 'user') {
  if (opening && !session) {
    captureAbort?.abort();
    generation += 1;
    opening = false;
    update({ status: 'ready', phase: 'Ready' });
    notice('Capture opening cancelled.');
    return;
  }
  if (!session) return;
  const active = session;
  session = null;
  processing = true;
  const token = generation;
  const { mode, source, target, provider } = state;
  const abort = new AbortController();
  translationAbort = abort;
  clearTimeout(captureTimer);
  update({ status: 'translating', phase: 'Processing audio' });
  try {
    const result = await active.stop();
    if (token !== generation || stopped) return;
    if (['device disconnected', 'runtime stopped', 'host error'].includes(reason)) {
      update({ mic: 'none' });
      showError(`Capture cancelled: ${reason}.`);
      return;
    }
    if (result.frameCount < 1 || !result.frameLengths?.length || !result.data?.byteLength) {
      showError('No audio frames received. Try again.');
      return;
    }
    if (provider === 'simulation') {
      await showSample(mode, `Captured ${result.frameCount} Opus frames (${reason})`, 'glasses');
      return;
    }
    update({ recognitionResult: 'none', translationResult: 'none', translated: '', translationError: '' });
    const translated = await processGoogleRecording({ recording: result, source, target,
      signal: abort.signal, recognition: googleLocalRecognition, translation: googleLocalTranslation,
      onPhase: (phase) => { if (token === generation && !stopped) update({ phase }); },
      onTranscript: (original) => {
        if (token === generation && !stopped) update({ original, recognitionResult: 'google' });
      },
    });
    if (token !== generation || stopped) return;
    update({ translated, status: 'translated', phase: 'Complete', translationResult: 'google' });
    notice(`Google Local transcribed and translated ${result.frameCount} Opus frames.`);
  } catch (error) {
    if (token === generation && !stopped) {
      const message = provider === 'google-local'
        ? error.message || String(error) : `Capture stopped with error: ${error.message || error}`;
      if (provider === 'google-local') {
        update({ status: 'error', phase: 'Error', translated: '', translationError: message,
          recognitionResult: state.recognitionResult === 'google' ? 'google' : 'error',
          translationResult: state.recognitionResult === 'google' ? 'error' : 'none' });
        notice(message);
      } else showError(message);
    }
  } finally {
    if (translationAbort === abort) translationAbort = null;
    processing = false;
    captureAbort = null;
    if (!stopped) render();
  }
}

async function begin(mode) {
  if (opening || session || processing || stopped) return;
  invalidateTranslation();
  stopSpeech();
  chooseMode(mode);
  update({ original: '', translated: '', status: 'ready', phase: 'Ready', translationError: '',
    recognitionResult: 'none', translationResult: 'none' });
  if (!audioAvailable || !connected || state.micPreference === 'iphone') {
    if (state.micPreference === 'glasses' || state.provider === 'google-local') {
      update({ mic: 'none' });
      showError('Glasses microphone is unavailable. Connect the glasses and grant audio capture permission.');
      return;
    }
    await showSample(mode, 'Automatic microphone fallback: glasses unavailable; iPhone capture unsupported');
    return;
  }
  const token = generation;
  const abort = new AbortController();
  let ended = false;
  captureAbort = abort;
  opening = true;
  update({ status: 'listening', phase: 'Listening', mic: 'glasses' });
  notice('Glasses microphone opening. Stop recording to process audio.');
  try {
    const capture = await gm.audio.openRecording({ signal: abort.signal,
      pickupMode: mode === 'listen' ? 'nonWearerFocus' : 'frontFocus',
      maxDurationMs: 10000,
      onEnded() { ended = true; if (session) void stopCapture('duration limit'); } });
    if (token !== generation || stopped || abort.signal.aborted) {
      await capture.stop().catch(() => {});
      return;
    }
    session = capture;
    captureTimer = setTimeout(() => void stopCapture('timeout'), 11000);
    notice(state.provider === 'google-local'
      ? 'Glasses Opus capture active. Stop to transcribe and translate with Google Local.'
      : 'Glasses Opus capture active. Stop for a simulated transcript and translation.');
    if (ended) void stopCapture('duration limit');
  } catch (error) {
    if (token === generation && !stopped) {
      if (state.micPreference === 'automatic' && state.provider === 'simulation')
        await showSample(mode, `Automatic microphone fallback after capture failure: ${error.message || error}`);
      else {
        update({ mic: 'none' });
        showError(`Microphone unavailable: ${error.message || error}`);
      }
    }
  } finally {
    if (token === generation) { opening = false; render(); }
  }
}

function stopSpeech() {
  speech.stop();
  $('playback').textContent = 'Playback: stopped';
  if (state.status === 'speaking') update({ status: 'translated', phase: 'Complete' });
}

async function speak() {
  if (processing) return;
  if (!state.translated || state.mode !== 'respond') return;
  if (opening || session) await stopCapture('before playback');
  if (opening || session) return;
  const language = LANGUAGES.find(({ id }) => id === state.target);
  try {
    speech.speak(state.translated, language.speech, Number($('volume').value) / 100, (status) => {
      $('playback').textContent = `Playback: ${status}`;
      update({ status: status === 'speaking' ? 'speaking' : status.startsWith('error') ? 'error' : 'translated',
        phase: status === 'speaking' ? 'Speaking' : status.startsWith('error') ? 'Error' : 'Complete' });
    });
    if (!speech.available) notice('Simulated playback only. This WebView has no speechSynthesis output.');
  } catch (error) {
    update({ status: 'error', phase: 'Error' });
    notice(`Speech playback failed: ${error.message || error}`);
  }
}

function handleMessage(message) {
  const ack = decodeAck(message);
  if (ack && ack.kind === 0) {
    if (stateSync.acknowledge(ack.sequence, ack.accepted) && !ack.accepted)
      notice('Glasses rejected the subtitle packet.');
    return;
  }
  const command = decodeControl(message);
  if (!command) return;
  void gm.plugin.sendMessage(ACK_CHANNEL, encodeAck(command.sequence, 1)).catch(() => {});
  if (lastControlSequence === command.sequence) return;
  lastControlSequence = command.sequence;
  if (command.action === ACTION.toggle) {
    if (opening || session) void stopCapture('glasses button');
    else void begin(state.mode);
  } else if (command.action === ACTION.switchMode && !opening && !session && !processing) {
    chooseMode(state.mode === 'listen' ? 'respond' : 'listen');
    void savePreferences();
  } else if (command.action === ACTION.replay) void speak();
}

function bindUi() {
  for (const language of LANGUAGES) {
    for (const id of ['source', 'target']) {
      const option = document.createElement('option');
      option.value = language.id;
      option.textContent = language.name;
      $(id).append(option);
    }
  }
  for (const id of ['source', 'target']) $(id).addEventListener('change', () => {
    if (opening || session || processing) { render(); return; }
    const source = $('source').value;
    const target = $('target').value;
    if (!validPair(source, target)) {
      render(); notice('Source and target must be different languages.'); return;
    }
    invalidateTranslation();
    update({ source, target, status: 'ready', phase: 'Ready', original: '', translated: '',
      recognitionResult: 'none', translationResult: 'none', translationError: '' }); void savePreferences();
  });
  $('swap').addEventListener('click', swapDirection);
  $('provider').addEventListener('change', () => {
    if (opening || session || processing) { render(); return; }
    const provider = $('provider').value;
    if (!['simulation', 'google-local'].includes(provider)) { render(); return; }
    invalidateTranslation(); stopSpeech();
    update({ provider, status: 'ready', phase: 'Ready', original: '', translated: '',
      recognitionResult: 'none', translationResult: 'none', translationError: '' });
    notice(provider === 'google-local'
      ? 'Google Local selected. Start the backend on this Mac before translating.'
      : 'Simulation selected. No cloud translation request will be sent.');
    void savePreferences();
  });
  $('mic').addEventListener('change', () => {
    state.micPreference = $('mic').value;
    render(); void savePreferences();
  });
  $('listen').addEventListener('click', () => void begin('listen'));
  $('respond').addEventListener('click', () => void begin('respond'));
  $('stop').addEventListener('click', () => void stopCapture());
  $('demo-listen').addEventListener('click', () => {
    if (processing || opening || session) return;
    invalidateTranslation(); chooseMode('listen'); void showSample('listen');
  });
  $('demo-respond').addEventListener('click', () => {
    if (processing || opening || session) return;
    invalidateTranslation(); chooseMode('respond'); void showSample('respond');
  });
  $('speak').addEventListener('click', () => void speak());
  $('repeat').addEventListener('click', () => void speak());
  $('stop-speech').addEventListener('click', stopSpeech);
  $('volume').addEventListener('input', () => {
    $('volume-value').textContent = `${$('volume').value}%`; void savePreferences();
  });
}

async function initialize() {
  bindUi(); render();
  try {
    await gm.ready();
    bridgeReady = true;
    offMessage = gm.plugin.onMessage(handleMessage);
    offConnection = gm.device.onConnection(({ connected: value }) => {
      connected = Boolean(value);
      if (!connected) {
        lastControlSequence = null;
        stateSync.reset();
        if (processing && state.mic === 'glasses') {
          invalidateTranslation();
          update({ status: 'error', phase: 'Error', translated: '',
            recognitionResult: state.recognitionResult === 'google' ? 'google' : 'error',
            translationResult: state.recognitionResult === 'google' ? 'error' : 'none',
            translationError: 'Glasses disconnected. Audio processing was cancelled.' });
        }
        if (opening || session) void stopCapture('device disconnected');
        notice('Glasses disconnected. Phone demo remains available.');
      } else sendState(true);
    });
    offCapture = gm.audio.onCaptureState((event) => {
      if (event.state === 'error' && (opening || session)) {
        captureAbort?.abort();
        if (session) void stopCapture('host error');
        notice(`Capture error: ${event.message || event.errorCode || 'unknown'}`);
      }
    });
    offLifecycle = gm.on('runtime.lifecycleChanged', ({ state: next }) => {
      if (['suspended', 'stopped', 'failed'].includes(next)) {
        if (translationAbort) {
          invalidateTranslation();
          Object.assign(state, { status: 'ready', phase: 'Ready', translated: '', translationError: '' });
          render();
        }
        captureAbort?.abort();
        if (session) void stopCapture('runtime stopped');
        stopSpeech(); stateSync.reset();
      } else if (next === 'running') sendState(true);
    });
    try {
      const saved = (await gm.storage.get(storageKey)).value;
      if (saved && validPair(saved.source, saved.target)) {
        state.source = saved.source; state.target = saved.target;
        state.provider = saved.provider === 'google-local' ? 'google-local' : 'simulation';
        state.micPreference = ['automatic', 'glasses'].includes(saved.micPreference)
          ? saved.micPreference : 'automatic';
        if (Number.isInteger(saved.volume) && saved.volume >= 0 && saved.volume <= 100)
          $('volume').value = String(saved.volume);
        $('volume-value').textContent = `${$('volume').value}%`;
      }
    } catch { notice('Storage permission unavailable; preferences remain in this page.'); }
    const capabilities = await gm.runtime.getCapabilities();
    audioAvailable = Boolean(capabilities.audio?.transport === 'message-port' &&
      capabilities.audio?.payload === 'binary-envelope-v1' &&
      capabilities.methods?.includes('audio.openCapture'));
    try {
      connected = Boolean((await gm.device.getInfo()).connected);
      await gm.device.subscribeEvents(['connection']);
    } catch { connected = false; }
    render(); sendState(true);
    notice(audioAvailable && connected
      ? 'Glasses Opus capture available. Google Local transcribes recordings; Simulation uses labeled samples.'
      : 'Glasses capture unavailable. Demo buttons recognize sample text and use the selected translation provider.');
  } catch (error) {
    notice(`MemoMind Bridge unavailable: ${error.message || error}. Demo conversations remain available.`);
  }
}

window.addEventListener('pagehide', () => {
  stopped = true; invalidateTranslation(); clearTimeout(captureTimer); stateSync.close();
  captureAbort?.abort(); if (session) void session.stop().catch(() => {});
  speech.stop(); offMessage?.(); offConnection?.(); offCapture?.(); offLifecycle?.();
});

void initialize();
