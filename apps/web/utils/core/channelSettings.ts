import { validDiscordId } from "./audioVideo.ts";

/** Settings a server can set as its default and override for individual channels. */
export interface ChannelSettings {
  /** Convert audio attachments posted in the channel without a command. */
  autoConvert: boolean;
}
export type ChannelSettingsPatch = {
  [K in keyof ChannelSettings]?: ChannelSettings[K] | null;
};
export interface GuildChannelSettings {
  server: Partial<ChannelSettings>;
  channels: Record<string, Partial<ChannelSettings>>;
}
export interface GuildChannelChanges {
  server?: ChannelSettingsPatch;
  channels?: Record<string, ChannelSettingsPatch>;
}
export const defaultChannelSettings: Readonly<ChannelSettings> = Object.freeze({
  autoConvert: true,
});
/** Channel overrides one server may store, and channels one request may change. */
export const maxChannelOverrides = 500;
export const maxChannelChanges = 100;

export function validateChannelPatch(
  value: unknown,
  allowNull = true,
): ChannelSettingsPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid channel settings.");
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaultChannelSettings, key)) {
      throw new Error("Unknown channel setting.");
    }
    if (item === null && allowNull) result[key] = null;
    else if (typeof item === "boolean") result[key] = item;
    else throw new Error(`Choose on or off for ${key}.`);
  }
  return result as ChannelSettingsPatch;
}
export function validateGuildChannelChanges(
  value: unknown,
): GuildChannelChanges {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid channel settings.");
  }
  const result: GuildChannelChanges = {};
  for (const [key, item] of Object.entries(value)) {
    if (key === "server") result.server = validateChannelPatch(item);
    else if (key === "channels") {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error("Invalid channel settings.");
      }
      const entries = Object.entries(item);
      if (entries.length > maxChannelChanges) {
        throw new Error(
          `Change at most ${maxChannelChanges} channels at a time.`,
        );
      }
      const channels: Record<string, ChannelSettingsPatch> = {};
      for (const [id, patch] of entries) {
        if (!validDiscordId(id)) throw new Error("Invalid channel.");
        channels[id] = validateChannelPatch(patch);
      }
      result.channels = channels;
    } else throw new Error("Unknown channel setting.");
  }
  return result;
}
export function mergeChannelPatch(
  current: Partial<ChannelSettings>,
  patch: ChannelSettingsPatch,
): Partial<ChannelSettings> {
  const next = { ...current };
  for (const [key, value] of Object.entries(validateChannelPatch(patch))) {
    if (value === null) delete next[key as keyof ChannelSettings];
    else Object.assign(next, { [key]: value });
  }
  return next;
}
/**
 * `channelIds` runs from the most specific channel outwards, such as a thread
 * followed by its parent. The first saved value wins, then the server default.
 */
export function resolveChannelSettings(
  settings: GuildChannelSettings | undefined,
  channelIds: readonly (string | null | undefined)[] = [],
): ChannelSettings {
  const layers = [
    settings?.server,
    ...[...channelIds].reverse().map((id) =>
      id ? settings?.channels[id] : undefined
    ),
  ];
  return Object.assign(
    {},
    defaultChannelSettings,
    ...layers.map((layer) => validateChannelPatch(layer ?? {}, false)),
  );
}
