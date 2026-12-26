# MemoTranslate local Google backend

This standalone Node.js 24 server translates text through Google Cloud Translation Basic v2 and accepts short Ogg Opus recordings for Google Cloud Speech-to-Text v1. It listens only on `127.0.0.1` and has no MemoMind Bridge dependency. The MemoTranslate phone plugin uses `/transcribe` and `/translate` for glasses recordings in Google Local mode.

## Installation

Use the existing Node.js 24 installation. From this directory, run `npm ci` to install the locked Google Auth Library dependency, `node --version` to confirm version 24, and `npm test` to run the automated tests. Tests mock Google and do not use an API key or bill a project.

In Google Cloud, enable Cloud Translation API and create an API key for Basic v2. Restrict the key to the Cloud Translation API. Keep it outside the repository. Google documents the [Basic v2 translate endpoint](https://docs.cloud.google.com/translate/docs/reference/rest/v2/translate) and [language codes](https://docs.cloud.google.com/translate/docs/languages).

For speech recognition, enable **Cloud Speech-to-Text API** in the Google Cloud project and use Google Application Default Credentials (ADC). On this Mac, ADC is already configured to impersonate `memotranslate-speech@project-972f5a7c-9458-444f-a43.iam.gserviceaccount.com` in project `project-972f5a7c-9458-444f-a43`. The backend uses Google's Node auth library with the `cloud-platform` scope to refresh short-lived impersonated access tokens, then calls [Speech-to-Text v1 `speech:recognize`](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v1/speech/recognize). No service account JSON key is needed. The source account must have permission to impersonate the service account. This is separate from the Translation Basic v2 API key. Without usable ADC, `/translate` still works and `/transcribe` returns an authentication error. See [Google's ADC impersonation guide](https://docs.cloud.google.com/docs/authentication/use-service-account-impersonation).

## Start

From `tools/memo-translate-server/`:

```sh
export GOOGLE_TRANSLATE_API_KEY='<your-key>'
unset GOOGLE_APPLICATION_CREDENTIALS # use the existing local ADC impersonation configuration
npm start
```

The server binds `http://127.0.0.1:8765`. Do not put the key in the URL, curl arguments, or a file committed to Git. Set it in your shell or a local secret manager. The server refuses to start without the key.

## Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `GOOGLE_TRANSLATE_API_KEY` | Required Google Cloud Translation Basic v2 API key | none |
| `GOOGLE_APPLICATION_CREDENTIALS` | Optional ADC configuration path; leave unset to use `gcloud auth application-default login` credentials | unset |
| `MEMO_TRANSLATE_PORT` | Local listening port, 1–65535 | `8765` |
| `MEMO_TRANSLATE_ALLOWED_ORIGINS` | Comma-separated exact browser origins allowed by CORS; setting it replaces the defaults | `http://127.0.0.1:4173,http://localhost:4173,tauri://localhost` plus Desktop Studio's `http://127.0.0.1` ephemeral port |
| `MEMO_TRANSLATE_DIAGNOSTICS` | Set to `1` to log method, sanitized origin, and CORS decision for `/translate` and `/transcribe` | off |

Desktop Studio on macOS serves its phone WebView from a loopback port assigned at startup. With the default configuration, the server accepts only `tauri://localhost`, the two Browser Studio origins above, and `http://127.0.0.1` with a numeric port in the macOS ephemeral range 49152–65535. It echoes the exact accepted origin; it never sends `Access-Control-Allow-Origin: *`. If you set `MEMO_TRANSLATE_ALLOWED_ORIGINS`, list each exact origin explicitly; the dynamic Desktop port allowance is then disabled. The server rejects other browser `Origin` values, including `null`. Requests without an `Origin`, such as curl, are accepted. CORS does not authenticate callers.

## Test with curl

With the server running:

```sh
curl --fail-with-body -sS \
  -H 'Content-Type: application/json' \
  -d '{"text":"Hello","source":"en","target":"es"}' \
  http://127.0.0.1:8765/translate
```

Successful response:

```json
{"translatedText":"Hola"}
```

The supported MemoTranslate language IDs are `en`, `es`, `fr`, `nl`, `fil`, `pt`, `zh`, and `ja`. `zh` maps to Google's `zh-CN`; all other IDs map directly. Source and target must differ. Text must be nonempty and at most 1000 Unicode characters. Valid requests are capped at 50 per UTC day, including Google failures; the count survives a server restart in `.data/quota.json`. Invalid requests do not consume quota. The server makes one Google request per accepted translation and never retries it. Google failures return 502 and timeouts return 504.

### Transcription contract

`POST /transcribe` accepts JSON with a MemoTranslate language ID and a base64 encoded **Ogg Opus** recording:

```json
{"language":"en","audioBase64":"<base64 of Ogg Opus bytes>"}
```

On success it returns `{"transcript":"recognized words"}`. An empty `transcript` means Google returned no speech results. The phone plugin calls `gm.audio.openRecording({ maxDurationMs: 10000 })`, stops the recording, passes its result to the SDK's `opusRecordingToOgg(result)`, then base64 encodes the Blob bytes. The SDK capture format is mono Opus with 16 kHz input and 20 ms frames. Raw concatenated Opus frames are not an Ogg file. The backend accepts mono 16 kHz Ogg Opus from that helper and standard muxers such as FFmpeg. It checks the single-stream Ogg page sequence, continuation flags, checksums, headers, packet boundaries, Opus TOC durations, and 48 kHz granule positions. Several packets may share a page; the final page may trim the encoder tail. The 10-second limit uses playable duration after the header's pre-skip and final trim. A cropped stream with nonstandard initial granule offsets remains unsupported. The backend does not decode the compressed Opus frames; Google performs codec decoding. It accepts at most 128 KiB of Ogg audio and 180 KiB of JSON request body. Valid requests count toward a separate **30 per UTC day** limit in `.data/transcription-quota.json`, including Google failures. Invalid requests do not consume quota. ADC acquisition and recognition calls each have an 8 second timeout. The backend sends one recognition request and does not retry it. Authentication errors and provider failures return 502; unavailable credentials or quota storage return 503; timeouts return 504.

Speech language mapping uses Google's v1 recognition codes: `en-US`, `es-ES`, `fr-FR`, `nl-NL`, `fil-PH`, `pt-PT`, `cmn-Hans-CN`, and `ja-JP`. These differ from Translation Basic v2 language IDs and from WebView speech synthesis settings. See [Google's v1 language list](https://docs.cloud.google.com/speech-to-text/docs/v1/speech-to-text-supported-languages) and [`OGG_OPUS` recognition format](https://docs.cloud.google.com/speech-to-text/docs/reference/rest/v1/RecognitionConfig).

To test with an Ogg Opus file produced from MemoMind's recording helper, run this from the backend directory while the server is running:

```sh
node -e 'const fs = require("node:fs"); process.stdout.write(JSON.stringify({language:"en",audioBase64:fs.readFileSync(process.argv[1]).toString("base64")}))' /path/to/memomind-recording.ogg \
  | curl --fail-with-body -sS -H 'Content-Type: application/json' --data-binary @- http://127.0.0.1:8765/transcribe
```

## Security and operational limits

The API key and ADC credentials stay on the Mac; neither is sent to the glasses or returned to the client. The server does not log request bodies, upstream URLs, responses, or credentials. Optional diagnostics log only the HTTP method, sanitized origin, and CORS decision. It sends translation text and the API key to Google over HTTPS, with the key in the `x-goog-api-key` header; speech audio and a short-lived bearer token go to Google Speech-to-Text over HTTPS. Its HTTP listener is local, but **any local process can call it and consume its daily allowance**. CORS limits browser origins only. Do not expose or proxy this port to a network. Use only one server instance against the quota files; they are not a multi-process locking service. The daily limits are local safeguards, not Google billing caps. Configure Google Cloud quotas and billing controls separately.

The MemoTranslate phone plugin has explicit Google Local and Simulation modes. Simulation remains available while the local service is stopped or unavailable; Google Local reports a connection error rather than silently switching providers. Restart the backend after changing its CORS configuration or server code. Desktop Studio and Browser Studio use different origins; use the optional diagnostics to check the origin received by the backend.
