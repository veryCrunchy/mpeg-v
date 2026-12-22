import { createError, getHeader, type H3Event, isError } from "h3";
import { createHash } from "node:crypto";
import { readBoundedBody } from "./files";
import { readLimited } from "../../utils/core/streams";
import {
  shareDisplayName,
  shareText,
  validShareId,
} from "../../utils/core/share";

/** Where the worker is and the token for it. Neither reaches the browser. */
export interface ShareService {
  base: string;
  token: string;
}
/** The worker that keeps shared files: the conversion worker, or the settings one when only that is set. */
export function shareService(
  config: {
    conversionUrl: string;
    conversionToken: string;
    preferencesUrl: string;
    preferencesToken: string;
  },
): ShareService {
  return config.conversionUrl
    ? { base: config.conversionUrl, token: config.conversionToken }
    : { base: config.preferencesUrl, token: config.preferencesToken };
}
const unavailable = () =>
  createError({
    statusCode: 503,
    statusMessage: shareText.unavailable,
    data: { code: "unavailable" },
  });
const address = (service: ShareService, path: string) => {
  if (!service.base || !service.token) throw unavailable();
  return `${service.base.replace(/\/+$/, "")}/shares${path}`;
};
/**
 * Turns a refusal from the worker into this site's own. The worker writes its
 * 4xx messages for the person, with a code the page can tell apart; anything
 * else is not theirs to read.
 */
async function refusal(response: Response, signal?: AbortSignal) {
  let body: { error?: unknown; code?: unknown } | undefined;
  try {
    body = response.body
      ? JSON.parse(
        new TextDecoder().decode(
          await readLimited(response.body, 4096, signal),
        ),
      )
      : undefined;
  } catch { /* Answered as unavailable below. */ }
  if (
    response.status >= 400 && response.status < 500 &&
    typeof body?.error === "string" && typeof body.code === "string"
  ) {
    return createError({
      statusCode: response.status,
      statusMessage: body.error.slice(0, 300),
      data: { code: body.code },
    });
  }
  // Always 503, never 502 or 504: the proxies in front of this site replace
  // those with their own page, and the message would never arrive.
  return unavailable();
}
/** Calls one of the worker's share routes and reads its JSON answer. */
export async function shareJson<T>(
  service: ShareService,
  path: string,
  method = "GET",
  body?: unknown,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const url = address(service, path);
  const signal = AbortSignal.timeout(25_000);
  let response: Response;
  try {
    response = await fetcher(url, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${service.token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw unavailable();
  }
  if (!response.ok) throw await refusal(response, signal);
  try {
    return JSON.parse(
      new TextDecoder().decode(
        response.body
          ? await readLimited(response.body, 256 * 1024, signal)
          : new Uint8Array(),
      ),
    );
  } catch {
    throw unavailable();
  }
}

/** An id from the address, or a plain "gone": a made-up id finds nothing either way. */
export function shareId(value: unknown, what: "file" | "request" = "file"): string {
  if (!validShareId(value)) {
    throw createError({
      statusCode: 410,
      statusMessage: what === "file" ? shareText.gone : shareText.requestGone,
      data: { code: what === "file" ? "gone" : "request_gone" },
    });
  }
  return value;
}
/** A small JSON body, read with a limit. */
export async function smallJson(
  event: H3Event,
): Promise<Record<string, unknown>> {
  try {
    const value = JSON.parse(
      (await readBoundedBody(event, 4096)).toString("utf8"),
    );
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return value;
    }
  } catch (error) {
    if (isError(error) && error.statusCode === 413) throw error;
  }
  throw createError({ statusCode: 400, statusMessage: "Invalid request." });
}
/** An upload ticket as the worker gives them out. */
export function uploadTicket(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z2-7]{52}$/.test(value)) {
    throw createError({
      statusCode: 410,
      statusMessage: shareText.linkGone,
      data: { code: "link_gone" },
    });
  }
  return value;
}

/**
 * Passes one piece of an upload on to the worker as it arrives, without
 * holding it in memory. More bytes than a piece may have end the request.
 */
export async function relayChunk(
  service: ShareService,
  piece: { ticket: string; index: number; userId: string },
  body: ReadableStream<Uint8Array>,
  limit: number,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<{ received: number; next: number; chunks: number }> {
  const url = `${
    address(service, `/uploads/${piece.ticket}/${piece.index}`)
  }?userId=${piece.userId}`;
  let size = 0;
  const bounded = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) controller.error(new RangeError("Piece too large."));
        else controller.enqueue(chunk);
      },
    }),
  );
  const stop = AbortSignal.any([
    // A piece that takes this long is not arriving any more.
    AbortSignal.timeout(15 * 60_000),
    ...(signal ? [signal] : []),
  ]);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "PUT",
      body: bounded,
      signal: stop,
      headers: {
        Authorization: `Bearer ${service.token}`,
        "Content-Type": "application/octet-stream",
      },
      // Node sends a streamed body only when told the answer comes after it.
      duplex: "half",
    } as RequestInit);
  } catch {
    if (size > limit) {
      throw createError({
        statusCode: 413,
        statusMessage: "This piece is larger than agreed.",
        data: { code: "size" },
      });
    }
    // The browser went away or the worker did: the same piece can be sent again.
    throw createError({
      statusCode: 503,
      statusMessage: "This piece did not arrive. It is sent again.",
      data: { code: "retry" },
    });
  }
  if (!response.ok) throw await refusal(response);
  return await response.json();
}

/** The headers of a download that are passed on to the browser as they are. */
export const downloadHeaders = [
  "content-type",
  "content-disposition",
  "content-length",
  "content-range",
  "accept-ranges",
  "etag",
  "last-modified",
  "cache-control",
  "x-content-type-options",
] as const;
/**
 * Asks the worker for a stored file, or the part of it the browser wants.
 * The answer's body is the file itself and is streamed on, never collected.
 */
export async function openDownload(
  service: ShareService,
  id: string,
  options: { range?: string; ifRange?: string; grant?: string },
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  const url = new URL(address(service, `/files/${id}/content`));
  if (options.grant) url.searchParams.set("grant", options.grant);
  let response: Response;
  try {
    response = await fetcher(url, {
      signal,
      headers: {
        Authorization: `Bearer ${service.token}`,
        ...(options.range ? { Range: options.range } : {}),
        ...(options.ifRange ? { "If-Range": options.ifRange } : {}),
        // Unpacked bytes would no longer match the length and ranges given.
        "Accept-Encoding": "identity",
      },
    });
  } catch {
    throw unavailable();
  }
  if (response.ok || response.status === 416) return response;
  throw await refusal(response);
}

/**
 * Who a request without a sign-in comes from, for rate limits only. The proxy
 * in front of the site names the visitor; without it, the connection's own
 * address is all there is.
 */
export function clientKey(event: H3Event): string {
  const named = getHeader(event, "cf-connecting-ip") ??
    getHeader(event, "x-forwarded-for")?.split(",")[0];
  return (named?.trim() || event.node.req.socket.remoteAddress || "unknown")
    .slice(0, 64);
}
/** A short stand-in for an address, so reports can be told apart without keeping it. */
export const clientMark = (key: string) =>
  createHash("sha256").update(`mpeg-v share ${key}`).digest("hex").slice(0, 16);

/**
 * Counts requests per minute for one kind of thing. Kept apart from the
 * site's other limits, because its keys can come from visitors who are not
 * signed in: filling it up must not lock anyone out of anything else.
 */
export class VisitorLimit {
  private windows = new Map<string, { count: number; reset: number }>();
  constructor(private capacity = 20_000) {}
  take(key: string, limit: number, now = Date.now()) {
    for (const [id, entry] of this.windows) {
      if (entry.reset <= now) this.windows.delete(id);
    }
    // Past capacity everyone new shares one allowance instead of being refused outright.
    const name = this.windows.has(key) || this.windows.size < this.capacity
      ? key
      : "everyone else";
    const entry = this.windows.get(name) ?? { count: 0, reset: now + 60_000 };
    if (entry.count >= limit) {
      throw createError({
        statusCode: 429,
        statusMessage: "Please wait a minute before trying again.",
        data: { code: "slow_down" },
      });
    }
    entry.count++;
    this.windows.set(name, entry);
  }
}
export const visitorLimit = new VisitorLimit();

/** Lets a few things run at once for each key, and so many in all. */
export class Slots {
  private held = new Map<string, number>();
  private total = 0;
  constructor(private each: number, private all: number) {}
  /** Takes a place, or refuses. The function given back frees it, once. */
  take(key: string): () => void {
    const mine = this.held.get(key) ?? 0;
    if (mine >= this.each || this.total >= this.all) {
      throw createError({
        statusCode: 429,
        statusMessage: "Too much is being transferred right now. Try again shortly.",
        data: { code: "busy" },
      });
    }
    this.held.set(key, mine + 1);
    this.total++;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.total--;
      const left = (this.held.get(key) ?? 1) - 1;
      if (left > 0) this.held.set(key, left);
      else this.held.delete(key);
    };
  }
}
/** Pieces being uploaded: two for an account, 16 in all. */
export const uploadSlots = new Slots(2, 16);
/** Downloads being streamed: four for a visitor, 48 in all. */
export const downloadSlots = new Slots(4, 48);

/**
 * Remembers for a short while whose token this is, for the pieces of an
 * upload only. A large file is a hundred requests or more: asking Discord
 * about each would slow it down and can run into Discord's own limits. The
 * worker still checks every piece against the account that started the upload.
 */
export class KnownTokens {
  private known = new Map<string, { id: string; until: number }>();
  constructor(private milliseconds = 120_000, private capacity = 2000) {}
  private key = (authorization: string) =>
    createHash("sha256").update(authorization).digest("hex");
  get(authorization: string | undefined, now = Date.now()) {
    if (!authorization) return;
    const key = this.key(authorization), entry = this.known.get(key);
    if (entry && entry.until > now) return entry.id;
    this.known.delete(key);
  }
  set(authorization: string, id: string, now = Date.now()) {
    for (const [key, entry] of this.known) {
      if (entry.until <= now) this.known.delete(key);
    }
    if (this.known.size >= this.capacity) return;
    this.known.set(this.key(authorization), {
      id,
      until: now + this.milliseconds,
    });
  }
}
export const knownTokens = new KnownTokens();

/**
 * The display name of a signed-in account, asked of Discord with the
 * person's own token. Shown to whoever receives their file.
 */
export async function discordName(
  authorization: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  try {
    const response = await fetcher("https://discord.com/api/v10/users/@me", {
      headers: { Authorization: authorization },
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) {
      const user = await response.json();
      return shareDisplayName(user?.global_name || user?.username);
    }
    await response.body?.cancel();
  } catch { /* A name is a courtesy; the upload goes on without it. */ }
  return shareDisplayName("");
}
