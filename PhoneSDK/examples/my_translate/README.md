# MemoTranslate 1.0 prototype

This is a paired Studio prototype. The phone plugin owns language preferences,
sample recognition and translation, glasses Opus capture, and optional WebView
speech synthesis. The Glass plugin renders the subtitle snapshot and sends
button requests. No cloud calls, credentials, or live transcription are used.

## Run

From the repository root:

```sh
.venv/bin/python build.py glass
.venv/bin/python build.py web
```

In Desktop Studio, import this repository workspace and refresh both catalogs.
Select **MemoTranslate** on the phone. Verify it automatically selects
**MemoTranslate Subtitles** on Glass, then run the pair. If automatic selection
does not occur, inspect the manifests and generated packages before selecting
the Glass plugin manually. Use **Demo incoming speech** and **Demo outgoing
speech** to see both subtitle directions without microphone permission. Change
languages, swap direction, and exercise single/double/triple/long button input.
Accessory up/down/page/scroll controls move the translated subtitle by one
wrapped line. The phone always displays full sample text.

Built packages are `PhoneSDK/dist/my_translate-1.0.0.mmpkg` and
`GlassSDK/build-host/.build/my_translate/my_translate.gmp`, with matching
`.review.json` and `.review-source.enc` beside the GMP.

## What is simulated

The sample engine supports English, Spanish, French, Dutch, Filipino,
Portuguese, Mandarin Chinese, and Japanese. Each mode has a complete sample
conversation in each language. Source and target must differ. Glasses capture
uses the SDK's unified Opus recording contract when the Host advertises it,
but the Opus bytes are **not** transcribed; after a successful recording the
sample recognizer generates a clearly labeled phrase. No paid provider is
contacted. The iPhone microphone option is disabled because this SDK only
exposes glasses capture. Automatic mode uses a labeled sample when glasses
capture is unavailable, and reports the fallback.

Speak and Repeat use WebView `speechSynthesis` only if that API exists. The
user can set volume and stop speaking. If the WebView has no speech synthesis,
the phone reports simulated playback with no audible output. The SDK has no
native text-to-speech method or forced iPhone speaker route; only an actual
iPhone run can verify audible output. Audio capture stops before speaking.

## Pair protocol v1

`gm.memo-translate` 1.0 uses decimal channels 19810 (phone to Glass state),
19811 (Glass to phone control), and 19812 (both directions ACK). Every packet
has a version byte `1` and an 8-bit sequence. State is
`[version, sequence, mode, status, mic, sourceIndex, targetIndex,
originalLength, translatedLength, originalUtf8..., translatedUtf8...]`.
Each text field is at most 180 UTF-8 bytes. Modes are Listen=0, Respond=1;
status values 0..5 are ready/listening/translating/translated/speaking/error;
mic values 0..3 are none/glasses/iPhone/sample. Language indices follow
`languages.js` order. Glass control is `[version, sequence, action]`, with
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
adapters. A future secure companion backend can handle Google Speech-to-Text,
Translation, and optional Text-to-Speech. Map `languages.js` language IDs to
provider codes there. Keep provider credentials on that backend; introduce
network permissions and requests only after verifying the runtime and
authentication design. Real iPhone microphone capture requires a supported
MemoMind runtime API or verified WebView capability. Continuous listening is
outside this version.
