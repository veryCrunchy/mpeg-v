/**
 * Allows each key a number of uses per window. Used where a button makes the
 * worker render something, so one person cannot keep it busy by clicking.
 */
export class RateLimit {
  private uses = new Map<string, number[]>();
  constructor(
    private limit: number,
    private windowMs: number,
    private capacity = 5000,
  ) {}
  /** Counts one use and returns true, or returns false when the key has run out. */
  take(key: string, now = Date.now()): boolean {
    const recent = (this.uses.get(key) ?? []).filter((time) =>
      time > now - this.windowMs
    );
    // Moved to the end, so the keys idle for longest are the ones dropped.
    this.uses.delete(key);
    if (recent.length >= this.limit) {
      this.uses.set(key, recent);
      return false;
    }
    recent.push(now);
    this.uses.set(key, recent);
    if (this.uses.size > this.capacity) {
      this.uses.delete(this.uses.keys().next().value!);
    }
    return true;
  }
  get size() {
    return this.uses.size;
  }
}
/** Pictures one person may ask for: enough to browse, too few to hammer. */
export const pictureLimit = new RateLimit(12, 30_000);
