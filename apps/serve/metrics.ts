import { CmsAuthorization, isAuthorized } from "@mpeg-v/utils";
import { ServeItem } from "@mpeg-v/types";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  deviceTools,
  fileFormat,
  type MetricCount,
  metricOrigins,
  type MetricScope,
  metricSources,
  type MetricSummary,
  type MetricTarget,
  type MetricTool,
  metricTools,
  validateDeviceRun,
  validateMetricOptions,
} from "../web/utils/core/metrics.ts";
import { namesProduction } from "../web/utils/core/settingValue.ts";
import { withEstimates } from "./estimates.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { settingsStore } from "./settings.ts";
import type { SettingsStore } from "./settingsStore.ts";

// The bot's tests read saved options through this name.
export { MetricOptionsStore } from "./sqliteStore.ts";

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
  if (!base || !CmsAuthorization) {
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
        headers: { Authorization: CmsAuthorization, Accept: "application/json" },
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
    // The time per tool tells time in shared rooms apart from time spent on jobs.
    grouped("tool", { "aggregate[sum]": "conversion_time" }),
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
  // A visit to a shared room is a record whose time is the length of the visit.
  const timeOf = (tool: string) =>
    number(
      field(
        tools.find((item) => item.tool === tool),
        "sum",
        "conversion_time",
      ),
    );
  // A voice translation session is kept the same way.
  const roomMs = timeOf("together"), translateMs = timeOf("translate");
  return {
    total: number(field(row, "count", "id")),
    inputBytes: number(field(row, "sum", "input_size")),
    outputBytes: number(field(row, "sum", "output_size")),
    mediaMs: number(field(row, "sum", "file_duration")) * 1000,
    processingMs: Math.max(
      0,
      number(field(row, "sum", "conversion_time")) - roomMs - translateMs,
    ),
    roomMs,
    translateMs,
    first: typeof first === "string" ? first : null,
    last: typeof last === "string" ? last : null,
    tools: counts(tools, "tool"),
    sources: counts(sources, "type"),
    // "none" marks records that are not about a file, such as a room visit.
    formats: counts(formats, "audio_format").filter((item) =>
      item.key !== "none"
    ).slice(0, 8),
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
  const value = target === "global"
    ? loadSummary(target, id, fetcher).then((summary) =>
      withEstimates(summary, fetcher, new Date(now))
    )
    : loadSummary(target, id, fetcher);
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
export const inputFormat = fileFormat;
/**
 * Records one finished job in the CMS. Callers decide whether a record is
 * due: what the server did always is, a tool run on someone's own device only
 * for an account that has not switched that off. A record the CMS refuses is
 * logged and never fails the job it describes.
 */
export async function recordJob(
  job: JobRecord,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const base = Deno.env.get("API");
  try {
    if (
      !base || !CmsAuthorization || !validDiscordId(job.userId) ||
      (job.guildId !== undefined && !validDiscordId(job.guildId)) ||
      !(metricTools as readonly string[]).includes(job.tool) ||
      !(metricSources as readonly string[]).includes(job.type) ||
      !/^[a-z\d]{1,8}$/.test(job.format)
    ) return false;
    const whole = (value: number | undefined) =>
      Math.min(2_147_483_647, Math.max(0, Math.round(value ?? 0) || 0));
    const date = new Date(job.date ?? Date.now());
    const response = await fetcher(
      `${base.replace(/\/+$/, "")}/items/${collection}`,
      {
        method: "POST",
        headers: {
          Authorization: CmsAuthorization,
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
/**
 * Whether this worker records usage, in words for its log: only a production
 * worker with a CMS does. Recording that is off shows nowhere else, the jobs
 * just run, so the worker says which it is when it starts.
 */
export function recordingState(
  env = Deno.env.get("ENV"),
  cms = Boolean(Deno.env.get("API")?.trim() && CmsAuthorization),
): { on: boolean; note: string } {
  if (!cms) {
    return {
      on: false,
      note: "Usage is not recorded: API and CMS_TOKEN are not both set.",
    };
  }
  if (!namesProduction(env)) {
    return {
      on: false,
      note: `Usage is not recorded: ENV is ${
        env?.trim() ? `"${env.trim()}"` : "empty"
      }. Set ENV=production to record it.`,
    };
  }
  return { on: true, note: "Usage is recorded in the CMS." };
}
/** Usage is recorded only by a production worker with a CMS configured. */
export const recording = () => recordingState().on;

/** What the website's server may report: things only it knows happened. */
const reported: readonly MetricTool[] = ["send", "together"];
const figure = (value: unknown, limit: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 &&
    value <= limit
    ? value
    : undefined;
/**
 * POST /metrics/record: a record from the website's server, which has already
 * verified whose it is. Two kinds:
 *
 * - `{ kind: "device", userId, run }`: a tool that ran on the person's own
 *   device. Recorded unless that account switched device tools off, which
 *   is read here and never taken from the caller.
 * - `{ kind: "server", userId, tool, origin, ... }`: something the website's
 *   server did for the person (a file sent to chat, a visit to a shared
 *   room). Always recorded.
 *
 * Answers `{ recorded, deviceTools? }`; `recorded` is false wherever usage is
 * not being recorded at all.
 */
async function handleRecord(
  req: Request,
  getStore: () => SettingsStore,
  record: (job: JobRecord) => Promise<boolean> | boolean,
  enabled: () => boolean,
): Promise<Response> {
  if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
  const body = await readJson(req);
  if (
    !body || typeof body !== "object" || !validDiscordId(body.userId) ||
    (body.guildId !== undefined && !validDiscordId(body.guildId))
  ) throw new HttpError(400, "Invalid usage record.");
  const headers = { "Cache-Control": "no-store" };
  const owner = {
    userId: body.userId as string,
    guildId: body.guildId as string | undefined,
  };
  if (body.kind === "device") {
    let run;
    try {
      run = validateDeviceRun(body.run);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    const { deviceTools: chosen } = await getStore().getStatsOptions(
      "user",
      owner.userId,
    );
    if (!chosen) {
      return Response.json({ recorded: false, deviceTools: false }, {
        headers,
      });
    }
    return Response.json({
      recorded: enabled() && await record({
        ...owner,
        tool: deviceTools[run.tool]!,
        type: run.origin,
        format: run.format,
        milliseconds: run.milliseconds,
        inputSize: run.inputSize,
        outputSize: run.outputSize,
        duration: run.duration,
      }),
      deviceTools: true,
    }, { headers });
  }
  const milliseconds = figure(body.milliseconds, 2_147_483_647),
    inputSize = figure(body.inputSize ?? 0, 2 ** 34),
    outputSize = figure(body.outputSize ?? 0, 2 ** 34);
  if (
    body.kind !== "server" || !reported.includes(body.tool) ||
    !(metricOrigins as readonly unknown[]).includes(body.origin) ||
    typeof body.format !== "string" || !/^[a-z\d]{1,8}$/.test(body.format) ||
    milliseconds === undefined || inputSize === undefined ||
    outputSize === undefined
  ) throw new HttpError(400, "Invalid usage record.");
  return Response.json({
    recorded: enabled() && await record({
      ...owner,
      tool: body.tool,
      type: body.origin,
      format: body.format,
      channelId: validDiscordId(body.channelId) ? body.channelId : undefined,
      milliseconds,
      inputSize,
      outputSize,
    }),
  }, { headers });
}

export async function handleMetrics(
  req: Request,
  getStore: () => SettingsStore = settingsStore,
  authorized = isAuthorized,
  fetcher: typeof fetch = fetch,
  /** Tests pass their own; left out, records go to the CMS while recording is on. */
  record?: (job: JobRecord) => Promise<boolean> | boolean,
): Promise<Response> {
  // Internal route. The bot and web backends decide who may see which view.
  if (!authorized(req)) {
    return new Response(null, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    if (new URL(req.url).pathname === "/metrics/record") {
      return await handleRecord(
        req,
        getStore,
        record ?? ((job) => recordJob(job, fetcher)),
        record ? () => true : recording,
      );
    }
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
    const store = getStore();
    if (req.method === "PATCH") {
      const body = await readJson(req);
      let changes;
      try {
        changes = validateMetricOptions(body?.options, scope);
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      return Response.json({
        options: await store.patchStatsOptions(scope, id, changes),
      }, { headers });
    }
    if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
    // ?options=1 skips the CMS, for callers that only need the visibility choice.
    if (new URL(req.url).searchParams.has("options")) {
      return Response.json({
        options: await store.getStatsOptions(scope, id),
      }, { headers });
    }
    return Response.json({
      summary: await cachedSummary(scope, id, fetcher),
      options: await store.getStatsOptions(scope, id),
    }, { headers });
  } catch (error) {
    return errorResponse(
      error instanceof HttpError
        ? error
        : new HttpError(503, "Usage statistics are unavailable."),
    );
  }
}
