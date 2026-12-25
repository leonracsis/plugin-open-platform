export const PROVIDERS = Object.freeze({
  'local-json': 'Local JSON',
  'microsoft-todo': 'Microsoft To Do',
  'apple-reminders': 'Apple Reminders',
  todoist: 'Todoist',
});

export function emptyStore() {
  return { schemaVersion: 1, activeProvider: 'local-json', lastSuccessfulSync: {}, tasks: [] };
}

function validProvider(id) {
  if (!Object.hasOwn(PROVIDERS, id)) throw new Error(`Unknown provider: ${id}`);
  return id;
}

function bounded(value, name, maximum = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum)
    throw new Error(`Invalid ${name}`);
  return value.trim();
}

export function normalizeTask(input) {
  if (!input || typeof input !== 'object') throw new Error('Invalid task');
  const providerId = validProvider(input.providerId);
  const sourceId = bounded(input.sourceId, 'source task ID');
  const listId = bounded(input.listId, 'source list ID');
  const title = bounded(input.title, 'title', 1024);
  const dueDate = input.dueDate == null || input.dueDate === '' ? null : input.dueDate;
  if (dueDate !== null && (typeof dueDate !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
      !Number.isFinite(Date.parse(`${dueDate}T00:00:00Z`)) ||
      new Date(`${dueDate}T00:00:00Z`).toISOString().slice(0, 10) !== dueDate))
    throw new Error('Invalid due date');
  const status = input.status;
  if (!['notStarted', 'inProgress', 'completed'].includes(status))
    throw new Error('Invalid status');
  return { providerId, sourceId, listId, title, dueDate, status };
}

const taskKey = task => JSON.stringify([task.providerId, task.listId, task.sourceId]);

export function mergeTasks(store, incoming) {
  if (!Array.isArray(incoming) || incoming.length > 10000) throw new Error('Invalid task batch');
  const normalized = incoming.map(normalizeTask);
  const next = structuredClone(store);
  const positions = new Map(next.tasks.map((task, index) => [taskKey(task), index]));
  let added = 0;
  let updated = 0;
  for (const task of normalized) {
    const key = taskKey(task);
    if (positions.has(key)) {
      const index = positions.get(key);
      if (JSON.stringify(next.tasks[index]) !== JSON.stringify(task)) {
        next.tasks[index] = task;
        updated += 1;
      }
    } else {
      positions.set(key, next.tasks.length);
      next.tasks.push(task);
      added += 1;
    }
  }
  return { store: next, added, updated };
}

export function switchProvider(store, providerId) {
  validProvider(providerId);
  return { ...store, activeProvider: providerId };
}

export function activeTasks(store) {
  return store.tasks.filter(task => task.providerId === store.activeProvider);
}

export function markSuccessfulSync(store, providerId, timestamp) {
  validProvider(providerId);
  if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp)))
    throw new Error('Invalid synchronization time');
  return { ...store, lastSuccessfulSync: { ...store.lastSuccessfulSync, [providerId]: timestamp } };
}

export function exportBackup(store) {
  return JSON.stringify({
    schemaVersion: 1,
    activeProvider: validProvider(store.activeProvider),
    lastSuccessfulSync: store.lastSuccessfulSync,
    tasks: store.tasks.map(normalizeTask),
  }, null, 2);
}

export function restoreBackup(store, text) {
  const backup = JSON.parse(text);
  if (!backup || backup.schemaVersion !== 1 || !Array.isArray(backup.tasks) ||
      !backup.lastSuccessfulSync || typeof backup.lastSuccessfulSync !== 'object')
    throw new Error('Unsupported backup');
  validProvider(backup.activeProvider);
  const merged = mergeTasks(store, backup.tasks);
  const lastSuccessfulSync = { ...merged.store.lastSuccessfulSync };
  for (const [providerId, timestamp] of Object.entries(backup.lastSuccessfulSync)) {
    validProvider(providerId);
    if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp)))
      throw new Error('Invalid backup synchronization time');
    if (!lastSuccessfulSync[providerId] || timestamp > lastSuccessfulSync[providerId])
      lastSuccessfulSync[providerId] = timestamp;
  }
  merged.store.lastSuccessfulSync = lastSuccessfulSync;
  return merged;
}

export function loadStore(value) {
  if (!value) return emptyStore();
  const restored = restoreBackup(emptyStore(), JSON.stringify(value)).store;
  return switchProvider(restored, value.activeProvider);
}
