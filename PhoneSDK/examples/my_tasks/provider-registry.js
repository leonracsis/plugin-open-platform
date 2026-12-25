import { localJsonProvider } from './local-json-provider.js';
import { microsoftTodoProvider } from './microsoft-todo-provider.js';

function planned(id, label) {
  return Object.freeze({
    id, label,
    importSnapshot() {
      throw new Error(`${label} adapter is planned; no account connection is configured`);
    },
  });
}

export const providers = Object.freeze({
  'local-json': localJsonProvider,
  'microsoft-todo': microsoftTodoProvider,
  'apple-reminders': planned('apple-reminders', 'Apple Reminders'),
  todoist: planned('todoist', 'Todoist'),
});
