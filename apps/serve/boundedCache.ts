export interface CacheLimits {
  /** Most entries kept at once. */
  entries: number;
  /** Most bytes kept at once, across all entries. */
  bytes: number;
  /** How long an entry stays usable, in milliseconds. */
  ttl: number;
  /** Largest single entry worth keeping. Defaults to a quarter of `bytes`. */
  item?: number;
}
interface Held<T> {
  value: T;
  size: number;
  expires: number;
}

/**
 * Finished results kept in memory for a short time. Bounded three ways so a
 * busy hour cannot grow it: entry count, total bytes and age. The least
 * recently used entry goes first.
 */
export class BoundedCache<T extends { bytes: Uint8Array }> {
  private items = new Map<string, Held<T>>();
  private total = 0;
  constructor(private limits: CacheLimits) {}

  get(key: string, now = Date.now()): T | undefined {
    const held = this.items.get(key);
    if (!held) return undefined;
    this.items.delete(key);
    if (held.expires <= now) {
      this.total -= held.size;
      return undefined;
    }
    // Re-inserting moves the entry to the recently used end.
    this.items.set(key, held);
    return held.value;
  }
  /** Returns false when the value is too large to be worth keeping. */
  set(key: string, value: T, now = Date.now()): boolean {
    const size = value.bytes.length;
    this.delete(key);
    if (size > (this.limits.item ?? this.limits.bytes / 4)) return false;
    for (const [name, held] of this.items) {
      if (held.expires <= now) this.delete(name);
    }
    for (const name of this.items.keys()) {
      if (
        this.items.size < this.limits.entries &&
        this.total + size <= this.limits.bytes
      ) break;
      this.delete(name);
    }
    this.items.set(key, { value, size, expires: now + this.limits.ttl });
    this.total += size;
    return true;
  }
  delete(key: string) {
    const held = this.items.get(key);
    if (!held) return;
    this.items.delete(key);
    this.total -= held.size;
  }
  clear() {
    this.items.clear();
    this.total = 0;
  }
  get size() {
    return this.items.size;
  }
  get bytes() {
    return this.total;
  }
}

/**
 * Lets a fixed number of jobs run at once and refuses the rest, so a queue
 * can never build up behind a slow one.
 */
export class Slots {
  private active = 0;
  constructor(private limit: number) {}
  async run<T>(work: () => Promise<T>, busy: () => Error): Promise<T> {
    if (this.active >= this.limit) throw busy();
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
    }
  }
}
