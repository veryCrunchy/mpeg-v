import { isDeepStrictEqual } from "node:util";
import { resolve } from "node:path";
import {
  type ChannelSettingsPatch,
  maxChannelChanges,
} from "../../web/utils/core/channelSettings.ts";
import { settingsStore, storeConfig } from "../settings.ts";
import type { SettingsStore } from "../settingsStore.ts";
import {
  readSettingsFile,
  type SettingsDump,
  sqlitePath,
} from "../sqliteStore.ts";

/**
 * Copies a SQLite settings file into the configured settings store:
 *
 *   deno task settings:import [path/to/settings.sqlite] [--dry-run]
 *
 * Without a path it reads the file the SQLite store would use. The file is
 * opened read-only. A record is copied only when the target has nothing for
 * that owner or channel yet; where the target already holds something else it
 * is kept and listed. Running it twice therefore copies nothing the second
 * time, and running it late never overwrites newer choices.
 *
 * Stored choices to stop usage recording are not copied: that option is gone.
 */
export interface ImportCount {
  copied: number;
  /** The target already holds the same record. */
  same: number;
  /** The target holds something else, which was kept. */
  kept: number;
}
export interface ImportResult {
  looks: ImportCount;
  channelRules: ImportCount;
  blocks: ImportCount;
  sharing: ImportCount;
  /** Choices about recording tools run on the account's own device. */
  deviceChoices: ImportCount;
  retiredOptOuts: number;
}

export async function importSettings(
  dump: SettingsDump,
  store: SettingsStore,
  options: { dryRun?: boolean; log?: (line: string) => void } = {},
): Promise<ImportResult> {
  const log = options.log ?? console.log, dry = Boolean(options.dryRun);
  const count = (): ImportCount => ({ copied: 0, same: 0, kept: 0 });
  const result: ImportResult = {
    looks: count(),
    channelRules: count(),
    blocks: count(),
    sharing: count(),
    deviceChoices: count(),
    retiredOptOuts: dump.retiredOptOuts,
  };
  const copied = dry ? "would copy" : "copied";

  for (const item of dump.preferences) {
    const name = `look of ${item.scope} ${item.ownerId}`;
    const current = await store.getPreference(item.scope, item.ownerId);
    if (current.revision === null) {
      if (!Object.keys(item.values).length) continue;
      if (!dry) {
        await store.putPreference(item.scope, item.ownerId, item.values, null);
      }
      result.looks.copied++;
      log(`${copied} ${name}`);
    } else if (isDeepStrictEqual(current.values, item.values)) {
      result.looks.same++;
    } else {
      result.looks.kept++;
      log(`kept the target's ${name}, which differs`);
    }
  }

  const guilds = new Map<string, SettingsDump["channels"]>();
  for (const row of dump.channels) {
    guilds.set(row.guildId, [...guilds.get(row.guildId) ?? [], row]);
  }
  for (const [guildId, rows] of guilds) {
    const target = await store.getChannelRules(guildId);
    const missing: SettingsDump["channels"] = [], names: string[] = [];
    for (const row of rows) {
      const name = row.channelId
        ? `rules of channel ${row.channelId} in server ${guildId}`
        : `default rules of server ${guildId}`;
      const current = row.channelId
        ? target.channels[row.channelId]
        : target.server;
      if (!current || !Object.keys(current).length) {
        missing.push(row);
        names.push(name);
      } else if (isDeepStrictEqual(current, row.values)) {
        result.channelRules.same++;
      } else {
        result.channelRules.kept++;
        log(`kept the target's ${name}, which differ`);
      }
    }
    // One request may change a limited number of channels.
    for (
      let start = 0;
      !dry && start < missing.length;
      start += maxChannelChanges
    ) {
      const changes: {
        server?: ChannelSettingsPatch;
        channels: Record<string, ChannelSettingsPatch>;
      } = { channels: {} };
      for (const row of missing.slice(start, start + maxChannelChanges)) {
        if (row.channelId) changes.channels[row.channelId] = row.values;
        else changes.server = row.values;
      }
      await store.patchChannelRules(guildId, changes);
    }
    result.channelRules.copied += names.length;
    for (const name of names) log(`${copied} ${name}`);
  }

  for (const block of dump.blocks) {
    const name = `block of ${block.scope} ${block.id}`;
    if (await store.getBlock(block.scope, block.id)) {
      result.blocks.same++;
      continue;
    }
    if (!dry) {
      await store.putBlock(
        block.scope,
        block.id,
        block.reason,
        block.createdAt,
      );
    }
    result.blocks.copied++;
    log(`${copied} ${name}`);
  }

  for (const owner of dump.sharing) {
    if ((await store.getStatsOptions(owner.scope, owner.ownerId)).public) {
      result.sharing.same++;
      continue;
    }
    if (!dry) {
      await store.patchStatsOptions(owner.scope, owner.ownerId, {
        public: true,
      });
    }
    result.sharing.copied++;
    log(`${copied} shared stats of ${owner.scope} ${owner.ownerId}`);
  }

  for (const choice of dump.deviceChoices) {
    const current = await store.getStatsOptions("user", choice.ownerId);
    if (current.deviceTools === choice.on) {
      result.deviceChoices.same++;
      continue;
    }
    if (!dry) {
      await store.patchStatsOptions("user", choice.ownerId, {
        deviceTools: choice.on,
      });
    }
    result.deviceChoices.copied++;
    log(`${copied} device tools choice of user ${choice.ownerId}`);
  }

  const line = (label: string, item: ImportCount) =>
    log(
      `${label}: ${item.copied} ${copied}, ${item.same} already in the target, ${item.kept} kept as the target has them`,
    );
  line("Looks", result.looks);
  line("Channel rules", result.channelRules);
  line("Blocks", result.blocks);
  line("Shared stats", result.sharing);
  line("Device tools choices", result.deviceChoices);
  if (result.retiredOptOuts) {
    log(
      `${result.retiredOptOuts} stored choice(s) to stop usage recording were not copied: recording can no longer be turned off.`,
    );
  }
  if (dry) log("Dry run, nothing was changed.");
  return result;
}

if (import.meta.main) {
  const paths = Deno.args.filter((arg) => !arg.startsWith("--"));
  const flags = Deno.args.filter((arg) => arg.startsWith("--"));
  try {
    if (paths.length > 1 || flags.some((flag) => flag !== "--dry-run")) {
      throw new Error(
        "Usage: deno task settings:import [path/to/settings.sqlite] [--dry-run]",
      );
    }
    const config = storeConfig(), source = resolve(paths[0] ?? sqlitePath());
    if (config.kind === "sqlite" && resolve(sqlitePath()) === source) {
      throw new Error(
        "The configured store is this same SQLite file. Set API and CMS_TOKEN (or SETTINGS_STORE=cms) to import into the CMS.",
      );
    }
    const dump = readSettingsFile(source);
    console.log(`Reading ${source}`);
    console.log(
      `Writing to the ${config.kind === "cms" ? "CMS" : "SQLite file"} at ${
        config.kind === "cms" ? Deno.env.get("API") : sqlitePath()
      }`,
    );
    const store = settingsStore();
    try {
      await importSettings(dump, store, {
        dryRun: flags.includes("--dry-run"),
      });
    } finally {
      store.close();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Import failed.");
    Deno.exitCode = 1;
  }
}
