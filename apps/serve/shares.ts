import { isAuthorized } from "@mpeg-v/utils";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { inputFormat, type JobRecord, recordJob, recording } from "./metrics.ts";
import { settingsStore } from "./settings.ts";
import { assertAllowed, type SettingsStore } from "./settingsStore.ts";
import {
  type FollowUp,
  type Person,
  ShareError,
  type ShareStore,
  shareStore,
  type StoredRequest,
  type StoredShare,
  validTicket,
} from "./shareStore.ts";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  type AnnouncedFile,
  arrivalGroupNotice,
  arrivalNotice,
  chunkCount,
  isLifetime,
  requestCardBody,
  SHARE_CHUNK_BYTES,
  shareAnnouncement,
  shareDisplayName,
  shareText,
  type UploadResult,
  validShareId,
} from "../web/utils/core/share.ts";

export interface ShareDeps {
  store: () => ShareStore;
  authorized: (req: Request) => boolean;
  getBlocks: () => SettingsStore;
  /** Keeps one usage record. Never the file's name or content. */
  record: (job: JobRecord) => unknown;
  /** Reaches Discord, to post the card where the command was run. */
  fetcher: typeof fetch;
  /**
   * The bot's own token, from DISCORD_BOT_TOKEN. With it the person who asked
   * for a file is written to directly when it arrives. Without, they are not.
   */
  botToken: () => string | undefined;
  log: (message: string) => void;
}
const defaults: ShareDeps = {
  store: shareStore,
  authorized: isAuthorized,
  getBlocks: settingsStore,
  record: (job) => recording() && void recordJob(job),
  fetcher: fetch,
  botToken: () => Deno.env.get("DISCORD_BOT_TOKEN")?.trim() || undefined,
  log: (message) => console.log(message),
};
const headers = { "Cache-Control": "no-store" };
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers });
const bad = (message = "Invalid request.") =>
  new ShareError(400, message, "invalid");

function person(value: unknown): Person {
  const item = value as { id?: unknown; name?: unknown } | null;
  if (!item || !validDiscordId(item.id)) throw bad("Invalid account.");
  return { id: item.id, name: shareDisplayName(item.name) };
}
/** The website's own address: https, or plain http on this machine for local runs. */
function siteOrigin(value: unknown): string {
  try {
    const url = new URL(String(value));
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      (url.protocol === "https:" || url.protocol === "http:" && local) &&
      !url.username && !url.password
    ) return url.origin;
  } catch { /* Refused below. */ }
  throw bad("Invalid site address.");
}
const optionalId = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  if (!validDiscordId(value)) throw bad();
  return value;
};
const flag = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw bad();
  return value;
};
const lifetime = (value: unknown) => {
  if (value === undefined || value === null) return undefined;
  if (!isLifetime(value)) throw bad("Choose 1h, 24h or 7d.");
  return value;
};
/** Blocked accounts and servers get the same words here as everywhere else. */
async function allowed(
  deps: ShareDeps,
  ...actors: { userId?: string; guildId?: string }[]
) {
  try {
    for (const actor of actors) await assertAllowed(actor, deps.getBlocks);
  } catch (error) {
    if (error instanceof HttpError && error.status === 403) {
      throw new ShareError(403, error.message, "blocked");
    }
    throw error;
  }
}

/** One satisfiable byte range, "full" for the whole file, or undefined when it cannot be met. */
export function byteRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "full" | undefined {
  if (!header) return "full";
  const match = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  // Several ranges at once are answered with the whole file, as the standard allows.
  if (!match || (!match[1] && !match[2])) return "full";
  if (!match[1]) {
    const last = Number(match[2]);
    return last > 0
      ? { start: Math.max(0, size - last), end: size - 1 }
      : undefined;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && start < size && end >= start
    ? { start, end }
    : undefined;
}
/** A download name browsers accept, with the real name beside it for those that read it. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${
    encodeURIComponent(name).replace(/['()*]/g, (character) =>
      `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
  }`;
}

interface Answered {
  ok: boolean;
  /** 0 when Discord could not be reached at all. */
  status: number;
  /** Discord's own number for why it refused. */
  code?: number;
  data?: Record<string, unknown>;
}
/**
 * One call to Discord, with the bot's token when one is given. Never throws:
 * a refusal comes back as its status.
 */
async function discord(
  deps: ShareDeps,
  method: string,
  path: string,
  body: unknown,
  token?: string,
): Promise<Answered> {
  for (let attempt = 0;; attempt++) {
    try {
      const response = await deps.fetcher(
        `https://discord.com/api/v10${path}`,
        {
          method,
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bot ${token}` } : {}),
          },
          signal: AbortSignal.timeout(10_000),
          body: JSON.stringify(body),
        },
      );
      const data = await response.json().catch(() => undefined) as
        | Record<string, unknown>
        | undefined;
      // Asked to wait a moment: once more, then it counts as refused.
      const wait = Number(data?.retry_after);
      if (response.status === 429 && attempt === 0 && wait >= 0 && wait <= 3) {
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        continue;
      }
      return {
        ok: response.ok,
        status: response.status,
        code: Number(data?.code) || undefined,
        data,
      };
    } catch {
      return { ok: false, status: 0 };
    }
  }
}
/** One line for the log. It names the request, never the file. */
const refusal = (request: StoredRequest, what: string, answer: Answered) =>
  `Share notice: ${what} for request ${request.id} was refused (${
    answer.status || "no answer"
  }${answer.code ? `, code ${answer.code}` : ""}).`;

/**
 * Posts a card with the reply token of the command that started it. False
 * when the token has run out, Discord refuses, or Discord kept the card
 * private.
 */
async function followUp(
  target: FollowUp | undefined,
  body: unknown,
  deps: ShareDeps,
  now: number,
): Promise<boolean> {
  if (!target || target.until <= now) return false;
  const sent = await discord(
    deps,
    "POST",
    `/webhooks/${target.applicationId}/${
      encodeURIComponent(target.token)
    }?wait=true`,
    body,
  );
  // Where a person may not post through apps, Discord shows the card to them alone.
  return sent.ok && !(Number(sent.data?.flags) & 64);
}
const announcedFile = (share: StoredShare): AnnouncedFile => ({
  id: share.id,
  name: share.name,
  size: share.size,
  uploaderId: share.uploader!.id,
  requesterId: share.requestId ? share.owner.id : undefined,
  expiresAt: share.expiresAt!,
  once: share.once,
  restricted: share.restricted,
});
/**
 * Posts the card for a file that has arrived where the command was run.
 * False when that could not be done: the link then has to be passed on by
 * hand. With `ping` the person who asked for the file is called, and only they.
 */
function announce(
  share: StoredShare,
  deps: ShareDeps,
  now: number,
  ping = false,
): Promise<boolean> {
  if (!share.uploader) return Promise.resolve(false);
  return followUp(
    share.followUp,
    shareAnnouncement(announcedFile(share), share.site, ping),
    deps,
    now,
  );
}
/**
 * Writes to the person who asked, in their direct messages with the bot. This
 * works long after the command's reply token has run out. False when there is
 * no bot token or Discord will not deliver it: direct messages closed, or no
 * server shared with the bot.
 */
async function direct(
  request: StoredRequest,
  body: unknown,
  deps: ShareDeps,
): Promise<boolean> {
  const token = deps.botToken();
  if (!token) return false;
  const opened = await discord(deps, "POST", "/users/@me/channels", {
    recipient_id: request.owner.id,
  }, token);
  const channel = opened.ok && validDiscordId(opened.data?.id)
    ? opened.data.id
    : undefined;
  const sent = channel
    ? await discord(deps, "POST", `/channels/${channel}/messages`, body, token)
    : opened;
  if (sent.ok) return true;
  deps.log(refusal(request, "the direct message", sent));
  return false;
}
/** Replies under the request's card in the chat, where the bot may post there. */
async function under(
  request: StoredRequest,
  body: { allowed_mentions: object },
  deps: ShareDeps,
): Promise<boolean> {
  const token = deps.botToken();
  if (!token || !request.channelId || !request.messageId) return false;
  const sent = await discord(
    deps,
    "POST",
    `/channels/${request.channelId}/messages`,
    {
      ...body,
      allowed_mentions: { ...body.allowed_mentions, replied_user: false },
      // A card that was deleted since does not stop the notice.
      message_reference: {
        message_id: request.messageId,
        fail_if_not_exists: false,
      },
    },
    token,
  );
  if (sent.ok) return true;
  deps.log(refusal(request, "the reply in the channel", sent));
  return false;
}
/** Redraws the request's card in the chat with the files it has by now. */
async function redraw(
  request: StoredRequest,
  store: ShareStore,
  deps: ShareDeps,
  now: number,
) {
  if (!request.channelId || !request.messageId) return;
  const body = requestCardBody(store.cardState(request, now), request.site);
  const reply = request.followUp;
  if (reply && reply.until > now) {
    const edited = await discord(
      deps,
      "PATCH",
      `/webhooks/${reply.applicationId}/${
        encodeURIComponent(reply.token)
      }/messages/${request.messageId}`,
      body,
    );
    if (edited.ok) return;
  }
  const token = deps.botToken();
  if (!token) return;
  const edited = await discord(
    deps,
    "PATCH",
    `/channels/${request.channelId}/messages/${request.messageId}`,
    body,
    token,
  );
  if (!edited.ok) deps.log(refusal(request, "the update of its card", edited));
}
/**
 * Tells about files that arrived after a request's first few, several in one
 * message. Run after every upload and on a timer, so a group goes out once
 * nothing more has come for a while.
 */
export async function shareNotices(given: Partial<ShareDeps> = {}) {
  const deps = { ...defaults, ...given };
  const store = deps.store(), now = store.time();
  for (const { request, count } of await store.dueGroups(now)) {
    const about = store.noticeRequest(request);
    const inChat = arrivalGroupNotice(count, about, request.site, true);
    const reached = await direct(
      request,
      arrivalGroupNotice(count, about, request.site),
      deps,
    ) || await followUp(request.followUp, inChat, deps, now) ||
      await under(request, inChat, deps);
    await store.told(request, reached);
  }
}
/**
 * Lets people know that a file has arrived. True when its card was posted or
 * the person who asked was told, so the uploader need not pass the link on.
 *
 * A shared file gets its card where /share was run. A requested file also
 * brings the person who asked a direct message. When that cannot be
 * delivered, the card in the chat calls them instead, and when nothing can be
 * posted there either the file still shows on the request page.
 */
async function tell(
  share: StoredShare,
  store: ShareStore,
  deps: ShareDeps,
): Promise<boolean> {
  const now = store.time();
  const arrival = await store.arrival(share);
  if (!arrival) return announce(share, deps, now);
  const { request, how } = arrival;
  let reached: boolean;
  if (how === "grouped") {
    // Told together with the others. Their earlier notices show whether that works.
    reached = request.reached === true;
  } else {
    // Nobody is written to about their own upload.
    const written = how === "single" && await direct(
      request,
      arrivalNotice(
        announcedFile(share),
        store.noticeRequest(request),
        share.site,
      ),
      deps,
    );
    const ping = how === "single" && !written;
    const posted = await announce(share, deps, now, ping) ||
      (ping && await under(
        request,
        shareAnnouncement(announcedFile(share), share.site, true),
        deps,
      ));
    reached = written || posted;
    if (how === "single") await store.told(request, reached);
  }
  await redraw(request, store, deps, now);
  // A request that just took its last file has no reason to wait.
  await shareNotices(deps);
  return reached;
}

/** Stops reading a piece that takes too long, so a stuck connection frees the upload. */
function timed(body: ReadableStream<Uint8Array> | null, milliseconds: number) {
  if (!body) return null;
  const stop = AbortSignal.timeout(milliseconds);
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>(), {
    signal: stop,
  });
}

/**
 * Internal routes for shared and requested files. The bot creates shares and
 * requests after checking who ran the command; the website's server sends and
 * fetches bytes for accounts it has verified. Nothing here is public.
 *
 *   POST   /shares                         a place for one file, and its ticket
 *   POST   /shares/requests                a request for a file
 *   GET    /shares/requests/{id}?userId    a request, as its owner sees it
 *   POST   /shares/requests/{id}/close
 *   POST   /shares/requests/{id}/posted    which message is the request's card
 *   GET    /shares/offer?ticket|request    what an upload page may show
 *   POST   /shares/uploads                 start an upload
 *   PUT    /shares/uploads/{ticket}/{n}    one piece, in order
 *   POST   /shares/uploads/{ticket}/finish
 *   DELETE /shares/uploads/{ticket}
 *   GET    /shares/files/{id}              the facts shown on a download page
 *   DELETE /shares/files/{id}?userId
 *   POST   /shares/files/{id}/grant        a pass for a restricted file
 *   GET    /shares/files/{id}/content      the bytes, with Range
 *   POST   /shares/files/{id}/report
 *   GET    /shares/admin                   everything stored, and the reports
 *   DELETE /shares/admin/{id}              take a file or a request down
 */
export async function handleShares(
  req: Request,
  given: Partial<ShareDeps> = {},
): Promise<Response> {
  const deps = { ...defaults, ...given };
  if (!deps.authorized(req)) return new Response(null, { status: 401, headers });
  try {
    const url = new URL(req.url), method = req.method;
    const parts = url.pathname.split("/").slice(2);
    const userId = url.searchParams.get("userId") ?? undefined;
    if (userId !== undefined && !validDiscordId(userId)) throw bad();
    const store = deps.store();

    if (!parts.length && method === "POST") {
      const body = await readJson(req);
      const owner = person(body?.owner), guildId = optionalId(body?.guildId);
      await allowed(deps, { userId: owner.id, guildId });
      const { share, ticket } = await store.createShare({
        owner,
        guildId,
        channelId: optionalId(body?.channelId),
        site: siteOrigin(body?.site),
        lifetime: lifetime(body?.lifetime),
        once: flag(body?.once),
        followUp: body?.followUp,
      });
      return json({
        id: share.id,
        ticket,
        startBy: share.startBy,
        keepSeconds: share.lifetime,
        once: share.once,
        maxFileBytes: store.limits.maxFileBytes,
        announceUntil: share.followUp?.until ?? null,
      });
    }

    if (parts[0] === "requests") {
      if (parts.length === 1 && method === "POST") {
        const body = await readJson(req);
        const owner = person(body?.owner), guildId = optionalId(body?.guildId);
        await allowed(deps, { userId: owner.id, guildId });
        const started = performance.now();
        const request = await store.createRequest({
          owner,
          askedOf: body?.askedOf ? person(body.askedOf) : undefined,
          note: body?.note,
          guildId,
          channelId: optionalId(body?.channelId),
          site: siteOrigin(body?.site),
          lifetime: lifetime(body?.lifetime),
          once: flag(body?.once),
          restricted: flag(body?.restricted),
          followUp: body?.followUp,
        });
        // Who asked, where and when. What for is not part of the record.
        deps.record({
          tool: "request",
          type: "slash",
          format: "none",
          userId: owner.id,
          guildId,
          channelId: request.channelId,
          milliseconds: performance.now() - started,
          inputSize: 0,
          outputSize: 0,
        });
        return json({
          id: request.id,
          closesAt: request.closesAt,
          keepSeconds: request.lifetime,
          once: request.once,
          restricted: request.restricted,
          maxFileBytes: store.limits.maxFileBytes,
        });
      }
      const id = parts[1] ?? "";
      if (parts.length === 2 && method === "GET") {
        if (!userId) throw bad();
        return json(await store.request(id, userId));
      }
      if (parts.length === 3 && parts[2] === "close" && method === "POST") {
        const body = await readJson(req);
        if (!validDiscordId(body?.userId)) throw bad();
        return json({ closed: await store.closeRequest(id, body.userId) });
      }
      if (parts.length === 3 && parts[2] === "posted" && method === "POST") {
        const body = await readJson(req);
        if (!validDiscordId(body?.userId) || !validDiscordId(body?.messageId)) {
          throw bad();
        }
        return json({
          noted: await store.requestPosted(id, body.userId, body.messageId),
        });
      }
    }

    if (parts[0] === "offer" && parts.length === 1 && method === "GET") {
      const request = url.searchParams.get("request");
      return json(
        await store.offer(
          request !== null
            ? { request }
            : { ticket: url.searchParams.get("ticket") ?? "" },
          userId,
        ),
      );
    }

    if (parts[0] === "uploads") {
      if (parts.length === 1 && method === "POST") {
        const body = await readJson(req);
        const user = person(body?.user);
        const target = typeof body?.request === "string"
          ? { request: body.request as string }
          : { ticket: String(body?.ticket ?? "") };
        // Both sides are checked before a byte is taken: whoever uploads
        // here, then whoever the file is for and the server it was asked in.
        await allowed(deps, { userId: user.id });
        const { share, ticket } = await store.startUpload(target, user, {
          name: body?.name,
          size: body?.size,
        });
        try {
          await allowed(deps, {
            userId: share.owner.id,
            guildId: share.guildId,
          });
        } catch (error) {
          await store.cancelUpload(ticket, user.id).catch(() => {});
          throw error;
        }
        return json({
          upload: ticket,
          chunkBytes: SHARE_CHUNK_BYTES,
          chunks: chunkCount(share.size),
          size: share.size,
          name: share.name,
        });
      }
      const ticket = parts[1] ?? "";
      if (!validTicket(ticket)) {
        throw new ShareError(410, shareText.linkGone, "link_gone");
      }
      if (parts.length === 3 && parts[2] === "finish" && method === "POST") {
        const body = await readJson(req);
        if (!validDiscordId(body?.userId)) throw bad();
        const { share, first } = await store.finishUpload(ticket, body.userId);
        if (first) {
          deps.record({
            tool: "share",
            // A shared file starts from the command; a requested one from the link.
            type: share.requestId ? "web" : "slash",
            format: inputFormat(share.name),
            userId: share.uploader!.id,
            guildId: share.guildId,
            channelId: share.channelId,
            milliseconds: share.finishedAt! - share.startedAt!,
            inputSize: share.size,
            outputSize: 0,
          });
          // The file is there whatever comes of telling people about it.
          let reached = false;
          try {
            reached = await tell(share, store, deps);
          } catch (error) {
            deps.log(
              `Share notice failed: ${
                error instanceof Error ? error.message : "unknown error"
              }`,
            );
          }
          await store.announced(share, reached);
        }
        return json({
          id: share.id,
          expiresAt: share.expiresAt!,
          once: share.once,
          announced: share.announced === true,
        } satisfies UploadResult);
      }
      if (parts.length === 3 && method === "PUT") {
        if (!userId || !/^\d{1,6}$/.test(parts[2]!)) throw bad();
        return json(
          await store.writeChunk(
            ticket,
            userId,
            Number(parts[2]),
            timed(req.body, 15 * 60_000),
          ),
        );
      }
      if (parts.length === 2 && method === "DELETE") {
        if (!userId) throw bad();
        return json({ cancelled: await store.cancelUpload(ticket, userId) });
      }
    }

    if (parts[0] === "files" && validShareId(parts[1])) {
      const id = parts[1];
      if (parts.length === 2 && method === "GET") {
        return json(await store.file(id, userId));
      }
      if (parts.length === 2 && method === "DELETE") {
        if (!userId) throw bad();
        return json({ removed: await store.remove(id, userId) });
      }
      if (parts.length === 3 && parts[2] === "grant" && method === "POST") {
        const body = await readJson(req);
        if (!validDiscordId(body?.userId)) throw bad();
        return json({ grant: await store.grant(id, body.userId) });
      }
      if (parts.length === 3 && parts[2] === "report" && method === "POST") {
        const body = await readJson(req);
        const reporterId = optionalId(body?.userId);
        const report = await store.report(id, {
          reason: body?.reason,
          detail: body?.detail,
          reporterId,
          from: typeof body?.from === "string" ? body.from.slice(0, 80) : "",
        });
        // One line the operator can search the log for.
        deps.log(
          `Share report: file ${id} reason=${report.reason} by ${
            reporterId ?? "someone not signed in"
          }; uploaded by ${report.uploaderId ?? "unknown"}. Take it down with: deno task admin share remove ${id}`,
        );
        return json({ reported: true });
      }
      if (parts.length === 3 && parts[2] === "content" && method === "GET") {
        const share = await store.stored(id);
        const etag = `"${share.size.toString(36)}-${
          share.finishedAt!.toString(36)
        }"`;
        const modified = new Date(share.finishedAt!).toUTCString();
        const condition = req.headers.get("If-Range");
        // A range is only good against the same file it was started on.
        const wanted = condition && condition !== etag && condition !== modified
          ? "full"
          : byteRange(req.headers.get("Range"), share.size);
        const common = {
          "Accept-Ranges": "bytes",
          "Cache-Control": "private, no-store",
          "ETag": etag,
          "Last-Modified": modified,
          "X-Content-Type-Options": "nosniff",
        };
        if (!wanted) {
          return new Response(null, {
            status: 416,
            headers: { ...common, "Content-Range": `bytes */${share.size}` },
          });
        }
        const range = wanted === "full" ? undefined : wanted;
        const opened = await store.read(
          id,
          range,
          url.searchParams.get("grant") ?? undefined,
        );
        return new Response(opened.body, {
          status: range ? 206 : 200,
          headers: {
            ...common,
            // Never a type a browser would show or run from this site.
            "Content-Type": "application/octet-stream",
            "Content-Disposition": contentDisposition(share.name),
            "Content-Length": String(opened.end - opened.start + 1),
            ...(range
              ? {
                "Content-Range":
                  `bytes ${opened.start}-${opened.end}/${share.size}`,
              }
              : {}),
          },
        });
      }
    }

    if (parts[0] === "admin") {
      if (parts.length === 1 && method === "GET") {
        return json(await store.overview());
      }
      if (parts.length === 2 && method === "DELETE") {
        const removed = await store.takeDown(parts[1]!);
        if (removed) deps.log(`Share take-down: ${removed} ${parts[1]} removed.`);
        return json({ removed: removed ?? null });
      }
    }
    throw new ShareError(404, "Not found.", "not_found");
  } catch (error) {
    if (error instanceof ShareError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof HttpError) return errorResponse(error);
    console.error(
      "Share route failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return errorResponse(new HttpError(503, shareText.unavailable));
  }
}

/**
 * Run once when the worker starts: removes every stored file that expired or
 * was left unfinished while it was down, then keeps sweeping. A SHARE_ limit
 * or storage setting that cannot be used stops the worker; storage that
 * cannot be reached only leaves file sharing unavailable.
 */
export async function startShares(exit: (code: number) => void = Deno.exit) {
  let store: ShareStore;
  try {
    store = shareStore();
  } catch (error) {
    console.error((error as Error).message);
    return exit(1);
  }
  try {
    const swept = await store.open();
    store.watch();
    const notices = setInterval(() => {
      void shareNotices().catch((error) =>
        console.error(`Share notices failed: ${(error as Error).message}`)
      );
    }, 30_000);
    Deno.unrefTimer(notices);
    console.log(
      `Shared files are kept in ${store.keep.place}. Removed at start: ${swept.expired} expired, ${swept.unfinished} unfinished, ${swept.orphans} stray.`,
    );
  } catch (error) {
    console.error(
      `Shared files cannot be kept in ${store.keep.place}: ${
        (error as Error).message
      }`,
    );
  }
}
