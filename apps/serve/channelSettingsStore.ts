import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  type ChannelSettings,
  type GuildChannelChanges,
  type GuildChannelSettings,
  maxChannelOverrides,
  mergeChannelPatch,
  validateChannelPatch,
  validateGuildChannelChanges,
} from "../web/utils/core/channelSettings.ts";
import { HttpError } from "./http.ts";
import type { PreferencesStore } from "./preferencesStore.ts";

/** Server defaults and per-channel overrides, one row each so edits to different channels never conflict. */
export class ChannelSettingsStore {
  constructor(private store: PreferencesStore) {}
  private check(guildId: string) {
    if (!validDiscordId(guildId)) throw new HttpError(400, "Invalid server.");
  }
  get(guildId: string): GuildChannelSettings {
    this.check(guildId);
    const rows = this.store.database.prepare(
      "SELECT channel_id, settings FROM channel_settings WHERE guild_id=?",
    ).all(guildId) as { channel_id: string; settings: string }[];
    const result: GuildChannelSettings = { server: {}, channels: {} };
    for (const row of rows) {
      const values = validateChannelPatch(
        JSON.parse(row.settings),
        false,
      ) as Partial<ChannelSettings>;
      if (row.channel_id === "") result.server = values;
      else result.channels[row.channel_id] = values;
    }
    return result;
  }
  patch(guildId: string, input: GuildChannelChanges): GuildChannelSettings {
    this.check(guildId);
    const changes = validateGuildChannelChanges(input);
    return this.store.transaction(() => {
      const current = this.get(guildId);
      const write = (channelId: string, values: Partial<ChannelSettings>) => {
        if (!Object.keys(values).length) {
          this.store.database.prepare(
            "DELETE FROM channel_settings WHERE guild_id=? AND channel_id=?",
          ).run(guildId, channelId);
        } else {
          this.store.database.prepare(
            "INSERT INTO channel_settings(guild_id,channel_id,settings) VALUES(?,?,?) ON CONFLICT(guild_id,channel_id) DO UPDATE SET settings=excluded.settings",
          ).run(guildId, channelId, JSON.stringify(values));
        }
      };
      if (changes.server) {
        write("", mergeChannelPatch(current.server, changes.server));
      }
      for (const [id, patch] of Object.entries(changes.channels ?? {})) {
        write(id, mergeChannelPatch(current.channels[id] ?? {}, patch));
      }
      const next = this.get(guildId);
      if (Object.keys(next.channels).length > maxChannelOverrides) {
        throw new HttpError(
          409,
          "This server has too many channel overrides. Reset some channels first.",
        );
      }
      return next;
    });
  }
}
