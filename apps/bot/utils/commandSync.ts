/**
 * Puts the bot's commands on Discord.
 *
 * Commands Discord does not have yet are sent first, each on its own. The
 * rest goes up as one list, which Discord answers with all or nothing: one
 * command it does not accept, and none of the changes are made. So when the
 * list is refused, each command is sent on its own, and only the one Discord
 * objects to stays as it was.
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
  /** New commands that Discord's daily limit keeps out for now. */
  waiting: string[];
  /** The wait Discord named with that limit, in seconds. */
  limitSeconds?: number;
}

/** Discord's allowance of new commands for the day is used up. */
export class DailyLimit extends Error {
  constructor(readonly seconds?: number) {
    super("Max number of daily application command creates has been reached");
    this.name = "DailyLimit";
  }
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

/** A wait in words: seconds, minutes or hours. */
export function howLong(seconds: number | undefined): string {
  return seconds === undefined || !Number.isFinite(seconds) || seconds <= 0
    ? "a moment"
    : seconds < 90
    ? `${Math.ceil(seconds)} s`
    : seconds < 5400
    ? `${Math.round(seconds / 60)} min`
    : `${Math.round(seconds / 360) / 10} h`;
}

/**
 * The client waits out a rate limit without a word, which looks like a
 * command update that never happens. This gives the wait a line for the log:
 * how long, and Discord's reason. `daily` marks the limit on new commands,
 * which waiting the named time and asking again does not get past.
 * Undefined for any request but a command one.
 */
export async function heldBack(
  response: Pick<Response, "url" | "headers" | "text">,
): Promise<{ line: string; daily: boolean; seconds?: number } | undefined> {
  if (!/\/applications\/\d+\/commands(\/|\?|$)/.test(response.url)) {
    return undefined;
  }
  const body = await response.text().catch(() => "");
  let said = body.trim().slice(0, 300);
  let seconds = Number(response.headers.get("retry-after"));
  let daily = false;
  try {
    const parsed = JSON.parse(body);
    daily = parsed?.code === 30034;
    if (typeof parsed?.message === "string") {
      said = `${parsed.message}${parsed.code ? ` ${parsed.code}` : ""}`;
    }
    if (typeof parsed?.retry_after === "number") seconds = parsed.retry_after;
  } catch {
    // Not JSON: the text itself is the reason.
  }
  return {
    line: `Discord is holding back the command update for ${
      howLong(seconds)
    }. It is sent again by itself after that. Discord's reason: ${
      said || "none given"
    }`,
    daily,
    seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined,
  };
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
 *
 * With `missingOnly`, commands Discord has are left as they are and only the
 * ones it lacks are sent: what a later try needs after the daily limit.
 */
export async function syncCommands(
  api: CommandApi,
  wanted: CommandBody[],
  remembered?: { sent?: string; now: string },
  /** Told at once when the list is refused, as the slower way takes a while. */
  refused?: (line: string) => void,
  missingOnly = false,
): Promise<SyncReport> {
  let before: OnDiscord[] | undefined;
  try {
    before = onDiscord(await api.list());
  } catch {
    // The update below is still worth trying, and reports what is wrong.
  }
  const wantedKeys = new Set(wanted.map(key));
  const report: SyncReport = {
    way: "all at once",
    total: wanted.length,
    accepted: wanted.length,
    added: [],
    removed: [],
    refused: [],
    waiting: [],
  };
  const had = new Set(before?.map(key));
  const missing = before
    ? wanted.filter((command) => !had.has(key(command)))
    : [];
  const leftover = (before ?? []).filter((command) =>
    !wantedKeys.has(key(command))
  );

  if (before && remembered?.sent && remembered.sent === remembered.now) {
    if (!missing.length && !leftover.length) {
      return { ...report, way: "unchanged" };
    }
  }

  // Discord allows 200 new commands a day. Once that is used up it refuses a
  // list with a new command in it as a whole, and asking again uses up what
  // has come back of the allowance. So new commands go up on their own, one
  // request each, and the list that follows holds only commands Discord has.
  const made = new Set<string>(), out = new Set<string>();
  const limited = (error: unknown, late: CommandBody[]) => {
    if (!(error instanceof DailyLimit)) return false;
    report.limitSeconds = error.seconds;
    for (const command of late) {
      report.waiting.push(labelOf(command));
      out.add(key(command));
    }
    return true;
  };
  for (const [index, command] of missing.entries()) {
    try {
      await api.create(command);
      made.add(key(command));
      report.added.push(labelOf(command));
    } catch (error) {
      if (limited(error, missing.slice(index))) break;
      report.refused.push({ name: labelOf(command), why: reasonOf(error) });
      out.add(key(command));
    }
  }
  report.accepted = wanted.length - out.size;
  if (before && missingOnly) return report;

  // Discord refuses a list that drops the Entry Point command it has. Sending
  // that command's ID says plainly that ours is the same one, whatever its name.
  const entry = before?.find((command) => kind(command) === ENTRY_POINT);
  const list = wanted.filter((command) => !out.has(key(command))).map(
    (command) =>
      entry && kind(command) === ENTRY_POINT
        ? { ...command, id: entry.id }
        : command,
  );

  try {
    await api.replace(list);
    report.removed = leftover.map(labelOf);
    return report;
  } catch (error) {
    report.why = reasonOf(error);
  }
  // Discord takes a few command changes every 20 seconds.
  refused?.(
    `Discord refused the command list as a whole. Each command is now sent on its own, which takes a minute or two. Discord's reason: ${report.why}`,
  );

  report.way = "one at a time";
  report.accepted = made.size;
  // Without the commands Discord has there is nothing to go by: its reason
  // for refusing the list is what the caller gets.
  const registered = before ?? onDiscord(
    await api.list().catch(() => {
      throw new Error(report.why);
    }),
  );
  const byKey = new Map(registered.map((command) => [key(command), command]));
  const rest = wanted.filter((command) =>
    !made.has(key(command)) && !out.has(key(command))
  );
  for (const [index, command] of rest.entries()) {
    const existing = byKey.get(key(command));
    try {
      if (existing) await api.edit(existing.id, command);
      else if (report.waiting.length) {
        // The limit is on new commands only: the ones Discord has go on.
        report.waiting.push(labelOf(command));
        continue;
      } else {
        await api.create(command);
        report.added.push(labelOf(command));
      }
      report.accepted++;
    } catch (error) {
      if (!existing && limited(error, [command])) continue;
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

/**
 * Seconds until the next try after the daily limit, where `stalled` is how
 * many tries in a row added nothing. Discord names a wait of a few minutes,
 * after which it takes one more command. Should that stop working, trying
 * less often is the only thing left that can help.
 */
export function nextTry(stalled: number, seconds?: number): number {
  if (stalled <= 1) {
    const named = Number.isFinite(seconds) && seconds! > 0 ? seconds! : 450;
    return Math.min(1800, Math.max(60, Math.ceil(named))) + 30;
  }
  return stalled === 2 ? 3600 : stalled === 3 ? 4 * 3600 : 25 * 3600;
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
  if (report.waiting.length) {
    lines.push(
      `Not on Discord yet: ${
        report.waiting.join(", ")
      }. Discord's limit of 200 new commands a day is used up.`,
    );
  }
  return lines;
}
