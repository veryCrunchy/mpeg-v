import { createError } from "h3";
import { readLimited } from "../../utils/core/streams";
import { validDiscordId } from "../../utils/core/audioVideo";
import type { MetricOrigin } from "../../utils/core/metrics";
import {
  parseRecognition,
  type Recognition,
  recogniseFailures,
  type RecogniseFailure,
  songText,
  uploadLabel,
} from "../../utils/core/song";

/**
 * The recognition services are free and shared with everyone else who uses
 * them, so each signed-in account gets a small allowance. Kept in memory: a
 * restart starts the count again.
 * The worker keeps the same count for requests that reach it another way.
 */
export class SongAllowance {
  private used = new Map<string, number[]>();
  constructor(private perMinute = 5, private perDay = 30) {}
  private recent(userId: string, now: number) {
    return (this.used.get(userId) ?? []).filter((time) =>
      now - time < 86_400_000
    );
  }
  /** Refuses an account that has used its allowance, before its file is read. */
  check(userId: string, now = Date.now()) {
    const times = this.recent(userId, now);
    if (times.length >= this.perDay) throw refusal(429, songText.limit, "limit");
    if (
      times.filter((time) => now - time < 60_000).length >= this.perMinute ||
      this.used.size >= 50_000
    ) throw refusal(429, songText.busy, "busy");
  }
  /** Counts one recognition that is about to be asked for. */
  count(userId: string, now = Date.now()) {
    if (this.used.size > 5_000) {
      for (const [id, times] of this.used) {
        if (times.every((time) => now - time >= 86_400_000)) this.used.delete(id);
      }
    }
    this.used.set(userId, [...this.recent(userId, now), now]);
  }
}
export const songAllowance = new SongAllowance();

/** An error the page can tell apart by `data.code`. */
function refusal(statusCode: number, statusMessage: string, code: RecogniseFailure) {
  return createError({ statusCode, statusMessage, data: { code } });
}

/**
 * Sends one uploaded file to the worker's recognition route for a verified
 * account and reads the answer. Every refusal carries a short message that
 * can be shown as it is, and a code the page uses to pick what to show.
 */
export async function recogniseUpload(
  options: {
    base: string;
    token: string;
    userId: string;
    /** Whether the upload came from the website or the Activity. */
    origin?: MetricOrigin;
    name?: unknown;
    bytes: Uint8Array;
    signal?: AbortSignal;
  },
  fetcher: typeof fetch = fetch,
): Promise<Recognition> {
  const unavailable = () => refusal(503, songText.unavailable, "unavailable");
  // Without a worker to ask, recognition is simply not there.
  if (!options.base || !options.token) {
    throw refusal(503, songText.notSetUp, "not_set_up");
  }
  if (!validDiscordId(options.userId)) throw unavailable();
  const signal = AbortSignal.any([
    AbortSignal.timeout(100_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  const url = new URL("/recognise", options.base);
  url.searchParams.set("userId", options.userId);
  url.searchParams.set("name", uploadLabel(options.name));
  if (options.origin) url.searchParams.set("origin", options.origin);
  let response: Response, bytes: Uint8Array;
  try {
    response = await fetcher(url, {
      method: "POST",
      body: new Uint8Array(options.bytes),
      signal,
      headers: {
        Authorization: `Bearer ${options.token}`,
        "Content-Type": "application/octet-stream",
      },
    });
    bytes = response.body
      // Room for the cover art, which travels inside the answer.
      ? await readLimited(response.body, 768 * 1024, signal)
      : new Uint8Array();
  } catch {
    throw unavailable();
  }
  let body: { error?: unknown; code?: unknown } | undefined;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { /* Handled below as an answer that cannot be used. */ }
  if (response.ok) {
    try {
      return parseRecognition(body);
    } catch {
      throw unavailable();
    }
  }
  const code = recogniseFailures.find((item) => item === body?.code);
  if (code === "not_set_up") throw refusal(503, songText.notSetUp, code);
  // The worker writes its 4xx messages for the person who asked. Its other
  // answers, and a refused service token, are not theirs to read.
  if (
    code && typeof body?.error === "string" &&
    [403, 413, 422, 429].includes(response.status)
  ) throw refusal(response.status, body.error.slice(0, 300), code);
  // Always 503, never 502 or 504: the proxies in front of this site replace
  // those with their own page, and the message would never arrive.
  throw unavailable();
}
