# MemoTranslate Subtitles

This Glass plugin is the dedicated subtitle companion for
`PhoneSDK/examples/my_translate`. It uses the public LVGL Host API and a
versioned custom application-message protocol. The phone owns audio capture
and all translation data; the Glass plugin never receives credentials or audio.
The 1.1 protocol adds provider, recognition outcome, translation outcome, and
processing phase to version-2 state packets. Captions identify Google Speech-to-Text
and Google Translate only after their respective successful operations. Simulation
and failed operations have separate captions. Version-1 state packets from an older
phone remain readable as simulated results; button controls and ACKs remain version 1.

On a 600×350 GRAY_4 display, the layout uses the Host font line height,
explicit zero-padding labels, a two-line original preview, and a taller
translated-text window. Accessory up/down/page/scroll controls advance or
rewind the translated text one wrapped line. Primary single-click toggles
capture, double-click switches Listen/Respond, triple-click requests replay,
and long press calls `app_exit`. Physical triple-click requires firmware that
forwards the action; Studio support does not prove hardware support.

Build from the repository root with `.venv/bin/python build.py glass`. The
generated GMP and review attachments are in
`GlassSDK/build-host/.build/my_translate/`. Pair protocol details and
simulation limits are in the phone README.
