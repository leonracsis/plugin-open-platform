# MemoTranslate 1.3.0 prototype

This is a paired Studio prototype. The phone plugin owns language preferences,
sample recognition, selectable translation, glasses Opus capture, and optional
WebView speech synthesis. The Glass plugin renders the subtitle snapshot and
sends button requests. Google Local calls the Mac backend for transcription
and translation of glasses recordings. Simulation keeps sample recognition
and translation.

## Run

From the repository root, package this phone plugin without rebuilding other examples:

```sh
cd PhoneSDK && npm run pack:plugin -- examples/my_translate dist/my_translate-1.3.0.mmpkg
```

Start `tools/memo-translate-server/` with `GOOGLE_TRANSLATE_API_KEY` and
working Speech-to-Text ADC before selecting Google Local. In Desktop Studio, import this repository workspace and
refresh both catalogs.
Select **MemoTranslate** on the phone. Verify it automatically selects
**MemoTranslate Subtitles** on Glass, then run the pair. If automatic selection
does not occur, inspect the manifests and generated packages before selecting
the Glass plugin manually. Use **Demo incoming speech** and **Demo outgoing
speech** to see both subtitle directions without microphone permission. Choose
**Simulation** for sample recognition and translation or **Google Local** for
real transcription and translation of glasses audio. Demo buttons remain
labeled samples; Google Local translates their sample recognition text. Change languages, swap direction, and exercise
single/double/triple/long button input.
Accessory up/down/page/scroll controls move the translated subtitle by one
wrapped line. The phone displays the full transcript and translation.

Built packages are `PhoneSDK/dist/my_translate-1.3.0.mmpkg` and
`GlassSDK/build-host/.build/my_translate/my_translate.gmp`, with matching
`.review.json` and `.review-source.enc` beside the GMP.

## What is simulated

The sample recognition engine supports English, Spanish, French, Dutch, Filipino,
Portuguese, Mandarin Chinese, and Japanese. Each mode has a complete sample
conversation in each language. Source and target must differ. Glasses capture
uses the SDK's unified Opus recording contract when the Host advertises it.
In Simulation mode, a successful recording still produces labeled sample
recognition and translation. In Google Local mode, the phone converts the
recording with `opusRecordingToOgg`, sends it with the selected source language
to `http://127.0.0.1:8765/transcribe`, displays the real transcript, and sends
it with both selected languages to `http://127.0.0.1:8765/translate`. The real
translation appears on the phone and in the existing glasses subtitle state.
Recording stops before either request. Failure at either stage stays visible
and never substitutes sample text. Phone status shows Listening, Processing
audio, Transcribing, Translating, Complete, or Error.
The Glass companion shows the active processing phase and separate recognition
and translation captions. In Google Local mode, each Google caption appears
only after that operation succeeds. Demo recognition remains labeled Simulated
even when Google translates its sample text. A failed operation shows Error;
switching providers clears previous results.
The API key remains only on the Mac backend. Google Local failures are shown
as persistent phone errors and do not silently switch to Simulation. The optional `network`
permission lets Simulation remain usable if network access is denied. The
backend CORS policy permits Desktop Studio's dynamic loopback origin and
Browser Studio's default `http://127.0.0.1:4173` origin. On request failure,
the phone console logs only the WebView origin and failure category or HTTP
status. A packaged plugin running on an
iPhone cannot reach a Mac service through the iPhone's own `127.0.0.1`.
The iPhone microphone option is disabled because this SDK only exposes glasses
capture. In Simulation mode, Automatic uses a labeled sample when glasses
capture is unavailable and reports the fallback. Google Local requires a
working glasses microphone; its Demo buttons are explicitly sample based.

Speak and Repeat use WebView `speechSynthesis` only if that API exists. The
user can set volume and stop speaking. If the WebView has no speech synthesis,
the phone reports simulated playback with no audible output. The SDK has no
native text-to-speech method or forced iPhone speaker route; only an actual
iPhone run can verify audible output. Audio capture stops before speaking.

## Pair protocol 1.1

`gm.memo-translate` 1.1 uses decimal channels 19810 (phone to Glass state),
19811 (Glass to phone control), and 19812 (both directions ACK). State packets
use version byte `2` and an 8-bit sequence:
`[version, sequence, mode, status, mic, sourceIndex, targetIndex,
provider, recognitionResult, translationResult, phase, originalLength,
translatedLength, originalUtf8..., translatedUtf8...]`.
Provider is Simulation=0 or Google Local=1. Each result is
None=0, Simulated=1, Google=2, Error=3. Phase is Ready=0, Listening=1,
Processing audio=2, Transcribing=3, Translating=4, Complete=5, Error=6,
Speaking=7. The Glass companion also accepts older version-1 state packets,
which have no provenance and are displayed as simulated.
Each text field is at most 180 UTF-8 bytes. Modes are Listen=0, Respond=1;
status values 0..5 are ready/listening/translating/translated/speaking/error;
mic values 0..3 are none/glasses/iPhone/sample. Language indices follow
`languages.js` order. Glass control and ACK retain version byte `1`.
Glass control is `[version, sequence, action]`, with
toggle=1, switch mode=2, replay=3. ACK is
`[version, sequence, kind, result]`, with state kind=0, control kind=1,
accepted=0, rejected=1. Receivers validate lengths and ranges before state
changes, acknowledge valid duplicates, and ignore duplicate actions. The
phone coalesces replaceable state changes within 35 ms, skips snapshots that
match the last acknowledged state, and retries states twice after 1.2 seconds
without an ACK. Glass retries controls twice after 600 ms. A new state
supersedes an older pending state; reconnection forces a fresh snapshot.

## Extension points

`engines.js` defines separate recognition, translation, and synthesis
adapters. Google credentials remain on the Mac backend. Real
iPhone microphone capture requires a supported
MemoMind runtime API or verified WebView capability. Continuous listening is
outside this version.
