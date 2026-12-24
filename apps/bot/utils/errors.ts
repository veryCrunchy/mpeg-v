import { Authorization } from "@mpeg-v/utils";
import {
  cleanReport,
  describeError,
  type ErrorReport,
} from "../../web/utils/core/errorReport.ts";

/** Where and for whom something went wrong, as far as it is known. */
export interface ErrorPlace {
  userId?: string;
  guildId?: string;
  channelId?: string;
  context?: ErrorReport["context"];
}

/** The report the bot sends for an error. Undefined for what is no report at all. */
export function botReport(
  area: string,
  error: unknown,
  place: ErrorPlace = {},
  host = Deno.env.get("HOSTNAME")?.trim(),
): ErrorReport | undefined {
  try {
    // Cleaned here too, so that nothing secret leaves the bot in the first place.
    return cleanReport({
      app: "bot",
      area,
      host,
      ...describeError(error),
      ...place,
    });
  } catch {
    return undefined;
  }
}

let sent: number[] = [];
/**
 * Hands an error to the worker, which keeps the error log. Never throws and
 * never waits: what the person asked for is not held up by its record. At
 * most 30 a minute leave one process; the worker counts repeats itself.
 */
export function reportError(
  area: string,
  error: unknown,
  place: ErrorPlace = {},
  fetcher: typeof fetch = fetch,
): void {
  const base = Deno.env.get("STREAM");
  const report = botReport(area, error, place);
  if (!base || !Authorization || !report) return;
  const now = Date.now();
  sent = sent.filter((at) => now - at < 60_000);
  if (sent.length >= 30) return;
  sent.push(now);
  void fetcher(`${base}/errors`, {
    method: "POST",
    headers: { Authorization, "Content-Type": "application/json" },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(5000),
  }).then((response) => response.body?.cancel(), () => {});
}

/** What an interaction was, in a few words: "/share", "Open in MPEG-V", "control room end". */
export function interactionArea(ctx: {
  fullCommandName?: string;
  customId?: string;
  isMenu?: () => boolean;
}): string {
  if (ctx.fullCommandName) {
    return ctx.isMenu?.() ? ctx.fullCommandName : `/${ctx.fullCommandName}`;
  }
  // The start of a custom ID names the control. What follows are IDs.
  const parts = (ctx.customId ?? "").split(":");
  if (parts[0] === "mv") parts.shift();
  const stop = parts.findIndex((part) => !/^[a-z-]+$/i.test(part));
  const control = (stop < 0 ? parts : parts.slice(0, stop)).join(" ");
  return control ? `control ${control}` : "interaction";
}

/** Keeps the failure of a command, button, menu or form. */
export function reportInteractionError(
  ctx: Parameters<typeof interactionArea>[0] & {
    author?: { id?: string };
    guildId?: string;
    channelId?: string;
  },
  error: unknown,
): void {
  try {
    reportError(interactionArea(ctx), error, {
      userId: ctx.author?.id,
      guildId: ctx.guildId,
      channelId: ctx.channelId,
    });
  } catch {
    // A context that cannot be read is no reason to fail twice.
  }
}
