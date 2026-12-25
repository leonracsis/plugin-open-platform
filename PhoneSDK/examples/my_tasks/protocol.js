export const TASK_CHANNEL = 19796;
export const ACK_CHANNEL = 19797;
export const WIRE_VERSION = 1;
export const MAX_VISIBLE_TASKS = 64;
const encoder = new TextEncoder();

function field(text, maximum) {
  const bytes = [];
  for (const character of String(text)) {
    const part = encoder.encode(character);
    if (bytes.length + part.length > maximum) break;
    bytes.push(...part);
  }
  if (!bytes.length) throw new Error('Display field is empty');
  return bytes;
}

export function encodeSnapshot(store, names, sequence) {
  const provider = field(names[store.activeProvider], 24);
  const stamp = store.lastSuccessfulSync[store.activeProvider];
  const sync = field(stamp
    ? `Last sync: ${stamp.slice(0, 16).replace('T', ' ')} UTC`
    : 'Last sync: Never', 32);
  const selected = store.tasks.filter(task => task.providerId === store.activeProvider);
  const visible = selected.slice(0, MAX_VISIBLE_TASKS);
  const data = [WIRE_VERSION, sequence & 255, provider.length, sync.length,
    visible.length, ...provider, ...sync];
  for (const task of visible) {
    const title = field(task.title, 80);
    const due = field(task.dueDate ? `Due: ${task.dueDate}` : 'Due: None', 16);
    const status = task.status === 'completed' ? 2 : task.status === 'inProgress' ? 1 : 0;
    data.push(title.length, ...title, due.length, ...due, status);
  }
  if (data.length > 6500) throw new Error('Snapshot exceeds device limit');
  return { data: Uint8Array.from(data), total: selected.length, visible: visible.length };
}

export function decodeAck(message) {
  if (message.channel !== ACK_CHANNEL || !(message.data instanceof Uint8Array) ||
      message.data.length !== 3 || message.data[0] !== WIRE_VERSION) return null;
  return { sequence: message.data[1], accepted: message.data[2] === 0 };
}
