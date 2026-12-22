import { DatabaseSync } from "node:sqlite";
import { closeSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AudioVideoPatch,
  type AudioVideoSettings,
  type PreferenceRecord,
  resolveAudioVideo,
  validateAudioVideoPatch,
} from "../web/utils/core/audioVideo.ts";
import type {
  ChannelSettings,
  GuildChannelChanges,
  GuildChannelSettings,
} from "../web/utils/core/channelSettings.ts";
import {
  defaultOptionsFor,
  type MetricOptions,
  validateMetricOptions,
} from "../web/utils/core/metrics.ts";
import { HttpError } from "./http.ts";
import {
  type Block,
  checkBlockSubject,
  checkGuild,
  checkLookOwner,
  checkStatsOwner,
  conflict,
  lookFrom,
  lookText,
  nextLook,
  type OwnerScope,
  planChannelRules,
  rulesFrom,
  rulesText,
  type SettingsStore,
  unavailable,
} from "./settingsStore.ts";

export const SCHEMA_VERSION = 2;

/** Where the worker keeps its file unless SETTINGS_DATABASE says otherwise. */
export function sqlitePath() {
  return Deno.env.get("SETTINGS_DATABASE") ||
    fileURLToPath(new URL(".data/settings.sqlite", import.meta.url));
}

/**
 * Settings in a local SQLite file: local runs, tests and single-host installs.
 *
 * SQLite answers in-process, so the work itself is synchronous. The methods
 * of the store interface, at the end, only wrap it in promises.
 */
export class SqliteSettingsStore implements SettingsStore {
  readonly database: DatabaseSync;
  private closed = false;
  constructor(path: string) {
    const [major, minor, patch] = Deno.version.deno.split(".").map(Number);
    if (major < 2 || major === 2 && (minor < 7 || minor === 7 && patch < 7)) {
      throw new Error("Saved settings require Deno 2.7.7 or newer.");
    }
    if (path !== ":memory:") {
      mkdirSync(dirname(resolve(path)), { recursive: true, mode: 0o700 });
      if (!existsSync(path)) {
        try {
          closeSync(openSync(path, "wx", 0o600));
        } catch (error) {
          if (!existsSync(path)) throw error;
        }
      }
    }
    this.database = new DatabaseSync(path);
    try {
      const version = (this.database.prepare("PRAGMA user_version").get() as {
        user_version: number;
      }).user_version;
      if (
        !Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION
      ) {
        throw new Error("Unsupported preference database version.");
      }
      this.database.exec(
        "PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
      );
      this.transaction(() => {
        this.database.exec(`CREATE TABLE IF NOT EXISTS preferences (
          scope TEXT NOT NULL CHECK(scope IN ('user','guild')),
          owner_id TEXT NOT NULL,
          settings TEXT NOT NULL CHECK(json_valid(settings)),
          revision TEXT NOT NULL,
          PRIMARY KEY(scope, owner_id)
        ) STRICT;
        -- channel_id '' holds the server default; other rows override one channel.
        CREATE TABLE IF NOT EXISTS channel_settings (
          guild_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          settings TEXT NOT NULL CHECK(json_valid(settings)),
          PRIMARY KEY(guild_id, channel_id)
        ) STRICT, WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS blocks (
          scope TEXT NOT NULL CHECK(scope IN ('user','guild')),
          subject_id TEXT NOT NULL,
          reason TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY(scope, subject_id)
        ) STRICT, WITHOUT ROWID;
        -- Usage records live in the CMS; this holds what owners chose about them.
        -- recording is no longer read or written: what the server does is
        -- always recorded. The column stays so files written by older builds
        -- open unchanged. device is the account's choice to record tools run
        -- on its own device; NULL means not chosen.
        CREATE TABLE IF NOT EXISTS metrics_options (
          scope TEXT NOT NULL CHECK(scope IN ('user','guild')),
          owner_id TEXT NOT NULL,
          public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
          recording INTEGER NOT NULL DEFAULT 1 CHECK(recording IN (0,1)),
          device INTEGER CHECK(device IN (0,1)),
          PRIMARY KEY(scope, owner_id)
        ) STRICT, WITHOUT ROWID;
        PRAGMA user_version=${SCHEMA_VERSION};`);
        // Files made before the device column existed gain it here. Older
        // builds never name it, so they still open the file.
        const columns = this.database.prepare(
          "SELECT name FROM pragma_table_info('metrics_options')",
        ).all() as { name: string }[];
        if (!columns.some((column) => column.name === "device")) {
          this.database.exec(
            "ALTER TABLE metrics_options ADD COLUMN device INTEGER CHECK(device IN (0,1))",
          );
        }
      });
    } catch (error) {
      this.database.close();
      throw error;
    }
  }
  transaction<T>(work: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const value = work();
      this.database.exec("COMMIT");
      return value;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  get(scope: OwnerScope, id: string): PreferenceRecord {
    checkLookOwner(scope, id);
    const row = this.database.prepare(
      "SELECT settings, revision FROM preferences WHERE scope=? AND owner_id=?",
    ).get(scope, id) as { settings: string; revision: string } | undefined;
    return row
      ? { values: lookFrom(row.settings), revision: row.revision }
      : { values: {}, revision: null };
  }
  put(
    scope: OwnerScope,
    id: string,
    values: Partial<AudioVideoSettings>,
    expected: string | null,
  ): PreferenceRecord {
    checkLookOwner(scope, id);
    const settings = lookText(values);
    // The transaction makes the revision check and the write one step.
    return this.transaction(() => {
      if (this.get(scope, id).revision !== expected) throw conflict();
      if (settings === "{}") {
        this.database.prepare(
          "DELETE FROM preferences WHERE scope=? AND owner_id=?",
        ).run(scope, id);
        return { values: {}, revision: null };
      }
      const revision = crypto.randomUUID();
      this.database.prepare(
        "INSERT INTO preferences(scope,owner_id,settings,revision) VALUES(?,?,?,?) ON CONFLICT(scope,owner_id) DO UPDATE SET settings=excluded.settings,revision=excluded.revision",
      ).run(scope, id, settings, revision);
      return { values: lookFrom(settings), revision };
    });
  }
  // patch and resolve are synchronous shortcuts for code that drives SQLite
  // directly, which today is the bot's tests. The worker itself goes through
  // patchPreference and resolveLook in settingsStore.ts.
  patch(
    scope: OwnerScope,
    id: string,
    patch: AudioVideoPatch,
    revision: string | null,
  ): PreferenceRecord {
    return this.put(
      scope,
      id,
      nextLook(this.get(scope, id), patch, revision),
      revision,
    );
  }
  resolve(
    userId: string,
    guildId?: string,
    overrides?: Partial<AudioVideoSettings>,
  ): AudioVideoSettings {
    const chosen = validateAudioVideoPatch(overrides ?? {}, false) as Partial<
      AudioVideoSettings
    >;
    try {
      return resolveAudioVideo(
        guildId ? this.get("guild", guildId).values : undefined,
        this.get("user", userId).values,
        chosen,
      );
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw unavailable();
    }
  }

  channelRules(guildId: string): GuildChannelSettings {
    checkGuild(guildId);
    const rows = this.database.prepare(
      "SELECT channel_id, settings FROM channel_settings WHERE guild_id=?",
    ).all(guildId) as { channel_id: string; settings: string }[];
    const result: GuildChannelSettings = { server: {}, channels: {} };
    for (const row of rows) {
      const values = rulesFrom(row.settings);
      if (row.channel_id === "") result.server = values;
      else result.channels[row.channel_id] = values;
    }
    return result;
  }
  patchChannels(
    guildId: string,
    changes: GuildChannelChanges,
  ): GuildChannelSettings {
    checkGuild(guildId);
    return this.transaction(() => {
      const plan = planChannelRules(this.channelRules(guildId), changes);
      for (const [channelId, values] of plan.rows) {
        const settings = rulesText(values);
        if (settings === "{}") {
          this.database.prepare(
            "DELETE FROM channel_settings WHERE guild_id=? AND channel_id=?",
          ).run(guildId, channelId);
        } else {
          this.database.prepare(
            "INSERT INTO channel_settings(guild_id,channel_id,settings) VALUES(?,?,?) ON CONFLICT(guild_id,channel_id) DO UPDATE SET settings=excluded.settings",
          ).run(guildId, channelId, settings);
        }
      }
      return plan.next;
    });
  }

  block(scope: OwnerScope, id: string): Block | undefined {
    checkBlockSubject(scope, id);
    const row = this.database.prepare(
      "SELECT reason, created_at FROM blocks WHERE scope=? AND subject_id=?",
    ).get(scope, id) as { reason: string; created_at: number } | undefined;
    return row && { scope, id, reason: row.reason, createdAt: row.created_at };
  }
  blocks(): Block[] {
    return (this.database.prepare(
      "SELECT scope, subject_id, reason, created_at FROM blocks ORDER BY created_at DESC LIMIT 1000",
    ).all() as {
      scope: OwnerScope;
      subject_id: string;
      reason: string;
      created_at: number;
    }[]).map((row) => ({
      scope: row.scope,
      id: row.subject_id,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }
  addBlock(
    scope: OwnerScope,
    id: string,
    reason: string,
    createdAt: number,
  ): Block {
    checkBlockSubject(scope, id);
    this.database.prepare(
      "INSERT INTO blocks(scope,subject_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT(scope,subject_id) DO UPDATE SET reason=excluded.reason",
    ).run(scope, id, reason, createdAt);
    return this.block(scope, id)!;
  }
  dropBlock(scope: OwnerScope, id: string): boolean {
    checkBlockSubject(scope, id);
    return Number(
      this.database.prepare(
        "DELETE FROM blocks WHERE scope=? AND subject_id=?",
      ).run(scope, id).changes,
    ) > 0;
  }

  statsOptions(scope: OwnerScope, id: string): MetricOptions {
    checkStatsOwner(scope, id);
    const row = this.database.prepare(
      "SELECT public, device FROM metrics_options WHERE scope=? AND owner_id=?",
    ).get(scope, id) as { public: number; device: number | null } | undefined;
    const standard = defaultOptionsFor(scope);
    return {
      public: row ? row.public === 1 : standard.public,
      deviceTools: scope === "user" && row && row.device !== null
        ? row.device === 1
        : standard.deviceTools,
    };
  }
  patchStats(
    scope: OwnerScope,
    id: string,
    changes: Partial<MetricOptions>,
  ): MetricOptions {
    checkStatsOwner(scope, id);
    return this.transaction(() => {
      const next = { ...this.statsOptions(scope, id), ...changes };
      if (scope !== "user") next.deviceTools = false;
      // The device choice is kept as chosen, even where it equals today's
      // default, so changing the default later does not change it.
      const stored = this.database.prepare(
        "SELECT device FROM metrics_options WHERE scope=? AND owner_id=?",
      ).get(scope, id) as { device: number | null } | undefined;
      const device = scope === "user" && changes.deviceTools !== undefined
        ? Number(changes.deviceTools)
        : stored?.device ?? null;
      if (!next.public && device === null) {
        this.database.prepare(
          "DELETE FROM metrics_options WHERE scope=? AND owner_id=?",
        ).run(scope, id);
      } else {
        this.database.prepare(
          "INSERT INTO metrics_options(scope,owner_id,public,device) VALUES(?,?,?,?) ON CONFLICT(scope,owner_id) DO UPDATE SET public=excluded.public, device=excluded.device",
        ).run(scope, id, Number(next.public), device);
      }
      return next;
    });
  }

  close() {
    if (!this.closed) {
      this.database.close();
      this.closed = true;
    }
  }

  // The store interface.
  getPreference(scope: OwnerScope, ownerId: string) {
    return soon(() => this.get(scope, ownerId));
  }
  putPreference(
    scope: OwnerScope,
    ownerId: string,
    values: Partial<AudioVideoSettings>,
    expected: string | null,
  ) {
    return soon(() => this.put(scope, ownerId, values, expected));
  }
  getChannelRules(guildId: string) {
    return soon(() => this.channelRules(guildId));
  }
  patchChannelRules(guildId: string, changes: GuildChannelChanges) {
    return soon(() => this.patchChannels(guildId, changes));
  }
  getBlock(scope: OwnerScope, id: string) {
    return soon(() => this.block(scope, id));
  }
  listBlocks() {
    return soon(() => this.blocks());
  }
  putBlock(scope: OwnerScope, id: string, reason: string, createdAt: number) {
    return soon(() => this.addBlock(scope, id, reason, createdAt));
  }
  removeBlock(scope: OwnerScope, id: string) {
    return soon(() => this.dropBlock(scope, id));
  }
  getStatsOptions(scope: OwnerScope, ownerId: string) {
    return soon(() => this.statsOptions(scope, ownerId));
  }
  patchStatsOptions(
    scope: OwnerScope,
    ownerId: string,
    changes: Partial<MetricOptions>,
  ) {
    return soon(() => this.patchStats(scope, ownerId, changes));
  }
}
/** A promise for synchronous work: a thrown error becomes a rejection. */
function soon<T>(work: () => T): Promise<T> {
  return new Promise((resolve) => resolve(work()));
}

// Synchronous views of one part of the SQLite adapter. The bot's tests read
// what the worker saved through them; nothing in the worker does.
export class ChannelSettingsStore {
  constructor(private store: SqliteSettingsStore) {}
  get(guildId: string): GuildChannelSettings {
    return this.store.channelRules(guildId);
  }
  patch(guildId: string, changes: GuildChannelChanges): GuildChannelSettings {
    return this.store.patchChannels(guildId, changes);
  }
}
export class MetricOptionsStore {
  constructor(private store: SqliteSettingsStore) {}
  get(scope: OwnerScope, id: string): MetricOptions {
    return this.store.statsOptions(scope, id);
  }
  patch(scope: OwnerScope, id: string, input: unknown): MetricOptions {
    return this.store.patchStats(
      scope,
      id,
      validateMetricOptions(input, scope),
    );
  }
}

/** Every record of a settings file, as the import script copies them. */
export interface SettingsDump {
  preferences: {
    scope: OwnerScope;
    ownerId: string;
    values: Partial<AudioVideoSettings>;
  }[];
  /** `channelId` is null for the server default. */
  channels: {
    guildId: string;
    channelId: string | null;
    values: Partial<ChannelSettings>;
  }[];
  blocks: Block[];
  /** Owners who share their totals. */
  sharing: { scope: OwnerScope; ownerId: string }[];
  /** Accounts that chose whether tools run on their own device are recorded. */
  deviceChoices: { ownerId: string; on: boolean }[];
  /** Stored choices to stop recording. They no longer apply and are not copied. */
  retiredOptOuts: number;
}
/**
 * Reads a settings file without changing it: read-only, no schema upgrade.
 * Tables an older file does not have yet count as empty.
 */
export function readSettingsFile(path: string): SettingsDump {
  if (!existsSync(path)) throw new Error(`No settings file at ${path}.`);
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const tables = new Set(
      (database.prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as { name: string }[]).map((row) => row.name),
    );
    const all = <T>(table: string, sql: string) =>
      tables.has(table) ? database.prepare(sql).all() as T[] : [];
    // A file from before the device column existed has no choices to read.
    const device = tables.has("metrics_options") &&
        (database.prepare(
          "SELECT name FROM pragma_table_info('metrics_options')",
        ).all() as { name: string }[]).some((column) =>
          column.name === "device"
        )
      ? "device"
      : "NULL AS device";
    const options = all<
      {
        scope: OwnerScope;
        owner_id: string;
        public: number;
        recording: number;
        device: number | null;
      }
    >(
      "metrics_options",
      `SELECT scope, owner_id, public, recording, ${device} FROM metrics_options ORDER BY scope, owner_id`,
    );
    return {
      preferences: all<
        { scope: OwnerScope; owner_id: string; settings: string }
      >(
        "preferences",
        "SELECT scope, owner_id, settings FROM preferences ORDER BY scope, owner_id",
      ).map((row) => ({
        scope: row.scope,
        ownerId: row.owner_id,
        values: lookFrom(row.settings),
      })),
      channels: all<{ guild_id: string; channel_id: string; settings: string }>(
        "channel_settings",
        "SELECT guild_id, channel_id, settings FROM channel_settings ORDER BY guild_id, channel_id",
      ).map((row) => ({
        guildId: row.guild_id,
        channelId: row.channel_id || null,
        values: rulesFrom(row.settings),
      })),
      blocks: all<
        {
          scope: OwnerScope;
          subject_id: string;
          reason: string;
          created_at: number;
        }
      >(
        "blocks",
        "SELECT scope, subject_id, reason, created_at FROM blocks ORDER BY created_at, scope, subject_id",
      ).map((row) => ({
        scope: row.scope,
        id: row.subject_id,
        reason: row.reason,
        createdAt: row.created_at,
      })),
      sharing: options.filter((row) => row.public === 1).map((row) => ({
        scope: row.scope,
        ownerId: row.owner_id,
      })),
      deviceChoices: options.filter((row) =>
        row.scope === "user" && row.device !== null
      ).map((row) => ({ ownerId: row.owner_id, on: row.device === 1 })),
      retiredOptOuts: options.filter((row) => row.recording === 0).length,
    };
  } finally {
    database.close();
  }
}
