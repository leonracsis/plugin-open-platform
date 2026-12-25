import { createGMPlugin } from './vendor/gm-plugin-web-sdk.esm.js';
import { PROVIDERS, activeTasks, emptyStore, exportBackup, loadStore,
  mergeTasks, restoreBackup, switchProvider } from './task-model.js';
import { providers } from './provider-registry.js';
import { ACK_CHANNEL, decodeAck, encodeSnapshot, TASK_CHANNEL } from './protocol.js';

const gm = createGMPlugin();
const storageKey = 'memo-tasks-store-v1';
const $ = id => document.getElementById(id);
let store = emptyStore();
let bridgeReady = false;
let sequence = 0;
let pendingAck = null;
let sendQueue = Promise.resolve();
let saveQueue = Promise.resolve();
let offMessages = null;

function status(message) { $('status').textContent = message; }

function render() {
  $('provider').value = store.activeProvider;
  $('provider-note').textContent = store.activeProvider === 'local-json'
    ? 'Local JSON is available offline.'
    : `${PROVIDERS[store.activeProvider]} connection is planned. Saved tasks remain available offline.`;
  const stamp = store.lastSuccessfulSync[store.activeProvider];
  $('sync-time').textContent = stamp ? `Last successful sync: ${stamp}` : 'Last successful sync: Never';
  const list = $('tasks');
  list.replaceChildren();
  for (const task of activeTasks(store)) {
    const item = document.createElement('li');
    item.textContent = task.title;
    const detail = document.createElement('small');
    detail.textContent = `${task.dueDate ?? 'No due date'} · ${task.status} · ${task.listId}/${task.sourceId}`;
    item.append(detail);
    list.append(item);
  }
  if (!list.children.length) {
    const item = document.createElement('li');
    item.textContent = 'No tasks saved for this provider.';
    list.append(item);
  }
}

async function persist() {
  if (!bridgeReady) return false;
  const snapshot = store;
  saveQueue = saveQueue.catch(() => undefined).then(() => gm.storage.set(storageKey, snapshot));
  try {
    await saveQueue;
    return true;
  } catch {
    return false;
  }
}

function waitForAck(nextSequence) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAck = null;
      reject(new Error('Glasses did not confirm the task snapshot'));
    }, 4000);
    pendingAck = { sequence: nextSequence, resolve, reject, timer };
  });
}

async function sendCurrent() {
  if (!bridgeReady) {
    status('Bridge unavailable. Tasks remain available in this page.');
    return;
  }
  sequence = (sequence + 1) & 255;
  const { data, total, visible } = encodeSnapshot(store, PROVIDERS, sequence);
  const acknowledgment = waitForAck(sequence);
  void acknowledgment.catch(() => undefined);
  try {
    await gm.plugin.sendMessage(TASK_CHANNEL, data);
    await acknowledgment;
    status(`Glasses confirmed ${visible} of ${total} active tasks.`);
  } catch (error) {
    if (pendingAck?.sequence === sequence) {
      clearTimeout(pendingAck.timer);
      pendingAck = null;
    }
    status(`Glasses update failed: ${error.message || error}. Saved tasks remain offline.`);
  }
}

function queueSend() {
  sendQueue = sendQueue.then(sendCurrent, sendCurrent);
}

async function updateStore(next, message) {
  store = next;
  render();
  const saved = await persist();
  status(saved ? message : `${message} Storage unavailable; changes are in memory only.`);
  queueSend();
}

function bindControls() {
  const selector = $('provider');
  for (const [id, label] of Object.entries(PROVIDERS)) {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = label;
    selector.append(option);
  }
  selector.addEventListener('change', () => {
    void updateStore(switchProvider(store, selector.value), `Showing ${PROVIDERS[selector.value]}.`);
  });
  $('send').addEventListener('click', queueSend);
  $('import').addEventListener('click', () => {
    try {
      const tasks = providers['local-json'].importSnapshot($('json').value);
      const result = mergeTasks(store, tasks);
      void updateStore(result.store, `Imported ${result.added} new; updated ${result.updated}.`);
    } catch (error) { status(error.message || String(error)); }
  });
  $('restore').addEventListener('click', () => {
    try {
      const result = restoreBackup(store, $('json').value);
      void updateStore(result.store, `Backup merged: ${result.added} new; updated ${result.updated}.`);
    } catch (error) { status(error.message || String(error)); }
  });
  $('export').addEventListener('click', () => {
    $('json').value = exportBackup(store);
    $('json').focus();
    $('json').select();
    status('Backup JSON is ready to copy.');
  });
}

async function start() {
  bindControls();
  try {
    const response = await fetch('./sample-tasks.json');
    if (!response.ok) throw new Error('Sample JSON unavailable');
    store = mergeTasks(store, providers['local-json'].importSnapshot(await response.text())).store;
    render();
    status('Sample tasks loaded.');
  } catch (error) { status(`Sample load failed: ${error.message || error}`); }
  try {
    await gm.ready();
    bridgeReady = true;
    offMessages = gm.plugin.onMessage(message => {
      if (message.channel !== ACK_CHANNEL) return;
      const ack = decodeAck(message);
      if (!ack || !pendingAck || ack.sequence !== pendingAck.sequence) return;
      const waiter = pendingAck;
      pendingAck = null;
      clearTimeout(waiter.timer);
      ack.accepted ? waiter.resolve() : waiter.reject(new Error('Glasses rejected snapshot'));
    });
    try {
      const saved = (await gm.storage.get(storageKey)).value;
      if (saved) store = loadStore(saved);
      else await persist();
      render();
    } catch (error) { status(`Storage unavailable: ${error.message || error}. Using in-memory tasks.`); }
    queueSend();
  } catch (error) { status(`Bridge unavailable: ${error.message || error}. Sample tasks remain visible.`); }
}

window.addEventListener('pagehide', () => {
  offMessages?.();
  offMessages = null;
  if (pendingAck) {
    clearTimeout(pendingAck.timer);
    pendingAck.reject(new Error('Page closed'));
    pendingAck = null;
  }
});

void start();
