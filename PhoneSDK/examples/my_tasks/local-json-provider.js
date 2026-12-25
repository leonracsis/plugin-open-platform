import { normalizeTask } from './task-model.js';

// Provider contract: id, label, importSnapshot(text) -> normalized tasks.
// Future adapters can obtain their own records and return the same task model.
export const localJsonProvider = {
  id: 'local-json',
  label: 'Local JSON',
  importSnapshot(text) {
    const document = JSON.parse(text);
    if (!document || document.schemaVersion !== 1 ||
        document.providerId !== this.id ||
        typeof document.listId !== 'string' || !Array.isArray(document.tasks))
      throw new Error('Expected a Local JSON task list');
    return document.tasks.map(task => normalizeTask({
      providerId: this.id,
      listId: document.listId,
      sourceId: task.sourceId,
      title: task.title,
      dueDate: task.dueDate,
      status: task.status,
    }));
  },
};
