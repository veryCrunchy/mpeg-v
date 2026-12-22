import { CmsAuthorization } from "@mpeg-v/utils";
import type {
  MetricCount,
  MetricSummary,
} from "../web/utils/core/metrics.ts";

/**
 * Jobs that were never recorded one by one live in the CMS collection
 * usage_estimates: the lifetime counter carried over from before per-job
 * records began, and modelled days for periods when recording was off. They
 * are added to the public totals only. The split stays in the CMS, so the
 * modelled days can be refitted once recording has run for a while.
 */
export interface EstimateRow {
  /** UTC day, such as 2026-03-14. */
  day: string;
  kind: "estimate" | "counter";
  jobs: number;
  auto_jobs?: number | null;
  menu_jobs?: number | null;
  input_size?: number | string | null;
  output_size?: number | string | null;
  file_duration?: number | null;
  conversion_time?: number | string | null;
  new_users?: number | null;
}
export interface InstallCounts {
  guild_count?: number | null;
  user_install_count?: number | null;
  counted_on?: string | null;
}
const number = (value: unknown) => {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
};
const DAY = 86_400_000;

/** First day of the newest unbroken run of modelled days. */
export function openRunStart(rows: EstimateRow[]): string | null {
  const days = rows.filter((row) => row.kind === "estimate").map((row) =>
    row.day
  ).sort();
  let start = days.at(-1) ?? null;
  for (let index = days.length - 2; index >= 0; index--) {
    if (Date.parse(start!) - Date.parse(days[index]!) > DAY) break;
    start = days[index]!;
  }
  return start;
}

/**
 * Adds carried and modelled jobs to a recorded summary.
 * `resumed` is the first UTC day with records after the newest modelled run
 * began; modelled days from then on are ignored, as are days after `today`.
 */
export function mergeEstimates(
  summary: MetricSummary,
  rows: EstimateRow[],
  months: MetricCount[],
  installs: InstallCounts | null,
  today: string,
  resumed: string | null,
): MetricSummary {
  const run = openRunStart(rows);
  const used = rows.filter((row) =>
    /^\d{4}-\d\d-\d\d$/.test(row.day) && number(row.jobs) > 0 &&
    (row.kind === "counter" ||
      (row.kind === "estimate" && row.day <= today &&
        !(resumed && run && row.day >= run && row.day >= resumed)))
  );
  const modelled = used.filter((row) => row.kind === "estimate");
  const sum = (list: EstimateRow[], key: keyof EstimateRow) =>
    list.reduce((total, row) => total + number(row[key]), 0);
  const add = (list: MetricCount[], key: string, count: number) => {
    if (count <= 0) return list;
    const next = list.map((item) => ({ ...item }));
    const found = next.find((item) => item.key === key);
    if (found) found.count += count;
    else next.push({ key, count });
    return next.sort((a, b) => b.count - a.count);
  };

  const byDay = new Map(modelled.map((row) => [row.day, number(row.jobs)]));
  const lastModelled = modelled.map((row) => row.day).sort().at(-1) ?? null;
  const lastRecorded = summary.last?.slice(0, 10) ?? null;
  const end = [lastModelled, lastRecorded].filter(Boolean).sort().at(-1);
  const recorded = new Map(summary.days.map((day) => [day.key, day.count]));
  const days: MetricCount[] = [];
  if (end) {
    const stop = Date.parse(end);
    for (let time = stop - 29 * DAY; time <= stop; time += DAY) {
      const key = new Date(time).toISOString().slice(0, 10);
      days.push({
        key,
        count: (recorded.get(key) ?? 0) + (byDay.get(key) ?? 0),
      });
    }
  }
  const monthly = new Map(months.map((item) => [item.key, item.count]));
  for (const row of modelled) {
    const key = row.day.slice(0, 7);
    monthly.set(key, (monthly.get(key) ?? 0) + number(row.jobs));
  }
  // Every month from the first to the last appears, so quiet months show as gaps.
  const keys = [...monthly.keys()].sort(), filled: MetricCount[] = [];
  if (keys.length) {
    let [year, month] = keys[0]!.split("-").map(Number) as [number, number];
    for (;;) {
      const key = `${year}-${String(month).padStart(2, "0")}`;
      filled.push({ key, count: monthly.get(key) ?? 0 });
      if (key >= keys.at(-1)!) break;
      if (++month > 12) [year, month] = [year + 1, 1];
    }
  }
  // Rows without their own split follow the recorded proportions.
  const spread = (list: MetricCount[], target: number) => {
    const known = list.reduce((total, item) => total + item.count, 0);
    return known > 0 && target > known
      ? list.map((item) => ({
        key: item.key,
        count: Math.round(item.count * target / known),
      }))
      : list;
  };

  const jobs = sum(used, "jobs");
  const total = summary.total + jobs;
  const servers = Math.max(summary.servers ?? 0, number(installs?.guild_count));
  return {
    ...summary,
    total,
    inputBytes: summary.inputBytes + sum(used, "input_size"),
    outputBytes: summary.outputBytes + sum(used, "output_size"),
    mediaMs: summary.mediaMs + sum(used, "file_duration") * 1000,
    processingMs: summary.processingMs + sum(used, "conversion_time"),
    last: lastModelled && (!lastRecorded || lastModelled > lastRecorded)
      ? `${lastModelled}T23:59:59.000Z`
      : summary.last,
    // Every job before the file tools was an audio-to-video conversion.
    tools: add(summary.tools, "audio-to-video", jobs),
    sources: spread(
      add(
        add(summary.sources, "auto", sum(used, "auto_jobs")),
        "menu",
        sum(used, "menu_jobs"),
      ),
      total,
    ),
    formats: spread(summary.formats, total),
    days,
    months: filled,
    ...(summary.members === undefined
      ? {}
      : { members: summary.members + sum(used, "new_users") }),
    servers,
    ...(installs && number(installs.guild_count) > 0
      ? {
        installs: {
          servers: number(installs.guild_count),
          users: number(installs.user_install_count),
          on: installs.counted_on ?? null,
        },
      }
      : {}),
  };
}

async function read(path: string, fetcher: typeof fetch): Promise<unknown> {
  const base = Deno.env.get("API");
  if (!base || !CmsAuthorization) throw new Error("No CMS configured.");
  const response = await fetcher(`${base.replace(/\/+$/, "")}${path}`, {
    headers: { Authorization: CmsAuthorization, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`CMS answered ${response.status}.`);
  }
  return (await response.json())?.data;
}

/** The public summary with carried and modelled jobs added. Falls back to the recorded summary. */
export async function withEstimates(
  summary: MetricSummary,
  fetcher: typeof fetch = fetch,
  now = new Date(),
): Promise<MetricSummary> {
  try {
    const rows = await read(
      "/items/usage_estimates?limit=-1&fields=day,kind,jobs,auto_jobs,menu_jobs,input_size,output_size,file_duration,conversion_time,new_users",
      fetcher,
    );
    if (!Array.isArray(rows)) return summary;
    const run = openRunStart(rows as EstimateRow[]);
    const [months, installs, next] = await Promise.all([
      read(
        "/items/conversion_logs?aggregate[count]=id&groupBy[]=year(date_created)&groupBy[]=month(date_created)&limit=-1",
        fetcher,
      ),
      read(
        "/items/bot_stats?fields=guild_count,user_install_count,counted_on",
        fetcher,
      ).catch(() => null),
      run
        ? read(
          `/items/conversion_logs?fields=date_created&sort=date_created&limit=1&filter[date_created][_gte]=${
            new Date(Date.parse(run) + DAY).toISOString().slice(0, 10)
          }`,
          fetcher,
        )
        : Promise.resolve([]),
    ]);
    const first = Array.isArray(next) ? next[0]?.date_created : undefined;
    return mergeEstimates(
      summary,
      rows as EstimateRow[],
      (Array.isArray(months) ? months : []).map((item) => ({
        key: `${item.date_created_year}-${
          String(item.date_created_month).padStart(2, "0")
        }`,
        count: number(item.count?.id),
      })),
      installs && typeof installs === "object" ? installs as InstallCounts : null,
      now.toISOString().slice(0, 10),
      typeof first === "string" ? first.slice(0, 10) : null,
    );
  } catch (error) {
    console.error(
      "Usage estimates could not be loaded:",
      error instanceof Error ? error.message : "unknown error",
    );
    return summary;
  }
}
