import { AsyncLocalStorage } from "node:async_hooks";
import { CmsAuthorization, isAuthorized } from "@mpeg-v/utils";
import {
  cleanReport,
  describeError,
  errorMark,
  type ErrorReport,
} from "../web/utils/core/errorReport.ts";
import { errorLogCollection } from "./errorLogCollection.ts";
import { errorResponse, failures, HttpError, readJson } from "./http.ts";
import { recording } from "./metrics.ts";

export { errorLogCollection };

export type ErrorRow = Record<string, string | number | null>;
const rowOf = (report: ErrorReport, count: number, now: number): ErrorRow => ({
  id: crypto.randomUUID(),
  created_at: new Date(now).toISOString(),
  app: report.app,
  area: report.area,
  name: report.name,
  message: report.message,
  detail: report.detail ?? null,
  code: report.code ?? null,
  context: report.context ? JSON.stringify(report.context) : null,
  user_id: report.userId ?? null,
  guild_id: report.guildId ?? null,
  channel_id: report.channelId ?? null,
  host: report.host ?? null,
  mark: errorMark(report),
  count,
});

export class ErrorLog {
  private seen = new Map<
    string,
    { until: number; repeats: number; last: ErrorReport }
  >();
  private written: number[] = [];
  private dropped = 0;
  constructor(
    private write: (row: ErrorRow) => Promise<boolean> | boolean,
    /** How long one row stands for an error, and the most rows written in that time. */
    private limits = { window: 600_000, most: 60 },
  ) {}

  /**
   * Keeps a report. Resolves to whether a row was written now: a repeat
   * within ten minutes is counted and written later as one row.
   */
  async report(input: unknown, now = Date.now()): Promise<boolean> {
    const report = cleanReport(input), mark = errorMark(report);
    const known = this.seen.get(mark);
    if (known && now < known.until) {
      known.repeats++;
      known.last = report;
      return false;
    }
    if (known) await this.settle(mark, now);
    if (this.seen.size >= 500) {
      this.seen.delete(this.seen.keys().next().value!);
    }
    this.seen.set(mark, {
      until: now + this.limits.window,
      repeats: 0,
      last: report,
    });
    return await this.put(rowOf(report, 1, now), now);
  }

  /** Writes the repeats of every error whose ten minutes are over. */
  async flush(now = Date.now()): Promise<void> {
    for (const mark of [...this.seen.keys()]) {
      if (now >= this.seen.get(mark)!.until) await this.settle(mark, now);
    }
    if (this.dropped) {
      console.error(
        `${this.dropped} error reports were not kept: more than ${this.limits.most} in ten minutes.`,
      );
      this.dropped = 0;
    }
  }

  private async settle(mark: string, now: number) {
    const known = this.seen.get(mark)!;
    if (!known.repeats) return void this.seen.delete(mark);
    const { repeats, last } = known;
    // Still going on: the next ten minutes are counted the same way.
    this.seen.set(mark, {
      until: now + this.limits.window,
      repeats: 0,
      last,
    });
    await this.put(rowOf(last, repeats, now), now);
  }

  private async put(row: ErrorRow, now: number) {
    this.written = this.written.filter((at) => now - at < this.limits.window);
    if (this.written.length >= this.limits.most) {
      this.dropped++;
      return false;
    }
    this.written.push(now);
    try {
      return await this.write(row);
    } catch {
      return false;
    }
  }
}

let quietUntil = 0;
async function toCms(row: ErrorRow): Promise<boolean> {
  const base = Deno.env.get("API")?.trim();
  if (!base || !CmsAuthorization) return false;
  let problem: string;
  try {
    const response = await fetch(
      `${base.replace(/\/+$/, "")}/items/${errorLogCollection.name}`,
      {
        method: "POST",
        headers: {
          Authorization: CmsAuthorization,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify(row),
      },
    );
    await response.body?.cancel();
    if (response.ok) return true;
    problem = `the CMS answered ${response.status}`;
  } catch (error) {
    problem = error instanceof Error ? error.message : "unknown error";
  }
  // Said once a minute at most. Never reported: that would go round in circles.
  if (Date.now() >= quietUntil) {
    quietUntil = Date.now() + 60_000;
    console.error(`An error report was not kept: ${problem}.`);
  }
  return false;
}

/** The worker's log. Like usage, errors are kept only by a production worker. */
export const errorLog = new ErrorLog(toCms);
const host = () => Deno.env.get("HOSTNAME")?.trim() || undefined;

/** Keeps something that went wrong in this worker. Never throws. */
export function reportError(
  area: string,
  error: unknown,
  more: Partial<ErrorReport> = {},
): Promise<boolean> {
  if (!recording()) return Promise.resolve(false);
  return errorLog.report({
    app: "worker",
    area,
    host: host(),
    ...describeError(error),
    ...more,
  }).catch(() => false);
}

/** Which request is being answered, as "POST /shares/:id". No IDs, no tokens. */
export const requestArea = new AsyncLocalStorage<string>();
export function areaOf(req: Request): string {
  const path = new URL(req.url).pathname.split("/").map((part) =>
    /^\d{5,}$/.test(part) || part.length >= 16 ||
      (part.length >= 8 && /\d/.test(part) && /[a-z]/i.test(part))
      ? ":id"
      : part
  ).join("/");
  return `${req.method} ${path}`.slice(0, 64);
}
// Every failed request passes through errorResponse. Kept: what the worker
// could not do (5xx), files it could not process (422) and work it turned
// away because it was full (429). Other refusals are the caller's doing.
failures.seen = (error, status) => {
  if (status < 500 && status !== 422 && status !== 429) return;
  void reportError(requestArea.getStore() ?? "request", error, {
    code: String(status),
    ...(error instanceof HttpError ? { name: "HttpError" } : {}),
  });
};

/**
 * POST /errors: a report from the bot or the website's server. Answers
 * `{ kept }`, which is false wherever errors are not being kept at all.
 */
export async function handleErrors(
  req: Request,
  log: ErrorLog = errorLog,
  enabled: () => boolean = recording,
  authorized = isAuthorized,
): Promise<Response> {
  if (!authorized(req)) {
    return new Response(null, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
    const body = await readJson(req);
    let report: ErrorReport;
    try {
      report = cleanReport(body);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    // Not awaited: whoever reports an error has waited long enough already.
    if (enabled()) void log.report(report).catch(() => {});
    return Response.json({ kept: enabled() }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
