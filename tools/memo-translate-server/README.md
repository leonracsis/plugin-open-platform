# MemoTranslate local Google backend

This standalone Node.js 24 server translates text through Google Cloud Translation Basic v2. It listens only on `127.0.0.1` and has no MemoMind Bridge dependency. The MemoTranslate phone plugin can select Google Local or Simulation.

## Installation

Use the existing Node.js 24 installation. The server uses only Node built-in modules, so there are no npm packages to install. From this directory, run `node --version` to confirm version 24 and `npm test` to run the automated tests. Tests mock Google and do not use an API key or bill a project.

In Google Cloud, enable Cloud Translation API and create an API key for Basic v2. Restrict the key to the Cloud Translation API. Keep it outside the repository. Google documents the [Basic v2 translate endpoint](https://docs.cloud.google.com/translate/docs/reference/rest/v2/translate) and [language codes](https://docs.cloud.google.com/translate/docs/languages).

## Start

From `tools/memo-translate-server/`:

```sh
export GOOGLE_TRANSLATE_API_KEY='<your-key>'
npm start
```

The server binds `http://127.0.0.1:8765`. Do not put the key in the URL, curl arguments, or a file committed to Git. Set it in your shell or a local secret manager. The server refuses to start without the key.

## Environment variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `GOOGLE_TRANSLATE_API_KEY` | Required Google Cloud Translation Basic v2 API key | none |
| `MEMO_TRANSLATE_PORT` | Local listening port, 1–65535 | `8765` |
| `MEMO_TRANSLATE_ALLOWED_ORIGINS` | Comma-separated exact browser origins allowed by CORS; setting it replaces the defaults | `http://127.0.0.1:4173,http://localhost:4173,tauri://localhost` plus Desktop Studio's `http://127.0.0.1` ephemeral port |
| `MEMO_TRANSLATE_DIAGNOSTICS` | Set to `1` to log method, sanitized origin, and CORS decision for `/translate` | off |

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

## Security and operational limits

The API key stays in the backend process; it is never sent to the glasses or returned to the client. The server does not log request bodies, upstream URLs, responses, or credentials. Optional diagnostics log only the HTTP method, sanitized origin, and CORS decision. It sends translation text and the API key to Google over HTTPS, with the key in the `x-goog-api-key` header. Its HTTP listener is local, but **any local process can call it and consume its daily allowance**. CORS limits browser origins only. Do not expose or proxy this port to a network. Use only one server instance against the quota file; the file is not a multi-process locking service. The 50/day limit is a local safeguard, not a Google billing cap. Configure Google Cloud quotas and billing controls separately.

The MemoTranslate phone plugin has explicit Google Local and Simulation modes. Simulation remains available while the local service is stopped or unavailable; Google Local reports a connection error rather than silently switching providers. Restart the backend after changing its CORS configuration or server code. Desktop Studio and Browser Studio use different origins; use the optional diagnostics to check the origin received by the backend.
