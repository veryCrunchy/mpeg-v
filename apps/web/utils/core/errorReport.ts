/**
 * What is kept about something that went wrong, so that it can be counted and
 * looked into later. The bot, the worker and the website's server all report
 * in this one shape, and the worker writes it to the CMS.
 *
 * Kept: where it happened, the error and its trace, and whose request it was.
 * Never kept: file names, message text, tokens or signed links. Whatever text
 * comes in goes through `scrub` first.
 */
export const errorApps = ["bot", "worker", "web"] as const;
export type ErrorApp = typeof errorApps[number];

export interface ErrorReport {
  app: ErrorApp;
  /** Where it happened, in a few words: "/share", "voice translation", "POST /generate". */
  area: string;
  /** The kind of error: its class name, or a short label. */
  name: string;
  message: string;
  /** The trace, where there is one. */
  detail?: string;
  /** A status or error code, where there is one. */
  code?: string;
  /** A few facts that help explain it. Words and numbers only. */
  context?: Record<string, string | number | boolean>;
  userId?: string;
  guildId?: string;
  channelId?: string;
  /** Which process: a host name or worker number. */
  host?: string;
}

const id = (value: unknown) =>
  typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) ? value : undefined;

/** Text with everything secret or personal in it taken out. */
export function scrub(text: string): string {
  return text
    // Tokens shown to Discord or to our own services.
    .replace(/\b(Bot|Bearer)\s+[\w.~+/=-]{8,}/g, "$1 [removed]")
    .replace(/\b[\w-]{20,}\.[\w-]{5,}\.[\w-]{20,}\b/g, "[removed]")
    // A webhook or interaction address ends in a token that works as a password.
    .replace(/(\/(?:webhooks|interactions)\/\d+\/)[\w-]{16,}/g, "$1[removed]")
    // An attachment's address holds its file name.
    .replace(/(\/(?:ephemeral-)?attachments\/\d+\/\d+\/)[^\s?"'<>)]+/g, "$1[file]")
    // What follows the question mark of a link is often a signature.
    .replace(/(https?:\/\/[^\s"'<>?#]+)\?[^\s"'<>)]*/g, "$1?[removed]")
    // deno-lint-ignore no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
}

const short = (value: unknown, limit: number) =>
  typeof value === "string" ? scrub(value).trim().slice(0, limit) : "";

/**
 * A report made safe to keep: checked, scrubbed and cut to size. Throws a
 * message for whoever sent it when it is not a report at all.
 */
export function cleanReport(input: unknown): ErrorReport {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("An error report is required.");
  }
  const value = input as Record<string, unknown>;
  if (!(errorApps as readonly unknown[]).includes(value.app)) {
    throw new Error("Unknown app.");
  }
  const area = short(value.area, 64), message = short(value.message, 1000);
  if (!area || !message) throw new Error("A report needs an area and a message.");
  const context: Record<string, string | number | boolean> = {};
  if (value.context && typeof value.context === "object") {
    for (const [key, item] of Object.entries(value.context).slice(0, 20)) {
      const name = key.slice(0, 40);
      if (typeof item === "string") context[name] = short(item, 200);
      else if (typeof item === "boolean") context[name] = item;
      else if (typeof item === "number" && Number.isFinite(item)) {
        context[name] = item;
      }
    }
  }
  const detail = short(value.detail, 6000), code = short(value.code, 32);
  const host = short(value.host, 64);
  return {
    app: value.app as ErrorApp,
    area,
    name: short(value.name, 64) || "Error",
    message,
    ...(detail ? { detail } : {}),
    ...(code ? { code } : {}),
    ...(Object.keys(context).length ? { context } : {}),
    ...(id(value.userId) ? { userId: id(value.userId) } : {}),
    ...(id(value.guildId) ? { guildId: id(value.guildId) } : {}),
    ...(id(value.channelId) ? { channelId: id(value.channelId) } : {}),
    ...(host ? { host } : {}),
  };
}

/** What an error says about itself, whatever was thrown. */
export function describeError(
  error: unknown,
): Pick<ErrorReport, "name" | "message" | "detail" | "code"> {
  if (error instanceof Error) {
    const extra = error as Error & {
      status?: unknown;
      code?: unknown;
      metadata?: { detail?: unknown; status?: unknown };
    };
    const code = [extra.code, extra.status, extra.metadata?.status].find((
      item,
    ) => typeof item === "string" || typeof item === "number");
    // Discord's own explanation rides along on the client library's errors.
    const said = typeof extra.metadata?.detail === "string"
      ? `${error.message}: ${extra.metadata.detail}`
      : error.message;
    return {
      name: error.name || error.constructor?.name || "Error",
      message: said || error.name || "Error",
      ...(error.stack ? { detail: error.stack } : {}),
      ...(code === undefined ? {} : { code: String(code) }),
    };
  }
  let text: string;
  try {
    text = typeof error === "string" ? error : JSON.stringify(error);
  } catch {
    text = String(error);
  }
  return { name: "Thrown", message: text || "unknown" };
}

/**
 * The same error gets the same mark however often it happens: numbers and
 * IDs in the message are left out of it, so that the CMS can group by it.
 */
export function errorMark(
  report: Pick<ErrorReport, "app" | "area" | "name" | "message">,
): string {
  const text = [
    report.app,
    report.area,
    report.name,
    report.message.replace(/\d+/g, "#").slice(0, 200),
  ].join("|");
  // FNV-1a, 64 bits: small, and the same in every runtime.
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}
