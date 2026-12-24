import type { TranslationSession } from "@mpeg-v/types";
import { isAuthorized } from "@mpeg-v/utils";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { type JobRecord, recording, recordJob } from "./metrics.ts";
import {
  sessionFile,
  TranslationSessionStore,
} from "./translationSessionStore.ts";

const over = (status: string | undefined) =>
  status === "stopped" || status === "failed";
/**
 * The usage record of a session that has just ended: who started it, where,
 * and how long it ran. Nothing that was said. Undefined when the starter is
 * not known, as for sessions from before that was kept.
 */
export function sessionRecord(
  session: TranslationSession,
  now = Date.now(),
): JobRecord | undefined {
  const began = new Date(session.date_created ?? NaN).getTime();
  if (!session.started_by || !Number.isFinite(began)) return undefined;
  return {
    tool: "translate",
    type: "slash",
    format: "none",
    userId: session.started_by,
    guildId: session.guild_id,
    channelId: session.voice_channel_id,
    milliseconds: Math.max(0, now - began),
    inputSize: 0,
    outputSize: 0,
  };
}

export function createTranslationSessionsHandler(
  store: TranslationSessionStore,
  record: (job: JobRecord) => unknown = (job) =>
    recording() && void recordJob(job),
) {
  return async (req: Request, url: URL): Promise<Response> => {
    // Metadata and live caption URLs are private service data, including reads.
    // Check before loading storage or parsing the body to avoid existence leaks.
    if (!isAuthorized(req)) return json({ error: "Unauthorized." }, 401);
    try {
      const collection = url.pathname === "/translation-sessions";
      const match = url.pathname.match(/^\/translation-sessions\/([^/]+)$/);
      if (!collection && !match) throw new HttpError(404, "Not found.");
      const id = match?.[1];

      if (collection && req.method === "POST") {
        return json(await store.create(await readJson(req)), 201);
      }
      if (id && req.method === "PATCH") {
        const before = await store.get(id);
        const session = await store.update(id, await readJson(req));
        // Counted once, when it ends, so that its length is known.
        if (before && !over(before.status) && over(session.status)) {
          const job = sessionRecord(session);
          if (job) record(job);
        }
        return json(session);
      }
      if (id && req.method === "GET") {
        const session = await store.get(id);
        if (!session) throw new HttpError(404, "Session not found.");
        return json(withComputedStatus(session));
      }
      if (collection && req.method === "GET") {
        return json({ data: (await store.list()).map(withComputedStatus) });
      }
      return new Response(null, {
        status: 405,
        headers: {
          "Cache-Control": "no-store",
          Allow: collection ? "GET, POST" : "GET, PATCH",
        },
      });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

const path = Deno.env.get("TRANSLATION_SESSIONS_FILE")?.trim();
/** The worker's one list of sessions. The admin overview reads it too. */
export const translationSessions = new TranslationSessionStore(
  path ? sessionFile(path) : undefined,
);
export const handleTranslationSessions = createTranslationSessionsHandler(
  translationSessions,
);

function withComputedStatus(session: TranslationSession): TranslationSession {
  const updatedAt = new Date(session.date_updated ?? session.date_created ?? 0)
    .getTime();
  if (
    Number.isFinite(updatedAt) && Date.now() - updatedAt > 45_000 &&
    !["stopped", "failed", "stale"].includes(session.status)
  ) {
    return {
      ...session,
      status: "stale",
      status_message: "No heartbeat from the bot recently.",
    };
  }
  return session;
}

function json(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
