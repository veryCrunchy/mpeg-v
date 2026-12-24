import { Authorization } from "@mpeg-v/utils";
import type { TranslationSession } from "@mpeg-v/types";
import { reportError } from "./errors.ts";

const INSTANCE_ID = crypto.randomUUID?.() ??
  Math.random().toString(36).slice(2);

export function botInstanceId() {
  return INSTANCE_ID;
}

export function createTranslationSessionId() {
  return crypto.randomUUID();
}

/**
 * What this bot last told the worker about each session it runs. The worker
 * keeps sessions only while it is up, so after it restarts it no longer knows
 * a session that is still going here, and is told about it again from this.
 */
const known = new Map<string, TranslationSession>();
const over = (status: string | undefined) =>
  status === "stopped" || status === "failed";

/** Keeps a session the worker listed, such as one picked up after a restart of the bot. */
export function rememberTranslationSession(session: TranslationSession) {
  known.set(session.id, { ...session, bot_instance_id: INSTANCE_ID });
}

export async function createTranslationSession(
  session: Omit<
    TranslationSession,
    "bot_instance_id" | "date_created" | "date_updated"
  >,
) {
  const now = new Date().toISOString();
  const body: TranslationSession = {
    ...session,
    bot_instance_id: INSTANCE_ID,
    date_created: now,
    date_updated: now,
  };
  const result = await sessionRequest("/translation-sessions", {
    method: "POST",
    body,
  });
  if (!result.response) {
    if (result.reason) complain(result);
    if (Deno.env.get("STREAM")) {
      throw new Error(
        "The translation session could not be saved. Try again later.",
      );
    }
    return;
  }
  known.set(body.id, body);
  await result.response.body?.cancel().catch(() => {});
}

export async function updateTranslationSession(
  id: string,
  fields: Partial<TranslationSession>,
) {
  const path = `/translation-sessions/${encodeURIComponent(id)}`;
  const body = { ...fields, date_updated: new Date().toISOString() };
  const send = () => sessionRequest(path, { method: "PATCH", body });
  let result = await send();
  const last = known.get(id);
  if (result.status === 404 && last) {
    // Told again as it last was, then changed, so that the worker sees the
    // session end and can count how long it ran.
    const again = await sessionRequest("/translation-sessions", {
      method: "POST",
      body: { ...last, date_updated: body.date_updated },
    });
    await again.response?.body?.cancel().catch(() => {});
    // 409: another update of the same session has just told it.
    if (again.response || again.status === 409) {
      console.log(
        `Translation session ${id} was no longer known to the worker and has been registered again.`,
      );
      result = await send();
    } else {
      result = again;
    }
  }
  if (!result.response) {
    if (result.reason) complain(result);
    return;
  }
  await result.response.body?.cancel().catch(() => {});
  if (over(body.status)) known.delete(id);
  else if (last) known.set(id, { ...last, ...body });
}

export async function listTranslationSessions(): Promise<TranslationSession[]> {
  const result = await sessionRequest("/translation-sessions", {
    method: "GET",
  });
  if (!result.response) {
    if (result.reason) complain(result);
    return [];
  }
  const payload = await result.response.json() as
    | { data?: TranslationSession[] }
    | TranslationSession[];
  if (Array.isArray(payload)) return payload;
  return Array.isArray(payload.data) ? payload.data : [];
}

interface Outcome {
  response?: Response;
  /** The worker's answer when it was not a success. */
  status?: number;
  /** Why there is no response. Empty when no worker is configured at all. */
  reason?: string;
}

async function sessionRequest(
  path: string,
  init: { method: "GET"; body?: never } | {
    method: "POST" | "PATCH";
    body: unknown;
  },
): Promise<Outcome> {
  const base = Deno.env.get("STREAM");
  if (!base) return {};
  // The session's ID is its caption link, so it stays out of logs and reports.
  const what = `${init.method} ${
    path === "/translation-sessions" ? path : "/translation-sessions/:id"
  }`;
  try {
    const response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: {
        Authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: init.method === "GET" ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { response };
    await response.body?.cancel();
    return {
      status: response.status,
      reason: `${what} was answered ${response.status} ${response.statusText}`
        .trim(),
    };
  } catch (error) {
    return {
      reason: `${what} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

const complained = new Map<string, number>();
/**
 * One line per failure, and the same line at most once a minute: a session
 * reports in every fifteen seconds, so a worker that is down would otherwise
 * fill the log. What the worker refused outright also goes to the error log.
 */
function complain(result: Outcome, now = Date.now()) {
  const line = result.reason!;
  if (now - (complained.get(line) ?? -Infinity) < 60_000) return;
  if (complained.size > 50) complained.clear();
  complained.set(line, now);
  console.error(`Translation session tracking error: ${line}`);
  if (result.status && result.status < 500) {
    reportError("voice translation", new Error(line), {
      context: { during: "session tracking" },
    });
  }
}
