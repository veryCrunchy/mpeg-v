import { CmsAuthorization } from "@mpeg-v/utils";
import { ServeItem } from "@mpeg-v/types";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import type { MetricCount, MetricScope } from "../web/utils/core/metrics.ts";
import { HttpError } from "./http.ts";

const unavailable = () => new HttpError(503, "Usage statistics are unavailable.");

/**
 * Jobs per UTC month for one account or server, oldest first, with the empty
 * months in between filled in. Read-only: one grouped count from the CMS.
 */
export async function loadMonths(
  scope: MetricScope,
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<MetricCount[]> {
  if (!validDiscordId(id)) throw new HttpError(400, "Invalid stats owner.");
  const base = Deno.env.get("API");
  if (!base || !CmsAuthorization) throw unavailable();
  const params = new URLSearchParams({
    [`filter[${scope}_id][_eq]`]: id,
    "aggregate[count]": "id",
    limit: "-1",
  });
  params.append("groupBy[]", "year(date_created)");
  params.append("groupBy[]", "month(date_created)");
  let rows: Record<string, unknown>[];
  try {
    const response = await fetcher(
      `${base.replace(/\/+$/, "")}/items/${ServeItem.ConversionLogs}?${params}`,
      {
        headers: { Authorization: CmsAuthorization, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw unavailable();
    }
    rows = (await response.json())?.data;
  } catch {
    throw unavailable();
  }
  if (!Array.isArray(rows)) throw unavailable();
  const found = new Map<number, number>();
  for (const row of rows) {
    const year = Number(row.date_created_year);
    const month = Number(row.date_created_month);
    const count = Number((row.count as { id?: unknown } | undefined)?.id);
    if (
      Number.isInteger(year) && year >= 2000 && year < 2200 &&
      Number.isInteger(month) && month >= 1 && month <= 12 &&
      Number.isFinite(count) && count > 0
    ) found.set(year * 12 + month - 1, count);
  }
  if (!found.size) return [];
  const first = Math.min(...found.keys()), last = Math.max(...found.keys());
  const months: MetricCount[] = [];
  for (let index = first; index <= last; index++) {
    months.push({
      key: `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, "0")}`,
      count: found.get(index) ?? 0,
    });
  }
  return months;
}

// The grouped count scans every record of the owner, so repeat views share it briefly.
const cache = new Map<string, { at: number; value: Promise<MetricCount[]> }>();
export function cachedMonths(
  scope: MetricScope,
  id: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<MetricCount[]> {
  const key = `${scope}:${id}`, hit = cache.get(key);
  if (hit && now - hit.at < 60_000) return hit.value;
  for (const [name, entry] of cache) {
    if (now - entry.at >= 60_000 || cache.size >= 500) cache.delete(name);
  }
  const value = loadMonths(scope, id, fetcher);
  cache.set(key, { at: now, value });
  value.catch(() => cache.delete(key));
  return value;
}
