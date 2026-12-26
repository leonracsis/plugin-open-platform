// The wire message is a replaceable subtitle snapshot. Coalesce only updates
// that arrive within one short UI turn; retain retries until a business ACK.
export function createStateSync({ encode, send, onError, onTimeout,
  setTimer = setTimeout, clearTimer = clearTimeout,
  coalesceMs = 35, retryMs = 1200, maxAttempts = 3 }) {
  let sequence = 0;
  let queued = null;
  let queueTimer = null;
  let pending = null;
  let acknowledged = null;
  let closed = false;

  const same = (left, right) => left && right && left.length === right.length &&
    left.every((value, index) => value === right[index]);

  function clearQueue() {
    if (queueTimer !== null) clearTimer(queueTimer);
    queueTimer = null;
    queued = null;
  }

  function clearPending() {
    if (pending?.timer !== null && pending?.timer !== undefined) clearTimer(pending.timer);
    pending = null;
  }

  async function attempt(record) {
    if (closed || pending !== record) return;
    record.attempts += 1;
    try {
      await send(record.packet);
    } catch (error) {
      if (pending !== record || closed) return;
      onError(error);
      if (['PERMISSION_DENIED', 'NOT_SUPPORTED', 'INVALID_REQUEST'].includes(error?.code)) {
        clearPending();
        return;
      }
    }
    if (pending !== record || closed) return;
    record.timer = setTimer(() => {
      if (pending !== record || closed) return;
      if (record.attempts >= maxAttempts) {
        clearPending();
        onTimeout();
      } else void attempt(record);
    }, retryMs);
  }

  function flush() {
    queueTimer = null;
    const next = queued;
    queued = null;
    if (!next || closed) return;
    clearPending();
    sequence = (sequence + 1) & 255;
    const packet = next.slice();
    packet[1] = sequence;
    const record = { sequence, snapshot: next, packet, attempts: 0, timer: null };
    pending = record;
    void attempt(record);
  }

  return {
    publish(state, { force = false } = {}) {
      if (closed) return;
      const snapshot = encode(state, 0);
      if (!force && pending && same(snapshot, pending.snapshot)) {
        clearQueue();
        return;
      }
      if (!force && queued && same(snapshot, queued)) return;
      if (!force && !pending && !queued && same(snapshot, acknowledged)) return;
      clearQueue();
      queued = snapshot;
      queueTimer = setTimer(flush, coalesceMs);
    },
    acknowledge(sequenceNumber, accepted) {
      if (!pending || pending.sequence !== sequenceNumber) return false;
      acknowledged = accepted ? pending.snapshot : null;
      clearPending();
      return true;
    },
    reset() {
      clearQueue();
      clearPending();
      acknowledged = null;
    },
    close() {
      closed = true;
      clearQueue();
      clearPending();
      acknowledged = null;
    },
  };
}
