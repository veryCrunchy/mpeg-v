import type {
  AudioVideoSettings,
  PreferenceRecord,
} from "../web/utils/core/audioVideo.ts";
import type {
  GuildChannelChanges,
  GuildChannelSettings,
} from "../web/utils/core/channelSettings.ts";
import {
  defaultOptionsFor,
  type MetricOptions,
} from "../web/utils/core/metrics.ts";
import {
  type Block,
  checkBlockSubject,
  checkGuild,
  checkLookOwner,
  checkStatsOwner,
  conflict,
  lookFrom,
  lookText,
  type OwnerScope,
  planChannelRules,
  rulesFrom,
  rulesText,
  type SettingsStore,
  unavailable,
} from "./settingsStore.ts";

/**
 * Settings kept in the CMS (Directus 11) over its REST API.
 *
 * Everything specific to Directus is in this file: collection and column
 * names, URLs, query syntax and error codes. The data is kept so that it can
 * move to plain Postgres with one new adapter and no reshaping:
 *
 * - four flat tables with text, boolean and timestamp columns only. No
 *   relations, no generated IDs, no flows or computed fields. A column marked
 *   optional may be NULL, which means "not chosen";
 * - the primary key is a natural key built here (scope:owner or
 *   guild:channel), so the database itself refuses a second row for the same
 *   owner. The parts are also stored in their own columns for filtering;
 * - look values and channel rules are JSON in a text column, read and written
 *   only through the shared validators;
 * - every query is an equality filter, at most one sort and a limit, which is
 *   SELECT/UPDATE/DELETE ... WHERE a = $1 AND b = $2.
 */
export type ColumnType =
  | "string"
  | "text"
  | "boolean"
  | "timestamp"
  | "integer";
export interface CmsCollection {
  name: string;
  note: string;
  /** The first column is the primary key. */
  columns: readonly {
    name: string;
    type: ColumnType;
    note: string;
    /** May be NULL. Columns added after the first release are, so adding one never touches existing rows. */
    optional?: boolean;
  }[];
}
/** The channel ID of the row holding a server's default. Never a Discord ID. */
const serverDefault = "0";
export const cmsCollections = {
  preferences: {
    name: "settings_preferences",
    note: "Saved audio-to-video look, one row per account or server.",
    columns: [
      { name: "id", type: "string", note: "scope:owner_id" },
      { name: "scope", type: "string", note: "user or guild" },
      {
        name: "owner_id",
        type: "string",
        note: "Discord account or server ID",
      },
      { name: "settings", type: "text", note: "Look values as JSON" },
      {
        name: "revision",
        type: "string",
        note: "New on every save. A save names the revision it was based on.",
      },
      { name: "date_updated", type: "timestamp", note: "Last save" },
    ],
  },
  channels: {
    name: "settings_channels",
    note: "Automatic conversion rules, one row per server default or channel.",
    columns: [
      { name: "id", type: "string", note: "guild_id:channel_id" },
      { name: "guild_id", type: "string", note: "Discord server ID" },
      {
        name: "channel_id",
        type: "string",
        note: "Discord channel ID, or 0 for the server default",
      },
      { name: "settings", type: "text", note: "Channel rules as JSON" },
      { name: "revision", type: "string", note: "New on every save" },
      { name: "date_updated", type: "timestamp", note: "Last save" },
    ],
  },
  blocks: {
    name: "settings_blocks",
    note: "Accounts and servers barred from the bot.",
    columns: [
      { name: "id", type: "string", note: "scope:subject_id" },
      { name: "scope", type: "string", note: "user or guild" },
      {
        name: "subject_id",
        type: "string",
        note: "Discord account or server ID",
      },
      { name: "reason", type: "text", note: "Operator's note" },
      { name: "created_at", type: "timestamp", note: "When the block began" },
    ],
  },
  stats: {
    name: "settings_stats",
    note:
      "What accounts and servers chose about their usage totals. No row means nothing chosen.",
    columns: [
      { name: "id", type: "string", note: "scope:owner_id" },
      { name: "scope", type: "string", note: "user or guild" },
      {
        name: "owner_id",
        type: "string",
        note: "Discord account or server ID",
      },
      {
        name: "is_public",
        type: "boolean",
        note: "Anyone with the link may view the totals",
      },
      {
        name: "record_device",
        type: "boolean",
        optional: true,
        note:
          "Accounts only: record tools run on the person's own device. Empty means not chosen, which counts as on",
      },
    ],
  },
} as const satisfies Record<string, CmsCollection>;
const { preferences, channels, blocks, stats } = cmsCollections;

type Row = Record<string, unknown>;
function text(row: Row, column: string): string {
  const value = row[column];
  if (typeof value !== "string") {
    throw new Error(`Stored ${column} is invalid.`);
  }
  return value;
}
function scopeOf(row: Row): OwnerScope {
  const scope = text(row, "scope");
  if (scope !== "user" && scope !== "guild") {
    throw new Error("Stored scope is invalid.");
  }
  return scope;
}
function blockOf(row: Row): Block {
  const createdAt = Date.parse(text(row, "created_at"));
  if (!Number.isFinite(createdAt)) throw new Error("Stored date is invalid.");
  return {
    scope: scopeOf(row),
    id: text(row, "subject_id"),
    reason: text(row, "reason"),
    createdAt,
  };
}
// Some databases behind the CMS answer booleans as 0 and 1.
const flag = (value: unknown) =>
  value === true || value === 1 ? true : value === false || value === 0
    ? false
    : undefined;
function optionsOf(
  scope: OwnerScope,
  row: Row | undefined,
  // Whether the table can keep the device-tools choice. Where it cannot,
  // nobody could switch it off, so it counts as off for everyone.
  keeps = true,
): MetricOptions {
  const standard = defaultOptionsFor(scope);
  return {
    public: flag(row?.is_public) ?? standard.public,
    deviceTools: scope === "user" && keeps
      ? flag(row?.record_device) ?? standard.deviceTools
      : false,
  };
}
/** The stats table as it was before `record_device` was added. */
const statsBefore = {
  ...stats,
  columns: stats.columns.filter((column) => column.name !== "record_device"),
} satisfies CmsCollection;
const channelOf = (row: Row) => {
  const id = text(row, "channel_id");
  return id === serverDefault ? "" : id;
};
function rulesOf(rows: Row[]): GuildChannelSettings {
  const result: GuildChannelSettings = { server: {}, channels: {} };
  for (const row of rows) {
    const values = rulesFrom(text(row, "settings"));
    if (channelOf(row)) result.channels[channelOf(row)] = values;
    else result.server = values;
  }
  return result;
}
async function inBatches<T>(
  tasks: (() => Promise<T>)[],
  size: number,
): Promise<T[]> {
  const results: T[] = [];
  for (let start = 0; start < tasks.length; start += size) {
    results.push(
      ...await Promise.all(
        tasks.slice(start, start + size).map((task) => task()),
      ),
    );
  }
  return results;
}

export interface CmsOptions {
  /** Base URL of the CMS, as in the API variable. */
  base: string;
  /** The Authorization header to send. */
  authorization: string;
  fetcher?: typeof fetch;
}
export class CmsSettingsStore implements SettingsStore {
  private readonly base: string;
  private readonly authorization: string;
  private readonly fetcher: typeof fetch;
  private readonly queues = new Map<string, Promise<void>>();
  private quietUntil = 0;
  /** Whether the stats table has `record_device` yet, and when to look again. */
  private deviceColumn: { present: boolean; until: number } | undefined;

  constructor(options: CmsOptions) {
    this.base = options.base.trim().replace(/\/+$/, "");
    this.authorization = options.authorization;
    this.fetcher = options.fetcher ?? ((input, init) => fetch(input, init));
    if (!this.base || !this.authorization) {
      throw new Error("The CMS settings store needs API and CMS_TOKEN.");
    }
  }

  /** Logs without the URL or token, and not on every request of an outage. */
  private failed(method: string, collection: CmsCollection, detail: string) {
    if (Date.now() >= this.quietUntil) {
      this.quietUntil = Date.now() + 30_000;
      console.error(
        `Settings store: ${method} ${collection.name} failed (${detail}). Further failures are not logged for 30 seconds.`,
      );
    }
    return unavailable();
  }
  private async send(
    method: string,
    collection: CmsCollection,
    query: Record<string, string> = {},
    body?: unknown,
  ): Promise<Response> {
    const params = new URLSearchParams(query);
    try {
      return await this.fetcher(
        `${this.base}/items/${collection.name}${
          params.size ? `?${params}` : ""
        }`,
        {
          method,
          headers: {
            Authorization: this.authorization,
            Accept: "application/json",
            // Revisions must be current: skip the CMS's response cache if it has one.
            "Cache-Control": "no-store",
            ...(body === undefined
              ? {}
              : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(method === "GET" ? 5_000 : 10_000),
        },
      );
    } catch (error) {
      throw this.failed(
        method,
        collection,
        error instanceof Error ? error.name : "no answer",
      );
    }
  }
  private async answer(
    method: string,
    collection: CmsCollection,
    response: Response,
  ): Promise<Row[]> {
    if (!response.ok) {
      await response.body?.cancel();
      throw this.failed(method, collection, String(response.status));
    }
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.data)) {
      throw this.failed(method, collection, "unexpected answer");
    }
    return body.data;
  }
  private fields(collection: CmsCollection) {
    return collection.columns.map((column) => column.name).join(",");
  }
  private filter(where: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(where).map(([column, value]) => [column, { _eq: value }]),
    );
  }

  /** SELECT ... WHERE column = value AND ... ORDER BY sort LIMIT limit. */
  private async select(
    collection: CmsCollection,
    where: Record<string, string>,
    order: { sort?: string; limit?: number } = {},
  ): Promise<Row[]> {
    const query: Record<string, string> = {
      fields: this.fields(collection),
      limit: String(order.limit ?? 1),
    };
    if (order.sort) query.sort = order.sort;
    for (const [column, value] of Object.entries(where)) {
      query[`filter[${column}][_eq]`] = value;
    }
    return this.answer(
      "GET",
      collection,
      await this.send("GET", collection, query),
    );
  }
  /** INSERT. Answers false when the key is taken, which is not an outage. */
  private async insert(collection: CmsCollection, row: Row): Promise<boolean> {
    const response = await this.send("POST", collection, { fields: "id" }, row);
    if (response.ok) {
      await response.body?.cancel();
      return true;
    }
    const code = (await response.json().catch(() => null))?.errors?.[0]
      ?.extensions?.code;
    // The error code is the usual sign. Looking for the row covers a CMS that words it differently.
    if (
      code === "RECORD_NOT_UNIQUE" ||
      response.status < 500 &&
        (await this.select(collection, { id: String(row.id) })).length
    ) return false;
    throw this.failed("POST", collection, String(response.status));
  }
  /** UPDATE ... WHERE ... RETURNING *: the rows that matched, after the change. */
  private async update(
    collection: CmsCollection,
    where: Record<string, string>,
    data: Row,
  ): Promise<Row[]> {
    return this.answer(
      "PATCH",
      collection,
      await this.send(
        "PATCH",
        collection,
        { fields: this.fields(collection) },
        {
          query: { filter: this.filter(where) },
          data,
        },
      ),
    );
  }
  /** DELETE ... WHERE ... The CMS does not say how many rows went. */
  private async remove(
    collection: CmsCollection,
    where: Record<string, string>,
  ): Promise<void> {
    const response = await this.send("DELETE", collection, {}, {
      query: { filter: this.filter(where) },
    });
    await response.body?.cancel();
    if (!response.ok) {
      throw this.failed("DELETE", collection, String(response.status));
    }
  }

  /**
   * Writes a row only while it still has the revision the caller read
   * (null: no row yet), and answers whether it did. `next` null removes it.
   *
   * Directus cannot update a single item conditionally, so the write is an
   * update by query with the expected revision in the filter: when no row
   * matches, someone else saved first. A first save inserts under the natural
   * key, so two first saves collide on the primary key instead. In SQL this
   * is UPDATE ... WHERE id = $1 AND revision = $2, and checking the row count.
   *
   * Directus finds the matching rows and then writes them, as two statements.
   * Inside one worker `serial` closes that gap. Two worker processes saving
   * the same row in the same few milliseconds could both be accepted; a
   * Postgres adapter would not have this gap.
   */
  private async swap(
    collection: CmsCollection,
    id: string,
    expected: string | null,
    next: Row | null,
  ): Promise<boolean> {
    if (!next) {
      if (expected !== null) {
        await this.remove(collection, { id, revision: expected });
      }
      // A delete does not report what it removed, so look: a row that is
      // still there has another revision.
      return !(await this.select(collection, { id })).length;
    }
    if (expected === null) return this.insert(collection, { id, ...next });
    return (await this.update(collection, { id, revision: expected }, next))
      .length > 0;
  }
  /**
   * Changes the given columns of a row, or inserts it. Like SQL's
   * INSERT ... ON CONFLICT DO UPDATE, the last write to a column wins.
   */
  private async upsert(
    collection: CmsCollection,
    id: string,
    changes: Row,
    fresh: Row,
  ): Promise<Row> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const [row] = await this.update(collection, { id }, changes);
      if (row) return row;
      if (await this.insert(collection, { id, ...fresh })) {
        return { id, ...fresh };
      }
    }
    throw unavailable();
  }
  /** Runs work on one key at a time, so a read and its write cannot interleave in this worker. */
  private serial<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const settled = result.then(() => {}, () => {}).then(() => {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    });
    this.queues.set(key, settled);
    return result;
  }

  async getPreference(
    scope: OwnerScope,
    ownerId: string,
  ): Promise<PreferenceRecord> {
    checkLookOwner(scope, ownerId);
    const [row] = await this.select(preferences, { id: `${scope}:${ownerId}` });
    return row
      ? {
        values: lookFrom(text(row, "settings")),
        revision: text(row, "revision"),
      }
      : { values: {}, revision: null };
  }
  // async, so that refused input is a rejection like every other failure.
  async putPreference(
    scope: OwnerScope,
    ownerId: string,
    values: Partial<AudioVideoSettings>,
    expected: string | null,
  ): Promise<PreferenceRecord> {
    checkLookOwner(scope, ownerId);
    const id = `${scope}:${ownerId}`, settings = lookText(values);
    return await this.serial(`${preferences.name}:${id}`, async () => {
      const revision = settings === "{}" ? null : crypto.randomUUID();
      const saved = await this.swap(
        preferences,
        id,
        expected,
        revision && {
          scope,
          owner_id: ownerId,
          settings,
          revision,
          date_updated: new Date().toISOString(),
        },
      );
      if (!saved) throw conflict();
      return { values: lookFrom(settings), revision };
    });
  }

  private channelRows(guildId: string) {
    // The override limit keeps a server far below this.
    return this.select(channels, { guild_id: guildId }, { limit: 1000 });
  }
  async getChannelRules(guildId: string): Promise<GuildChannelSettings> {
    checkGuild(guildId);
    return rulesOf(await this.channelRows(guildId));
  }
  /**
   * Channel rules have no revision in the worker's API: each channel is a row
   * and a save merges into it. Here every row still carries a revision, so a
   * save from another worker between the read and the write is noticed, and
   * the merge is done again on top of it instead of overwriting it.
   *
   * The rows of one save are written one by one, not as a transaction. If the
   * CMS fails halfway, the caller gets an error and a reload shows which
   * channels were saved.
   */
  async patchChannelRules(
    guildId: string,
    changes: GuildChannelChanges,
  ): Promise<GuildChannelSettings> {
    checkGuild(guildId);
    return await this.serial(`${channels.name}:${guildId}`, async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const rows = await this.channelRows(guildId);
        const stored = new Map(rows.map((row) => [channelOf(row), row]));
        const plan = planChannelRules(rulesOf(rows), changes);
        const writes = [...plan.rows].map(([channelId, values]) => () => {
          const row = stored.get(channelId), settings = rulesText(values);
          const before = row
            ? rulesText(rulesFrom(text(row, "settings")))
            : "{}";
          if (before === settings) return Promise.resolve(true);
          const channel = channelId || serverDefault;
          return this.swap(
            channels,
            `${guildId}:${channel}`,
            row ? text(row, "revision") : null,
            settings === "{}" ? null : {
              guild_id: guildId,
              channel_id: channel,
              settings,
              revision: crypto.randomUUID(),
              date_updated: new Date().toISOString(),
            },
          );
        });
        if ((await inBatches(writes, 8)).every(Boolean)) return plan.next;
      }
      throw conflict();
    });
  }

  async getBlock(scope: OwnerScope, id: string): Promise<Block | undefined> {
    checkBlockSubject(scope, id);
    const [row] = await this.select(blocks, { id: `${scope}:${id}` });
    return row && blockOf(row);
  }
  async listBlocks(): Promise<Block[]> {
    return (await this.select(blocks, {}, { sort: "-created_at", limit: 1000 }))
      .map(blockOf);
  }
  async putBlock(
    scope: OwnerScope,
    id: string,
    reason: string,
    createdAt: number,
  ): Promise<Block> {
    checkBlockSubject(scope, id);
    const key = `${scope}:${id}`;
    return await this.serial(`${blocks.name}:${key}`, async () =>
      blockOf(
        await this.upsert(blocks, key, { reason }, {
          scope,
          subject_id: id,
          reason,
          created_at: new Date(createdAt).toISOString(),
        }),
      ));
  }
  async removeBlock(scope: OwnerScope, id: string): Promise<boolean> {
    checkBlockSubject(scope, id);
    const key = `${scope}:${id}`;
    return await this.serial(`${blocks.name}:${key}`, async () => {
      const existed = (await this.select(blocks, { id: key })).length > 0;
      if (existed) await this.remove(blocks, { id: key });
      return existed;
    });
  }

  /**
   * The stats table to read and write. `record_device` was added after the
   * first release: until the setup script has created it, a query naming it
   * is refused, so the table is used as it was before and the device-tools
   * choice reads as off: a choice that cannot be kept cannot be declined, so
   * nothing is recorded on it. Looked at once, then again every ten minutes
   * while the column is missing.
   */
  private async statsTable(): Promise<CmsCollection> {
    const known = this.deviceColumn;
    if (known && (known.present || Date.now() < known.until)) {
      return known.present ? stats : statsBefore;
    }
    const response = await this.send("GET", stats, {
      fields: "record_device",
      limit: "1",
    });
    await response.body?.cancel();
    // A refused token says nothing about the column.
    if (response.status === 401) throw this.failed("GET", stats, "401");
    this.deviceColumn = {
      present: response.ok,
      // An answer that may only be a passing fault is asked again sooner.
      until: Date.now() + (response.status >= 500 ? 60_000 : 10 * 60_000),
    };
    if (!response.ok && response.status < 500) {
      console.error(
        `Settings store: ${stats.name} has no record_device field yet. Run "deno task settings:setup". Until then tools run on people's own devices are not recorded, and nobody can change that choice.`,
      );
    }
    return response.ok ? stats : statsBefore;
  }
  async getStatsOptions(
    scope: OwnerScope,
    ownerId: string,
  ): Promise<MetricOptions> {
    checkStatsOwner(scope, ownerId);
    const table = await this.statsTable();
    const [row] = await this.select(table, { id: `${scope}:${ownerId}` });
    return optionsOf(scope, row, table === stats);
  }
  async patchStatsOptions(
    scope: OwnerScope,
    ownerId: string,
    changes: Partial<MetricOptions>,
  ): Promise<MetricOptions> {
    checkStatsOwner(scope, ownerId);
    const table = await this.statsTable();
    const data: Row = {};
    if (changes.public !== undefined) data.is_public = changes.public;
    if (changes.deviceTools !== undefined && scope === "user") {
      // A choice that cannot be kept is refused, not dropped.
      if (table !== stats) throw unavailable();
      data.record_device = changes.deviceTools;
    }
    if (!Object.keys(data).length) return this.getStatsOptions(scope, ownerId);
    const key = `${scope}:${ownerId}`;
    return await this.serial(`${stats.name}:${key}`, async () =>
      optionsOf(
        scope,
        await this.upsert(table, key, data, {
          scope,
          owner_id: ownerId,
          // A new row is private until its owner says otherwise.
          is_public: false,
          ...(table === stats ? { record_device: null } : {}),
          ...data,
        }),
        table === stats,
      ));
  }

  close() {}
}
