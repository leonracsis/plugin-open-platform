# MemoTasks Glass viewer

MemoTasks displays task title, due date, completion status, active provider,
and last successful provider synchronization time through the public LVGL Host
API. On a 600x350 display, three to five task rows fit at once according to
the Host font's line height. The selected row uses black text on a white
background; other rows use white text on black. The list scrolls automatically
to keep the selected row visible. Each row
uses a status indicator (`[ ]`, `[~]`, or `[x]`), a separate due-date column,
and dot truncation for long titles. Dates appear at the right when the Host's
text measurement leaves enough title space. The footer shows `Task X of Y`. It starts
with three clearly labeled Local JSON sample tasks. The Glass
plugin holds only a bounded display copy in RAM; the PhoneSDK companion owns
persistent task storage and JSON export. There are no account credentials,
secrets, or tokens in the GMP.

## Controls

- Primary single-click: next task.
- Primary double-click: previous task.
- Primary triple-click: first task.
- Primary long press: exit through `app_exit`.
- Right/down/page down/scroll down trigger: next task.
- Left/up/page up/scroll up trigger: previous task.

Navigation wraps. If no task is stored for the selected provider, the screen
shows an empty state and `Task 0 of 0`. Studio supports triple-click simulation;
physical triple-click delivery depends on device firmware support. A
disconnected Glass plugin keeps the last received
snapshot for its current run. After a stop or restart it returns to sample data
until the companion sends another snapshot. Provider data remains in phone
storage when switching providers or restarting the Glass plugin.

## Build and preview

From the repository root, run `.venv/bin/python build.py glass`. The matching
`my_tasks.gmp`, `my_tasks.review.json`, and `my_tasks.review-source.enc` appear
under `GlassSDK/build-host/.build/my_tasks/`.

In MemoMind Plugin Studio, import the repository workspace, refresh both
catalogs, select **MemoTasks Library** on the phone, and confirm that
**MemoTasks** is selected automatically as its compatible Glass provider. For
a glasses-only sample preview, clear the phone component and select MemoTasks.
Use the Studio primary and navigation controls to exercise the UI. Browser
Studio does not execute GMP files.

## Local message contract v1

The companion uses the documented `gm.plugin.sendMessage` route; the Glass
plugin receives `GM_PLUGIN_EVENT_BT_MESSAGE`. The Glass manifest provides
`gm.memo-tasks` version `1.0`. Phone to Glass uses channel `19796`; Glass to
phone ACK uses `19797`. These are application channels, not a new Host API.

Snapshot bytes are: version `1`, sequence, provider-name byte length, sync-label
byte length, task count; then UTF-8 provider and sync label bytes; then for
each task a title length and UTF-8 bytes, due-label length and UTF-8 bytes,
and status byte (`0` not started, `1` in progress, `2` completed). Lengths are
one byte each. Limits are 64 visible tasks, 80 title bytes, 16 due bytes,
24 provider bytes, 32 sync bytes, and 6500 packet bytes. The Glass plugin
validates the complete packet before replacing the current snapshot. It replies
with three bytes: version, sequence, status (`0` accepted, `1` rejected).
The phone treats the ACK as receipt by the Glass application, not a Microsoft
or other provider synchronization result.

The Glass side copies borrowed message bytes into bounded static storage, never
retains the event pointer, and frees its Host-owned LVGL children on stop. The
optional call UI extension hides the plugin tree during a system call overlay.

See [the phone companion](../../../PhoneSDK/examples/my_tasks/README.md) for
storage, JSON import/export, and planned cloud adapters.
