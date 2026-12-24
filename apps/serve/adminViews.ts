import { CmsAuthorization, isAuthorized } from "@mpeg-v/utils";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  type AdminErrorGroup,
  type AdminErrorRow,
  type AdminErrors,
  type AdminHeavy,
  type AdminHeavyWindow,
  type AdminInstallDay,
  type AdminInstallEvent,
  type AdminInstalls,
  type AdminJob,
  type AdminShares,
  type AdminStatus,
  type AdminSubject,
  type AdminUsage,
  heavyFlags,
} from "../web/utils/core/admin.ts";
import type { MetricCount } from "../web/utils/core/metrics.ts";
import { errorResponse, HttpError } from "./http.ts";
import { cachedSummary, recordingState } from "./metrics.ts";
import { settingsStore, storeConfig } from "./settings.ts";
import type { SettingsStore } from "./settingsStore.ts";
import { shareStore } from "./shareStore.ts";
import { translationSessions } from "./translationSessions.ts";

/**
 * What the admin workspace on the website reads. Every route needs the
 * worker's API_TOKEN; the website decides who is an admin before it asks.
 *
 *   GET /admin/status                    the services, at a glance
 *   GET /admin/usage?days=30             recorded usage and who used the most
 *   GET /admin/installs?days=90          servers and accounts added and removed
 *   GET /admin/errors?days=7             the error log, grouped
 *   GET /admin/errors/{id}               one error with its detail
 *   GET /admin/subject/{user|guild}/{id} everything known about one account or server
 *   GET /admin/shares                    stored files, open requests and reports, newest first
 *
 * Blocks keep their own route, /blocks. A file or request is taken down with
 * DELETE /shares/admin/{id}.
 */

type Row = Record<string, unknown>;
type Query = Record<string, string | string[]>;
const DAY = 86_400_000;
const started = new Date().toISOString();
const number = (value: unknown) => {
  const result = Number(value);
  return Number.isFinite(result) ? result : 0;
};
const text = (value: unknown) => typeof value === "string" ? value : "";
const field = (row: Row | undefined, group: string, name: string) =>
  (row?.[group] as Row | undefined)?.[name];
const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10);
const midnight = (time: number) => Math.floor(time / DAY) * DAY;

/** Reads rows of one CMS collection. A CMS that does not answer is a 503 here. */
export async function cmsRows(
  collection: string,
  query: Query,
  fetcher: typeof fetch = fetch,
): Promise<Row[]> {
  const base = Deno.env.get("API");
  const unavailable = new HttpError(503, "The CMS did not answer.");
  if (!base || !CmsAuthorization) {
    throw new HttpError(503, "No CMS is configured on the worker.");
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
    throw unavailable;
  }
  if (response.status === 403) {
    await response.body?.cancel();
    throw new HttpError(
      503,
      `The worker's CMS token may not read ${collection}. Give its role that permission.`,
    );
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw unavailable;
  }
  const body = await response.json();
  if (!Array.isArray(body?.data)) throw unavailable;
  return body.data;
}

const counts = (rows: Row[], key: string): MetricCount[] =>
  rows.map((row) => ({
    key: String(row[key] ?? "unknown"),
    count: number(field(row, "count", "id")),
  })).filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
/** The day a grouped row stands for, from the three parts the CMS splits a date into. */
const groupedDay = (row: Row, column: string) =>
  `${row[`${column}_year`]}-${String(row[`${column}_month`]).padStart(2, "0")}-${
    String(row[`${column}_day`]).padStart(2, "0")
  }`;
const byDay = (column: string) => [
  `year(${column})`,
  `month(${column})`,
  `day(${column})`,
];
const days = (value: string | null, fallback: number, most: number) => {
  const wanted = Math.round(Number(value ?? fallback));
  return Number.isFinite(wanted) ? Math.min(most, Math.max(1, wanted)) : fallback;
};

export async function loadUsage(
  span: number,
  store: Pick<SettingsStore, "listBlocks">,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<AdminUsage> {
  const start = midnight(now) - (span - 1) * DAY;
  const since = { "filter[date_created][_gte]": new Date(start).toISOString() };
  const read = (query: Query) => cmsRows("conversion_logs", query, fetcher);
  const grouped = (group: string) =>
    read({ ...since, "aggregate[count]": "id", "groupBy[]": group, limit: "-1" });
  const windows = [
    { key: "day" as const, label: "Last 24 hours", from: now - DAY },
    { key: "week" as const, label: "Last 7 days", from: now - 7 * DAY },
  ];
  const busiest = (from: number, column: "user_id" | "guild_id") =>
    read({
      "filter[date_created][_gte]": new Date(from).toISOString(),
      // Direct messages are kept under the server ID "DM", which is no server.
      ...(column === "guild_id" ? { "filter[guild_id][_neq]": "DM" } : {}),
      "aggregate[count]": "id",
      "aggregate[sum]": ["input_size", "conversion_time"],
      "groupBy[]": column,
      "sort[]": "-count.id",
      limit: "15",
    });
  const [totals, perDay, tools, sources, formats, blocks, heavy] = await Promise
    .all([
      read({
        ...since,
        "aggregate[count]": "id",
        "aggregate[sum]": ["input_size", "output_size", "conversion_time"],
        "aggregate[countDistinct]": ["user_id", "guild_id"],
      }),
      read({
        ...since,
        "aggregate[count]": "id",
        "groupBy[]": byDay("date_created"),
        limit: "-1",
      }),
      grouped("tool"),
      grouped("type"),
      grouped("audio_format"),
      store.listBlocks(),
      Promise.all(windows.map(async (window) => ({
        window,
        total: await read({
          "filter[date_created][_gte]": new Date(window.from).toISOString(),
          "aggregate[count]": "id",
        }),
        users: await busiest(window.from, "user_id"),
        guilds: await busiest(window.from, "guild_id"),
      }))),
    ]);
  const blocked = new Set(blocks.map((block) => `${block.scope}:${block.id}`));
  const found = new Map(
    perDay.map((row) => [
      groupedDay(row, "date_created"),
      number(field(row, "count", "id")),
    ]),
  );
  const row = totals[0];
  const list = (
    rows: Row[],
    window: "day" | "week",
    kind: "user" | "guild",
    all: number,
  ): AdminHeavy[] =>
    rows.map((item) => {
      const count = number(field(item, "count", "id"));
      const entry = {
        id: String(item[`${kind}_id`] ?? ""),
        count,
        inputBytes: number(field(item, "sum", "input_size")),
        ms: number(field(item, "sum", "conversion_time")),
        share: all ? count / all : 0,
      };
      return {
        ...entry,
        flags: heavyFlags(window, kind, entry),
        blocked: blocked.has(`${kind}:${entry.id}`),
      };
    }).filter((item) => item.id && item.count > 0);
  return {
    from: dayKey(start),
    total: number(field(row, "count", "id")),
    people: number(field(row, "countDistinct", "user_id")),
    servers: number(field(row, "countDistinct", "guild_id")),
    inputBytes: number(field(row, "sum", "input_size")),
    outputBytes: number(field(row, "sum", "output_size")),
    ms: number(field(row, "sum", "conversion_time")),
    days: Array.from({ length: span }, (_, index) => {
      const key = dayKey(start + index * DAY);
      return { key, count: found.get(key) ?? 0 };
    }),
    tools: counts(tools, "tool"),
    sources: counts(sources, "type"),
    formats: counts(formats, "audio_format").filter((item) =>
      item.key !== "none"
    ).slice(0, 10),
    heavy: heavy.map(({ window, total, users, guilds }): AdminHeavyWindow => {
      const all = number(field(total[0], "count", "id"));
      return {
        key: window.key,
        label: window.label,
        total: all,
        users: list(users, window.key, "user", all),
        guilds: list(guilds, window.key, "guild", all),
      };
    }),
  };
}

const installEvent = (row: Row): AdminInstallEvent => ({
  at: text(row.date_installed),
  install: row.is_install === true,
  user: row.is_user === true,
  ...(validDiscordId(text(row.guild_id)) ? { guildId: text(row.guild_id) } : {}),
  ...(validDiscordId(text(row.user_id)) ? { userId: text(row.user_id) } : {}),
});
export async function loadInstalls(
  span: number,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<AdminInstalls> {
  const start = midnight(now) - (span - 1) * DAY;
  const read = (query: Query) => cmsRows("science_installs", query, fetcher);
  const [perDay, perMonth, recent, first] = await Promise.all([
    read({
      "filter[date_installed][_gte]": new Date(start).toISOString(),
      "aggregate[count]": "id",
      "groupBy[]": [...byDay("date_installed"), "is_install", "is_user"],
      limit: "-1",
    }),
    read({
      "aggregate[count]": "id",
      "groupBy[]": [
        "year(date_installed)",
        "month(date_installed)",
        "is_install",
        "is_user",
      ],
      limit: "-1",
    }),
    read({
      sort: "-date_installed",
      limit: "60",
      fields: "date_installed,is_install,is_user,guild_id,user_id",
    }),
    read({ "aggregate[min]": "date_installed" }),
  ]);
  type Counts = Omit<AdminInstallDay, "key">;
  const empty = (): Counts => ({ added: 0, removed: 0, userAdded: 0, userRemoved: 0 });
  const sorted = (rows: Row[], keyOf: (row: Row) => string) => {
    const found = new Map<string, Counts>(), totals = empty();
    for (const row of rows) {
      const key = keyOf(row), entry = found.get(key) ?? empty();
      const name = row.is_user === true
        ? row.is_install === true ? "userAdded" : "userRemoved"
        : row.is_install === true
        ? "added"
        : "removed";
      const count = number(field(row, "count", "id"));
      entry[name] += count;
      totals[name] += count;
      found.set(key, entry);
    }
    return { found, totals };
  };
  const { found, totals } = sorted(perDay, (row) => groupedDay(row, "date_installed"));
  const monthly = sorted(perMonth, (row) => groupedDay(row, "date_installed").slice(0, 7));
  const earliest = field(first[0], "min", "date_installed");
  const months: AdminInstallDay[] = [];
  const firstMonth = [...monthly.found.keys()].sort()[0];
  if (firstMonth) {
    const last = new Date(now);
    let year = Number(firstMonth.slice(0, 4)), month = Number(firstMonth.slice(5));
    // At most twenty years of months, whatever the records say.
    for (let index = 0; index < 240; index++) {
      if (year > last.getUTCFullYear() || (year === last.getUTCFullYear() && month > last.getUTCMonth() + 1)) break;
      const key = `${year}-${String(month).padStart(2, "0")}`;
      months.push({ key, ...(monthly.found.get(key) ?? empty()) });
      if (++month > 12) { month = 1; year++; }
    }
  }
  return {
    from: dayKey(start),
    first: typeof earliest === "string" ? earliest : null,
    days: Array.from({ length: span }, (_, index) => {
      const key = dayKey(start + index * DAY);
      return { key, ...(found.get(key) ?? empty()) };
    }),
    months,
    totals,
    recent: recent.map(installEvent),
  };
}

const errorFields =
  "id,created_at,app,area,name,message,code,count,mark,user_id,guild_id,channel_id,host";
function errorRow(row: Row, whole = false): AdminErrorRow {
  let context: Record<string, unknown> | undefined;
  if (whole && typeof row.context === "string") {
    try {
      context = JSON.parse(row.context);
    } catch { /* Shown without its context. */ }
  }
  const optional = (name: string, as: string) =>
    text(row[name]) ? { [as]: text(row[name]) } : {};
  return {
    id: String(row.id ?? ""),
    at: text(row.created_at),
    app: text(row.app),
    area: text(row.area),
    name: text(row.name),
    message: text(row.message),
    count: Math.max(1, number(row.count)),
    mark: text(row.mark),
    ...optional("code", "code"),
    ...optional("user_id", "userId"),
    ...optional("guild_id", "guildId"),
    ...optional("channel_id", "channelId"),
    ...optional("host", "host"),
    ...(whole && text(row.detail) ? { detail: text(row.detail) } : {}),
    ...(context ? { context } : {}),
  };
}
export async function loadErrors(
  span: number,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<AdminErrors> {
  const start = now - span * DAY;
  const since = { "filter[created_at][_gte]": new Date(start).toISOString() };
  const read = (query: Query) => cmsRows("error_logs", query, fetcher);
  const [grouped, recent, apps] = await Promise.all([
    read({
      ...since,
      "aggregate[sum]": "count",
      "aggregate[min]": "created_at",
      "aggregate[max]": "created_at",
      "groupBy[]": ["mark", "app", "area", "name", "message"],
      "sort[]": "-sum.count",
      limit: "300",
    }),
    read({ ...since, sort: "-created_at", limit: "100", fields: errorFields }),
    read({ ...since, "aggregate[sum]": "count", "groupBy[]": "app", limit: "-1" }),
  ]);
  // One mark covers messages that differ only in their numbers; they are one error here.
  const groups = new Map<string, AdminErrorGroup>();
  for (const row of grouped) {
    const mark = text(row.mark), count = number(field(row, "sum", "count"));
    const first = text(field(row, "min", "created_at"));
    const last = text(field(row, "max", "created_at"));
    const group = groups.get(mark);
    if (!group) {
      groups.set(mark, {
        mark,
        app: text(row.app),
        area: text(row.area),
        name: text(row.name),
        message: text(row.message),
        count,
        first,
        last,
      });
      continue;
    }
    group.count += count;
    if (first && first < group.first) group.first = first;
    if (last > group.last) {
      group.last = last;
      group.message = text(row.message);
    }
  }
  const byApp = apps.map((row) => ({
    key: text(row.app) || "unknown",
    count: number(field(row, "sum", "count")),
  })).filter((item) => item.count > 0).sort((a, b) => b.count - a.count);
  return {
    from: new Date(start).toISOString(),
    total: byApp.reduce((sum, item) => sum + item.count, 0),
    apps: byApp,
    groups: [...groups.values()].sort((a, b) => b.count - a.count).slice(0, 60),
    recent: recent.map((row) => errorRow(row)),
  };
}
export async function loadError(
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<AdminErrorRow> {
  const rows = await cmsRows("error_logs", {
    "filter[id][_eq]": id,
    limit: "1",
  }, fetcher);
  if (!rows[0]) throw new HttpError(404, "That error is no longer kept.");
  return errorRow(rows[0], true);
}

const job = (row: Row): AdminJob => ({
  at: text(row.date_created),
  tool: text(row.tool),
  type: text(row.type),
  format: text(row.audio_format),
  userId: text(row.user_id),
  ...(validDiscordId(text(row.guild_id)) ? { guildId: text(row.guild_id) } : {}),
  ...(text(row.channel_id) ? { channelId: text(row.channel_id) } : {}),
  inputBytes: number(row.input_size),
  outputBytes: number(row.output_size),
  ms: number(row.conversion_time),
});
export async function loadSubject(
  scope: "user" | "guild",
  id: string,
  store: Pick<SettingsStore, "getBlock">,
  fetcher: typeof fetch = fetch,
): Promise<AdminSubject> {
  const mine = { [`filter[${scope}_id][_eq]`]: id };
  const [summary, block, jobs, installs, errors] = await Promise.all([
    cachedSummary(scope, id, fetcher),
    store.getBlock(scope, id),
    cmsRows("conversion_logs", {
      ...mine,
      sort: "-date_created",
      limit: "40",
      fields:
        "date_created,tool,type,audio_format,user_id,guild_id,channel_id,input_size,output_size,conversion_time",
    }, fetcher),
    cmsRows("science_installs", {
      ...mine,
      sort: "-date_installed",
      limit: "20",
      fields: "date_installed,is_install,is_user,guild_id,user_id",
    }, fetcher),
    cmsRows("error_logs", {
      ...mine,
      sort: "-created_at",
      limit: "20",
      fields: errorFields,
    }, fetcher),
  ]);
  return {
    scope,
    id,
    summary,
    block: block ?? null,
    jobs: jobs.map(job),
    installs: installs.map(installEvent),
    errors: errors.map((row) => errorRow(row)),
  };
}

/** The newest of what file sharing holds, short enough to pass on whole. */
export async function loadShares(
  overview: () => Promise<Awaited<ReturnType<ReturnType<typeof shareStore>["overview"]>>> =
    () => shareStore().overview(),
): Promise<AdminShares> {
  const all = await overview();
  const stored = new Set(all.files.map((file) => file.id));
  const answering = new Map<string, number>();
  for (const file of all.files) {
    if (file.requestId) {
      answering.set(file.requestId, (answering.get(file.requestId) ?? 0) + 1);
    }
  }
  const newest = <T extends { createdAt: number }>(items: T[]) =>
    [...items].sort((a, b) => b.createdAt - a.createdAt);
  return {
    storedBytes: all.storedBytes,
    maxStoredBytes: all.limits.maxStoredBytes,
    counts: {
      files: all.files.length,
      requests: all.requests.length,
      reports: all.reports.length,
    },
    files: newest(all.files).slice(0, 150).map((file) => ({
      id: file.id,
      name: file.name.slice(0, 120),
      state: file.state,
      size: file.size,
      ownerId: file.owner.id,
      ...(file.uploader ? { uploaderId: file.uploader.id } : {}),
      ...(file.guildId ? { guildId: file.guildId } : {}),
      ...(file.requestId ? { requestId: file.requestId } : {}),
      createdAt: file.createdAt,
      ...(file.expiresAt ? { expiresAt: file.expiresAt } : {}),
    })),
    requests: newest(all.requests).slice(0, 100).map((request) => ({
      id: request.id,
      ownerId: request.owner.id,
      ...(request.guildId ? { guildId: request.guildId } : {}),
      createdAt: request.createdAt,
      closesAt: request.closesAt,
      ...(request.closed ? { closed: request.closed } : {}),
      files: answering.get(request.id) ?? 0,
    })),
    reports: [...all.reports].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100)
      .map((report) => ({
        ...report,
        detail: report.detail.slice(0, 500),
        stored: stored.has(report.shareId),
      })),
  };
}

export async function loadStatus(
  store: Pick<SettingsStore, "listBlocks">,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<AdminStatus> {
  const settled = <T>(work: Promise<T>) => work.catch(() => undefined);
  const began = performance.now();
  const errorSum = (from: number) =>
    settled(
      cmsRows("error_logs", {
        "filter[created_at][_gte]": new Date(from).toISOString(),
        "aggregate[sum]": "count",
      }, fetcher).then((rows) => number(field(rows[0], "sum", "count"))),
    );
  const [today, shares, sessions, day, week] = await Promise.all([
    settled(
      cmsRows("conversion_logs", {
        "filter[date_created][_gte]": new Date(midnight(now)).toISOString(),
        "aggregate[count]": "id",
        "aggregate[countDistinct]": "user_id",
      }, fetcher).then((rows) => ({
        jobs: number(field(rows[0], "count", "id")),
        people: number(field(rows[0], "countDistinct", "user_id")),
        ms: Math.round(performance.now() - began),
      })),
    ),
    settled(shareStore().overview()),
    settled(translationSessions.list()),
    errorSum(now - DAY),
    errorSum(now - 7 * DAY),
  ]);
  return {
    worker: {
      started,
      usage: recordingState(),
      settings: storeConfig().kind,
      memoryMb: Math.round(Deno.memoryUsage().rss / 1024 / 1024),
    },
    cms: { ok: Boolean(today), ms: today?.ms ?? 0 },
    ...(shares
      ? {
        shares: {
          storedBytes: shares.storedBytes,
          maxStoredBytes: shares.limits.maxStoredBytes,
          files: shares.files.length,
          requests: shares.requests.length,
          reports: shares.reports.length,
        },
      }
      : {}),
    // A caption link is the key to its captions, so it is not passed on.
    sessions: (sessions ?? []).filter((session) =>
      session.status !== "stopped" && session.status !== "failed"
    ).map((session) => ({
      guildId: session.guild_id,
      status: session.status,
      started: session.date_created
        ? new Date(session.date_created).toISOString()
        : null,
      ...(session.started_by ? { startedBy: session.started_by } : {}),
    })),
    today: { jobs: today?.jobs ?? 0, people: today?.people ?? 0 },
    errors: { day: day ?? 0, week: week ?? 0 },
  };
}

// Each view scans a collection, so several looks in a row share one answer.
const kept = new Map<string, { at: number; value: Promise<unknown> }>();
function shared<T>(key: string, ttl: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now(), hit = kept.get(key);
  if (hit && now - hit.at < ttl) return hit.value as Promise<T>;
  for (const [name, entry] of kept) {
    if (now - entry.at >= 300_000 || kept.size >= 200) kept.delete(name);
  }
  const value = load();
  kept.set(key, { at: now, value });
  value.catch(() => kept.delete(key));
  return value;
}

export async function handleAdmin(
  req: Request,
  getStore: () => SettingsStore = settingsStore,
  fetcher: typeof fetch = fetch,
  authorized = isAuthorized,
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (!authorized(req)) return new Response(null, { status: 401, headers });
  try {
    const url = new URL(req.url), path = url.pathname.replace(/^\/admin/, "");
    if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
    const span = url.searchParams.get("days");
    const answer = (value: unknown) => Response.json(value, { headers });
    if (path === "/status") {
      return answer(
        await shared("status", 15_000, () => loadStatus(getStore(), fetcher)),
      );
    }
    if (path === "/usage") {
      const count = days(span, 30, 120);
      return answer(
        await shared(
          `usage:${count}`,
          60_000,
          () => loadUsage(count, getStore(), fetcher),
        ),
      );
    }
    if (path === "/installs") {
      const count = days(span, 90, 365);
      return answer(
        await shared(
          `installs:${count}`,
          60_000,
          () => loadInstalls(count, fetcher),
        ),
      );
    }
    if (path === "/errors") {
      const count = days(span, 7, 90);
      return answer(
        await shared(`errors:${count}`, 30_000, () => loadErrors(count, fetcher)),
      );
    }
    if (path === "/shares") return answer(await loadShares());
    const error = path.match(/^\/errors\/([A-Za-z0-9-]{1,64})$/);
    if (error) return answer(await loadError(error[1]!, fetcher));
    const subject = path.match(/^\/subject\/(user|guild)\/([1-9]\d{0,19})$/);
    if (subject) {
      return answer(
        await loadSubject(
          subject[1] as "user" | "guild",
          subject[2]!,
          getStore(),
          fetcher,
        ),
      );
    }
    throw new HttpError(404, "Not found.");
  } catch (error) {
    return errorResponse(error);
  }
}
