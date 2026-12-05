// What happened in the world, in order. The body adds events; the mind reads
// them through tool results, through `wait`, or through a push when it is away.

const AMBIENT = new Set(['time', 'weather']);

export class EventLog {
  constructor({ max = 400 } = {}) {
    this.max = max;
    this.items = [];
    this.nextId = 1;
    this.seen = 0;
    this.waiters = new Set();
    this.listeners = new Set();
    this.readers = new Set();
  }

  /**
   * wake: worth ending a `wait` for. ring: worth calling a mind that is away
   * (the bell, a push); the same as wake unless said otherwise. Anything else
   * is told at the next occasion.
   */
  add(kind, text, { wake = false, ring = wake } = {}) {
    const ev = { id: this.nextId++, t: Date.now(), kind, text, wake, ring, pushed: false };
    this.items.push(ev);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    if (wake) for (const w of [...this.waiters]) w();
    for (const l of this.listeners) {
      try { l(ev); } catch { /* a listener's problem is not the log's */ }
    }
    return ev;
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  /** Called whenever the mind has read what was unread: whatever was rung for is old news now. */
  onTake(fn) { this.readers.add(fn); return () => this.readers.delete(fn); }

  unseen() { return this.items.filter((e) => e.id > this.seen); }

  /**
   * Everything not yet read, marked as read. Of the ambient kinds (time of
   * day, weather) only the newest of each is told: after hours away, twenty
   * sunsets are not news.
   */
  take() {
    const u = this.unseen();
    if (u.length) {
      this.seen = u[u.length - 1].id;
      for (const r of this.readers) {
        try { r(u); } catch { /* a reader's problem is not the log's */ }
      }
    }
    const newest = new Map();
    for (const e of u) if (AMBIENT.has(e.kind)) newest.set(e.kind, e.id);
    return u.filter((e) => !AMBIENT.has(e.kind) || newest.get(e.kind) === e.id);
  }

  hasUnseenWake() { return this.items.some((e) => e.id > this.seen && e.wake); }

  get waiting() { return this.waiters.size > 0; }

  /** Resolves true as soon as something worth waking for is unread, false after ms. */
  waitForWake(ms) {
    return new Promise((resolve) => {
      if (this.hasUnseenWake()) { resolve(true); return; }
      let timer = null;
      const finish = (value) => {
        clearTimeout(timer);
        this.waiters.delete(onWake);
        resolve(value);
      };
      const onWake = () => finish(true);
      timer = setTimeout(() => finish(false), ms);
      this.waiters.add(onWake);
    });
  }
}

export function ago(t, now = Date.now()) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 2) return 'just now';
  if (s < 90) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

export function formatEvents(events, now = Date.now()) {
  return events.map((e) => `[${ago(e.t, now)}] ${e.text}`).join('\n');
}
