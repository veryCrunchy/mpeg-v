import { Authorization, isAuthorized } from "@mpeg-v/utils";
import { ServeItem } from "@mpeg-v/types";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  defaultMetricOptions,
  type MetricCount,
  type MetricOptions,
  type MetricScope,
  metricSources,
  type MetricSummary,
  type MetricTarget,
  type MetricTool,
  metricTools,
  validateMetricOptions,
} from "../web/utils/core/metrics.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { type PreferencesStore, preferencesStore } from "./preferencesStore.ts";

/** Each account's and server's choices about its usage statistics. */
export class MetricOptionsStore {
  constructor(private store: PreferencesStore) {}
  private check(scope: MetricScope, id: string) {
    if (!["user", "guild"].includes(scope) || !validDiscordId(id)) {
      throw new HttpError(400, "Invalid stats owner.");
    }
  }
  get(scope: MetricScope, id: string): MetricOptions {
    this.check(scope, id);
    const row = this.store.database.prepare(
      "SELECT public, recording FROM metrics_options WHERE scope=? AND owner_id=?",
    ).get(scope, id) as { public: number; recording: number } | undefined;
    return row
      ? { public: row.public === 1, recording: row.recording === 1 }
      : { ...defaultMetricOptions };
  }
  patch(scope: MetricScope, id: string, input: unknown): MetricOptions {
    this.check(scope, id);
    const changes = validateMetricOptions(input);
    return this.store.transaction(() => {
      const next = { ...this.get(scope, id), ...changes };
      if (
        next.public === defaultMetricOptions.public &&
        next.recording === defaultMetricOptions.recording
      ) {
        this.store.database.prepare(
          "DELETE FROM metrics_options WHERE scope=? AND owner_id=?",
        ).run(scope, id);
      } else {
        this.store.database.prepare(
          "INSERT INTO metrics_options(scope,owner_id,public,recording) VALUES(?,?,?,?) ON CONFLICT(scope,owner_id) DO UPDATE SET public=excluded.public,recording=excluded.recording",
        ).run(scope, id, Number(next.public), Number(next.recording));
      }
      return next;
    });
  }
  /** A job is recorded only when neither its account nor its server opted out. */
  records(userId: string, guildId?: string): boolean {
    return this.get("user", userId).recording &&
      (!guildId || this.get("guild", guildId).recording);
  }
}

type Row = Record<string, unknown>;
const collection = ServeItem.ConversionLogs;
const number = (value: unknown) => {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
};
const field = (row: Row | undefined, group: string, name: string) =>
  (row?.[group] as Row | undefined)?.[name];

async function cms(
  query: Record<string, string | string[]>,
  fetcher: typeof fetch,
): Promise<Row[]> {
  const base = Deno.env.get("API");
  if (!base || !Authorization) {
    throw new HttpError(503, "Usage statistics are unavailable.");
  }
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    for (const item of [value].flat()) params.append(key, item);
  }
  let response: Response;
  try {
    response = await fetcher(
      `${base.replace(/\/+$/, "")}/items/${collection}?${params}`,
      {
        headers: { Authorization, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      },
    );
  } catch {
    throw new HttpError(503, "Usage statistics are unavailable.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new HttpError(503, "Usage statistics are unavailable.");
  }
  const body = await response.json();
  if (!Array.isArray(body?.data)) {
    throw new HttpError(503, "Usage statistics are unavailable.");
  }
  return body.data;
}
function counts(rows: Row[], key: string): MetricCount[] {
  return rows.map((row) => ({
    key: String(row[key] ?? "unknown"),
    count: number(field(row, "count", "id")),
  })).filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
}

export async function loadSummary(
  target: MetricTarget,
  id?: string,
  fetcher: typeof fetch = fetch,
): Promise<MetricSummary> {
  if (target !== "global" && !validDiscordId(id)) {
    throw new HttpError(400, "Invalid stats owner.");
  }
  const filter: Record<string, string> = target === "global"
    ? {}
    : { [`filter[${target}_id][_eq]`]: id! };
  const grouped = (group: string, extra: Record<string, string> = {}) =>
    cms({
      ...filter,
      ...extra,
      "aggregate[count]": "id",
      "groupBy[]": group,
      limit: "-1",
    }, fetcher);
  const [totals, sources, formats, tools, channels] = await Promise.all([
    cms({
      ...filter,
      "aggregate[count]": "id",
      "aggregate[sum]": [
        "input_size",
        "output_size",
        "file_duration",
        "conversion_time",
      ],
      "aggregate[min]": "date_created",
      "aggregate[max]": "date_created",
      ...(target === "user" ? {} : {
        "aggregate[countDistinct]": target === "global"
          ? ["user_id", "guild_id"]
          : ["user_id"],
      }),
    }, fetcher),
    grouped("type"),
    grouped("audio_format"),
    grouped("tool"),
    target === "guild"
      ? grouped("channel_id", { "filter[channel_id][_nnull]": "true" })
      : Promise.resolve([]),
  ]);
  const row = totals[0];
  const last = field(row, "max", "date_created");
  const lastTime = typeof last === "string" ? Date.parse(last) : NaN;
  const days: MetricCount[] = [];
  if (Number.isFinite(lastTime)) {
    const day = 86_400_000, end = Math.floor(lastTime / day) * day;
    const start = end - 29 * day;
    const found = new Map(
      (await cms({
        ...filter,
        "filter[date_created][_gte]": new Date(start).toISOString(),
        "aggregate[count]": "id",
        "groupBy[]": [
          "year(date_created)",
          "month(date_created)",
          "day(date_created)",
        ],
        limit: "-1",
      }, fetcher)).map((item) => [
        `${item.date_created_year}-${
          String(item.date_created_month).padStart(2, "0")
        }-${String(item.date_created_day).padStart(2, "0")}`,
        number(field(item, "count", "id")),
      ]),
    );
    for (let time = start; time <= end; time += day) {
      const key = new Date(time).toISOString().slice(0, 10);
      days.push({ key, count: found.get(key) ?? 0 });
    }
  }
  const first = field(row, "min", "date_created");
  return {
    total: number(field(row, "count", "id")),
    inputBytes: number(field(row, "sum", "input_size")),
    outputBytes: number(field(row, "sum", "output_size")),
    mediaMs: number(field(row, "sum", "file_duration")) * 1000,
    processingMs: number(field(row, "sum", "conversion_time")),
    first: typeof first === "string" ? first : null,
    last: typeof last === "string" ? last : null,
    tools: counts(tools, "tool"),
    sources: counts(sources, "type"),
    formats: counts(formats, "audio_format").slice(0, 8),
    days,
    ...(target === "user"
      ? {}
      : { members: number(field(row, "countDistinct", "user_id")) }),
    ...(target === "guild"
      ? { channels: counts(channels, "channel_id").slice(0, 10) }
      : {}),
    ...(target === "global"
      ? {
        // Direct-message conversions are stored with the server ID "DM".
        servers: Math.max(
          0,
          number(field(row, "countDistinct", "guild_id")) - 1,
        ),
      }
      : {}),
  };
}

// Aggregates scan the whole collection, so repeat views share a short-lived result.
const cache = new Map<string, { at: number; value: Promise<MetricSummary> }>();
export function cachedSummary(
  target: MetricTarget,
  id?: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<MetricSummary> {
  const key = `${target}:${id ?? ""}`, ttl = target === "global" ? 300_000 : 60_000;
  const hit = cache.get(key);
  if (hit && now - hit.at < ttl) return hit.value;
  for (const [name, entry] of cache) {
    if (now - entry.at >= 300_000 || cache.size >= 500) cache.delete(name);
  }
  const value = loadSummary(target, id, fetcher);
  cache.set(key, { at: now, value });
  value.catch(() => cache.delete(key));
  return value;
}

export interface JobRecord {
  tool: MetricTool;
  /** How the job started. */
  type: string;
  /** Lower-case input extension. Never a file name. */
  format: string;
  userId: string;
  guildId?: string;
  channelId?: string;
  date?: string | Date;
  milliseconds: number;
  inputSize: number;
  outputSize: number;
  /** Media length in seconds, or 0 for documents. */
  duration?: number;
  /** Output audio bitrate in bits per second, where it applies. */
  bitrate?: number;
}
/** Lower-case extension of a file name, or "unknown". */
export function inputFormat(name: unknown): string {
  return String(name).match(/\.([a-z\d]{1,8})$/i)?.[1]?.toLowerCase() ??
    "unknown";
}
/** Records one finished job in the CMS unless its account or server opted out. */
export async function recordJob(
  job: JobRecord,
  getStore: () => PreferencesStore = preferencesStore,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const base = Deno.env.get("API");
  try {
    if (
      !base || !Authorization || !validDiscordId(job.userId) ||
      (job.guildId !== undefined && !validDiscordId(job.guildId)) ||
      !(metricTools as readonly string[]).includes(job.tool) ||
      !(metricSources as readonly string[]).includes(job.type) ||
      !/^[a-z\d]{1,8}$/.test(job.format)
    ) return false;
    if (!new MetricOptionsStore(getStore()).records(job.userId, job.guildId)) {
      return false;
    }
    const whole = (value: number | undefined) =>
      Math.min(2_147_483_647, Math.max(0, Math.round(value ?? 0) || 0));
    const date = new Date(job.date ?? Date.now());
    const response = await fetcher(
      `${base.replace(/\/+$/, "")}/items/${collection}`,
      {
        method: "POST",
        headers: {
          Authorization,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(15_000),
        // File names can identify people and are not needed for statistics.
        body: JSON.stringify({
          date_created: Number.isFinite(date.getTime())
            ? date.toISOString()
            : new Date().toISOString(),
          tool: job.tool,
          type: job.type,
          file_name: null,
          audio_format: job.format,
          user_id: job.userId,
          // Direct-message jobs keep the CMS's historical "DM" marker.
          guild_id: job.guildId ?? "DM",
          channel_id: job.guildId && validDiscordId(job.channelId)
            ? job.channelId
            : null,
          conversion_time: whole(job.milliseconds),
          input_size: whole(job.inputSize),
          output_size: whole(job.outputSize),
          file_duration: whole(job.duration),
          input_bitrate: 0,
          output_bitrate: whole(job.bitrate),
          cached: false,
        }),
      },
    );
    await response.body?.cancel();
    if (!response.ok) {
      console.error(`Usage record was rejected: ${response.status}`);
    }
    return response.ok;
  } catch (error) {
    console.error(
      "Usage record failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return false;
  }
}
/** Usage is recorded only by a production worker with a CMS configured. */
export function recording() {
  return Deno.env.get("ENV") === "production" && Boolean(Deno.env.get("API"));
}

export async function handleMetrics(
  req: Request,
  getStore: () => PreferencesStore = preferencesStore,
  authorized = isAuthorized,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  // Internal route. The bot and web backends decide who may see which view.
  if (!authorized(req)) {
    return new Response(null, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    const match = new URL(req.url).pathname.match(
      /^\/metrics\/(?:(global)|(user|guild)\/([1-9]\d{0,19}))$/,
    );
    if (!match) throw new HttpError(404, "Stats not found.");
    const headers = { "Cache-Control": "no-store" };
    if (match[1]) {
      if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
      return Response.json({
        summary: await cachedSummary("global", undefined, fetcher),
      }, { headers });
    }
    const scope = match[2] as MetricScope, id = match[3]!;
    const options = new MetricOptionsStore(getStore());
    if (req.method === "PATCH") {
      const body = await readJson(req);
      try {
        return Response.json({
          options: options.patch(scope, id, body?.options),
        }, { headers });
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, (error as Error).message);
      }
    }
    if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
    // ?options=1 skips the CMS, for callers that only need the visibility choice.
    if (new URL(req.url).searchParams.has("options")) {
      return Response.json({ options: options.get(scope, id) }, { headers });
    }
    return Response.json({
      summary: await cachedSummary(scope, id, fetcher),
      options: options.get(scope, id),
    }, { headers });
  } catch (error) {
    return errorResponse(
      error instanceof HttpError
        ? error
        : new HttpError(503, "Usage statistics are unavailable."),
    );
  }
}
