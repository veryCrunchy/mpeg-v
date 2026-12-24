import type { H3Event } from "h3";
import {
  cleanReport,
  describeError,
  type ErrorReport,
} from "../../utils/core/errorReport";

/**
 * The report this server sends for a request it failed to answer, or
 * undefined for what is not its failure: a refusal (4xx) is the answer the
 * request deserved. The address is cut to its path with IDs taken out.
 */
export function serverReport(
  error: unknown,
  event?: Pick<H3Event, "method" | "path">,
): ErrorReport | undefined {
  const status = Number(
    (error as { statusCode?: unknown } | undefined)?.statusCode ?? 500,
  );
  if (status < 500) return undefined;
  const path = (event?.path ?? "").split("?")[0]!.split("/").map((part) =>
    /^\d{5,}$/.test(part) || part.length >= 16 ||
      (part.length >= 8 && /\d/.test(part) && /[a-z]/i.test(part))
      ? ":id"
      : part
  ).join("/");
  try {
    return cleanReport({
      app: "web",
      area: event ? `${event.method} ${path}` : "server",
      ...describeError(error),
      code: String(status),
    });
  } catch {
    return undefined;
  }
}

let sent: number[] = [];
/**
 * Hands a report to the worker, which keeps the error log. Never throws and
 * never waits. At most 30 a minute; the worker counts repeats itself.
 */
export function sendReport(
  service: { preferencesUrl: string; preferencesToken: string },
  report: ErrorReport | undefined,
  fetcher: typeof fetch = fetch,
): void {
  if (!report || !service.preferencesUrl || !service.preferencesToken) return;
  const now = Date.now();
  sent = sent.filter((at) => now - at < 60_000);
  if (sent.length >= 30) return;
  sent.push(now);
  void fetcher(`${service.preferencesUrl.replace(/\/+$/, "")}/errors`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${service.preferencesToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(5000),
  }).then((response) => response.body?.cancel(), () => {});
}
