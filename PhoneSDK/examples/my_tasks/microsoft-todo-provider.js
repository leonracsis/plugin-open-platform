import { normalizeTask } from './task-model.js';

// Pure Graph v1.0 mapping. Authentication and HTTP are deliberately separate.
export const microsoftTodoProvider = Object.freeze({
  id: 'microsoft-todo',
  label: 'Microsoft To Do',
  importSnapshot() {
    throw new Error('Microsoft sign-in and Graph synchronization are not configured');
  },
  fromGraphList(listId, records) {
    if (!Array.isArray(records)) throw new Error('Invalid Graph task collection');
    return records.map(record => {
      const dateTime = record?.dueDateTime?.dateTime;
      const dueDate = typeof dateTime === 'string' ? dateTime.slice(0, 10) : null;
      const status = record?.status === 'completed' ? 'completed' :
        record?.status === 'inProgress' ? 'inProgress' : 'notStarted';
      return normalizeTask({
        providerId: this.id,
        sourceId: record?.id,
        listId,
        title: record?.title,
        dueDate,
        status,
      });
    });
  },
});
