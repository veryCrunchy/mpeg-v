import { HttpError } from "./http.ts";
import type { SettingsStore } from "./settingsStore.ts";

export interface CacheOptions {
  /** How long a read is reused, in milliseconds. */
  ttl?: number;
  /** While the store fails, how long to answer from memory before asking it again. */
  retry?: number;
  /** Most answers kept. The oldest go first. */
  limit?: number;
  now?: () => number;
}

/**
 * Remembers what a remote store answered. Every posted audio file asks for
 * its server's channel rules, its blocks and its look, and a round trip to
 * the CMS for each would slow every conversion.
 *
 * - A read is reused for `ttl`. "Nothing saved" is remembered too.
 * - A save made through this worker replaces the remembered answer at once.
 *   Changes made elsewhere (the CMS's own pages, the admin command, another
 *   worker) show up within `ttl`.
 * - When the store cannot be reached, a read answers with the last value it
 *   knew, however old, and asks again after `retry`: a conversion goes ahead
 *   with settings that may be slightly out of date instead of failing. A read
 *   with nothing remembered fails, as it would without the cache, so a block
 *   that cannot be checked still refuses the job.
 * - Saves are never answered from memory. A failed save rejects, and the next
 *   read of that record asks the store again, because a save that timed out
 *   may still have been applied.
 */
export function cachedStore(
  inner: SettingsStore,
  options: CacheOptions = {},
): SettingsStore {
  const ttl = options.ttl ?? 30_000, retry = options.retry ?? 10_000;
  const limit = options.limit ?? 5_000, now = options.now ?? Date.now;
  const known = new Map<string, { value: unknown; until: number }>();
  const loading = new Map<string, Promise<unknown>>();
  let saves = 0, quietUntil = 0;

  function remember(key: string, value: unknown) {
    known.delete(key);
    known.set(key, { value: structuredClone(value), until: now() + ttl });
    if (known.size > limit) known.delete(known.keys().next().value!);
  }
  async function read<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = known.get(key);
    if (hit && now() < hit.until) return structuredClone(hit.value) as T;
    let pending = loading.get(key) as Promise<T> | undefined;
    if (!pending) {
      // A read that overlaps a save may carry the older value: do not keep it.
      const started = saves;
      pending = load().then((value) => {
        if (started === saves) remember(key, value);
        return value;
      }).finally(() => {
        if (loading.get(key) === pending) loading.delete(key);
      });
      loading.set(key, pending);
    }
    try {
      return structuredClone(await pending);
    } catch (error) {
      const last = known.get(key);
      // A 4xx is about the request, not the store's health.
      if (!last || error instanceof HttpError && error.status < 500) {
        throw error;
      }
      last.until = now() + retry;
      if (now() >= quietUntil) {
        quietUntil = now() + 60_000;
        console.error(
          "Settings store cannot be reached. Answering from memory until it returns.",
        );
      }
      return structuredClone(last.value) as T;
    }
  }
  async function save<T>(
    key: string,
    work: () => Promise<T>,
    stored: (result: T) => unknown = (result) => result,
  ): Promise<T> {
    try {
      const result = await work();
      remember(key, stored(result));
      return result;
    } catch (error) {
      const last = known.get(key);
      if (last) last.until = 0;
      throw error;
    } finally {
      saves++;
      loading.delete(key);
    }
  }

  return {
    getPreference: (scope, id) =>
      read(`look:${scope}:${id}`, () => inner.getPreference(scope, id)),
    putPreference: (scope, id, values, expected) =>
      save(
        `look:${scope}:${id}`,
        () => inner.putPreference(scope, id, values, expected),
      ),
    getChannelRules: (guildId) =>
      read(`channels:${guildId}`, () => inner.getChannelRules(guildId)),
    patchChannelRules: (guildId, changes) =>
      save(
        `channels:${guildId}`,
        () => inner.patchChannelRules(guildId, changes),
      ),
    getBlock: (scope, id) =>
      read(`block:${scope}:${id}`, () => inner.getBlock(scope, id)),
    // Only the operator lists blocks, and wants the current list.
    listBlocks: () => inner.listBlocks(),
    putBlock: (scope, id, reason, createdAt) =>
      save(
        `block:${scope}:${id}`,
        () => inner.putBlock(scope, id, reason, createdAt),
      ),
    removeBlock: (scope, id) =>
      save(
        `block:${scope}:${id}`,
        () => inner.removeBlock(scope, id),
        () => undefined,
      ),
    getStatsOptions: (scope, id) =>
      read(`stats:${scope}:${id}`, () => inner.getStatsOptions(scope, id)),
    patchStatsOptions: (scope, id, changes) =>
      save(
        `stats:${scope}:${id}`,
        () => inner.patchStatsOptions(scope, id, changes),
      ),
    close: () => inner.close(),
  };
}
