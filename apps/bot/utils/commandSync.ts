/**
 * Puts the bot's commands on Discord.
 *
 * The whole list goes up in one request, and Discord answers that request
 * with all or nothing: one command it does not accept, and none of the others
 * are registered either. So when the list is refused, each command is sent on
 * its own, and only the one Discord objects to stays as it was.
 */
const ENTRY_POINT = 4;

export interface CommandBody {
  type?: number;
  name: string;
  id?: string;
  [key: string]: unknown;
}

export interface OnDiscord {
  id: string;
  type?: number;
  name: string;
}

/** The five requests this needs, so that it can be tried without Discord. */
export interface CommandApi {
  list(): Promise<unknown>;
  replace(commands: CommandBody[]): Promise<unknown>;
  create(command: CommandBody): Promise<unknown>;
  edit(id: string, command: CommandBody): Promise<unknown>;
  remove(id: string): Promise<unknown>;
}

export interface SyncReport {
  /** How the commands got there. "unchanged" means nothing had to be sent. */
  way: "unchanged" | "all at once" | "one at a time";
  total: number;
  /** How many of them Discord has taken. */
  accepted: number;
  added: string[];
  removed: string[];
  /** Commands Discord did not take, each with Discord's reason. */
  refused: { name: string; why: string }[];
  /** Why the list as a whole was refused, when it was. */
  why?: string;
}

const kind = (command: { type?: number }) => command.type ?? 1;
// An application has one Entry Point command at most, whatever it is called.
const key = (command: { type?: number; name: string }) =>
  kind(command) === ENTRY_POINT ? "entry" : `${kind(command)}:${command.name}`;

/** A command as people know it: slash commands with their slash. */
export function labelOf(command: { type?: number; name: string }) {
  if (kind(command) === 1) return `/${command.name}`;
  return kind(command) === ENTRY_POINT
    ? `${command.name} (Activity entry)`
    : command.name;
}

function onDiscord(value: unknown): OnDiscord[] {
  if (!Array.isArray(value)) return [];
  return value.filter((command): command is OnDiscord =>
    Boolean(command) && typeof command === "object" &&
    typeof (command as OnDiscord).id === "string" &&
    typeof (command as OnDiscord).name === "string"
  );
}

/** Discord's own words for a refusal, on one line. */
export function reasonOf(error: unknown): string {
  const detail = (error as { metadata?: { detail?: unknown } } | undefined)
    ?.metadata?.detail;
  const text = typeof detail === "string" && detail.trim()
    ? detail
    : error instanceof Error
    ? error.message
    : String(error);
  return text.split("\n").map((line) => line.trim()).filter(Boolean).join(
    " | ",
  );
}

/**
 * The client waits out a rate limit without a word, which looks like a
 * command update that never happens. This gives the wait a line in the log:
 * how long, and Discord's reason. Undefined for any request but a command one.
 */
export async function heldBack(
  response: Pick<Response, "url" | "headers" | "text">,
): Promise<string | undefined> {
  if (!/\/applications\/\d+\/commands(\/|\?|$)/.test(response.url)) {
    return undefined;
  }
  const body = await response.text().catch(() => "");
  let said = body.trim().slice(0, 300);
  let seconds = Number(response.headers.get("retry-after"));
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.message === "string") {
      said = `${parsed.message}${parsed.code ? ` ${parsed.code}` : ""}`;
    }
    if (typeof parsed?.retry_after === "number") seconds = parsed.retry_after;
  } catch {
    // Not JSON: the text itself is the reason.
  }
  const wait = !Number.isFinite(seconds) || seconds <= 0
    ? "a moment"
    : seconds < 90
    ? `${Math.ceil(seconds)} s`
    : seconds < 5400
    ? `${Math.round(seconds / 60)} min`
    : `${Math.round(seconds / 360) / 10} h`;
  return `Discord is holding back the command update for ${wait}. It is sent again by itself after that. Discord's reason: ${
    said || "none given"
  }`;
}

/** Tells one set of commands on one application from another. */
export async function fingerprint(
  applicationId: string,
  wanted: CommandBody[],
) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([applicationId, wanted]),
  );
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(
    new Uint8Array(digest),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * `sent` is the fingerprint of the last list Discord accepted, if one is
 * remembered. It only saves a request: the commands Discord really has are
 * read first, and a missing or leftover one is always put right.
 */
export async function syncCommands(
  api: CommandApi,
  wanted: CommandBody[],
  remembered?: { sent?: string; now: string },
  /** Told at once when the list is refused, as the slower way takes a while. */
  refused?: (line: string) => void,
): Promise<SyncReport> {
  let before: OnDiscord[] | undefined;
  try {
    before = onDiscord(await api.list());
  } catch {
    // The update below is still worth trying, and reports what is wrong.
  }
  const wantedKeys = new Set(wanted.map(key));
  const diff = (registered: OnDiscord[]) => {
    const had = new Set(registered.map(key));
    return {
      added: wanted.filter((command) => !had.has(key(command))).map(labelOf),
      removed: registered.filter((command) => !wantedKeys.has(key(command)))
        .map(labelOf),
    };
  };
  const report: SyncReport = {
    way: "all at once",
    total: wanted.length,
    accepted: wanted.length,
    added: [],
    removed: [],
    refused: [],
  };

  if (before && remembered?.sent && remembered.sent === remembered.now) {
    const { added, removed } = diff(before);
    if (!added.length && !removed.length) {
      return { ...report, way: "unchanged" };
    }
  }

  // Discord refuses a list that drops the Entry Point command it has. Sending
  // that command's ID says plainly that ours is the same one, whatever its name.
  const entry = before?.find((command) => kind(command) === ENTRY_POINT);
  const list = wanted.map((command) =>
    entry && kind(command) === ENTRY_POINT
      ? { ...command, id: entry.id }
      : command
  );

  try {
    await api.replace(list);
    return before ? { ...report, ...diff(before) } : report;
  } catch (error) {
    report.why = reasonOf(error);
  }
  // Discord takes a few command changes every 20 seconds.
  refused?.(
    `Discord refused the command list as a whole. Each command is now sent on its own, which takes a minute or two. Discord's reason: ${report.why}`,
  );

  report.way = "one at a time";
  report.accepted = 0;
  // Without the commands Discord has there is nothing to go by: its reason
  // for refusing the list is what the caller gets.
  const registered = before ?? onDiscord(
    await api.list().catch(() => {
      throw new Error(report.why);
    }),
  );
  const byKey = new Map(registered.map((command) => [key(command), command]));
  for (const command of wanted) {
    const existing = byKey.get(key(command));
    try {
      if (existing) await api.edit(existing.id, command);
      else {
        await api.create(command);
        report.added.push(labelOf(command));
      }
      report.accepted++;
    } catch (error) {
      report.refused.push({ name: labelOf(command), why: reasonOf(error) });
    }
  }
  for (const command of registered) {
    // An Entry Point command belongs to the Activity and is never taken away here.
    if (wantedKeys.has(key(command)) || kind(command) === ENTRY_POINT) {
      continue;
    }
    try {
      await api.remove(command.id);
      report.removed.push(labelOf(command));
    } catch (error) {
      report.refused.push({ name: labelOf(command), why: reasonOf(error) });
    }
  }
  return report;
}

/** What happened, as lines for the log. */
export function describe(report: SyncReport): string[] {
  if (report.way === "unchanged") {
    return [`Commands on Discord are up to date: ${report.total}.`];
  }
  const lines: string[] = [];
  const sent = report.way === "one at a time" ? ", sent one at a time" : "";
  lines.push(
    report.accepted < report.total
      ? `Commands on Discord: ${report.accepted} of ${report.total} accepted${sent}.`
      : `Commands on Discord: all ${report.total} accepted${sent}.`,
  );
  if (report.added.length) lines.push(`New: ${report.added.join(", ")}`);
  if (report.removed.length) {
    lines.push(`Removed: ${report.removed.join(", ")}`);
  }
  for (const { name, why } of report.refused) {
    lines.push(`Not accepted: ${name}. Discord's reason: ${why}`);
  }
  return lines;
}
