# MemoTasks Library

MemoTasks Library is the offline phone companion for the MemoTasks Glass
viewer. It starts with `sample-tasks.json`, stores normalized tasks with the
public `gm.storage` API when granted, and can send the active provider's
snapshot to Glass. Local JSON import and JSON backup export work without a
cloud account. Export places the full backup in the text box for copying.

The common task model is `{ providerId, listId, sourceId, title, dueDate,
status }`. `providerId` is one of `local-json`, `microsoft-todo`,
`apple-reminders`, or `todoist`. `listId` and `sourceId` preserve the source's
identities. Import merges by the tuple `(providerId, listId, sourceId)`:
repeated imports update existing records instead of creating duplicates.
Changing the active provider filters the view and does not remove any tasks.
Backup import merges all providers and retains the current active provider.
The backup includes per-provider last successful synchronization timestamps;
local JSON imports do not pretend to be cloud synchronization.

## Local JSON input

Paste JSON in this form and choose **Import local JSON**:

```json
{
  "schemaVersion": 1,
  "providerId": "local-json",
  "listId": "personal",
  "tasks": [
    { "sourceId": "task-1", "title": "Read notes", "dueDate": "2027-01-03", "status": "notStarted" }
  ]
}
```

`dueDate` can be `null`. Status is `notStarted`, `inProgress`, or `completed`.
Use **Export backup JSON** to copy a complete backup, then **Merge backup** to
restore or migrate it. Storage permission denial leaves tasks in memory for the
current page only and is reported in the UI. Message permission denial or a
disconnected device leaves stored tasks available offline. Re-send after
reconnection if an earlier send failed. Glass displays at most the first 64
tasks for the active provider; the phone store and backup retain the rest.

## Build and preview

From the repository root:

```sh
.venv/bin/python build.py glass
node PhoneSDK/tools/build-mmpkg.mjs PhoneSDK/examples/my_tasks PhoneSDK/dist/my_tasks-0.2.0.mmpkg
node --test PhoneSDK/tools/test/my_tasks.test.mjs
```

Select **MemoTasks Library** and **MemoTasks** in Desktop Studio. The Web
manifest requires the Glass protocol `gm.memo-tasks` 1.0 and the MemoTasks
GMP identity. The source manifests and packages still require Studio discovery,
automatic matching, and runtime checks. Browser Studio can preview the phone
page but does not run this custom GMP.

## Provider interface and Microsoft design

Every adapter has `id`, `label`, and `importSnapshot(text)`, returning normalized
tasks. The Local JSON adapter implements it. Apple Reminders and Todoist
adapters are placeholders that reject import until an authorized source is
implemented. The Microsoft adapter provides only a pure `fromGraphList(listId,
records)` mapper. It has no sign-in or network call.

A future Microsoft To Do connector belongs in the phone component. Use a
registered public client application supporting personal Microsoft accounts,
a validated redirect URI, authorization code with PKCE, and delegated
`Tasks.Read`. Verify that the chosen sign-in flow works in the actual MemoMind
App WebView and Desktop Studio before implementing it. Use Microsoft Graph
v1.0 `GET /me/todo/lists`, then
`GET /me/todo/lists/{todoTaskListId}/tasks`, following paged `@odata.nextLink`
results. Map each Graph `id` and list `id` to the model's `sourceId` and
`listId`. Map `title`, `dueDateTime`, and `status` for read-only display. Update
`lastSuccessfulSync` only after a complete successful fetch and merge. Handle
consent denial, token expiration, network failure, and empty lists while
retaining the offline cache. Never send or store access tokens in Glass messages.
The present Web manifest declares no network permission because it makes no
network requests.

SDK references: `PhoneSDK/docs/web-plugin/application-messaging.md`,
`PhoneSDK/docs/web-plugin/capability-contract.md`,
`GlassSDK/docs/PROTOCOL_COMPATIBILITY.md`.

Microsoft references: [List lists](https://learn.microsoft.com/en-us/graph/api/todo-list-lists?view=graph-rest-1.0),
[List tasks](https://learn.microsoft.com/en-us/graph/api/todotasklist-list-tasks?view=graph-rest-1.0),
[Task resource](https://learn.microsoft.com/en-us/graph/api/resources/todotask?view=graph-rest-1.0),
[MSAL Browser](https://learn.microsoft.com/en-us/entra/msal/javascript/browser/about-msal-browser).
