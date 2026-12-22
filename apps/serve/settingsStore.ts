import { HttpError } from "./http.ts";
import {
  type AudioVideoPatch,
  type AudioVideoSettings,
  mergeAudioVideoPatch,
  type PreferenceRecord,
  resolveAudioVideo,
  validateAudioVideoPatch,
  validDiscordId,
} from "../web/utils/core/audioVideo.ts";
import {
  type ChannelSettings,
  type GuildChannelChanges,
  type GuildChannelSettings,
  maxChannelOverrides,
  mergeChannelPatch,
  validateChannelPatch,
  validateGuildChannelChanges,
} from "../web/utils/core/channelSettings.ts";
import type { MetricOptions } from "../web/utils/core/metrics.ts";

export type OwnerScope = "user" | "guild";
export interface Block {
  scope: OwnerScope;
  id: string;
  reason: string;
  /** Milliseconds since the epoch. */
  createdAt: number;
}

/**
 * Everything the worker saves about accounts and servers. Routes and jobs use
 * only this interface, so where the data lives (the CMS, a local SQLite file,
 * later plain Postgres) is one adapter file and nothing else.
 *
 * Adapters reject with an HttpError: 400 for an invalid owner, 409 when a
 * save lost a race, 503 when storage cannot be reached.
 */
export interface SettingsStore {
  /** The saved look of one account or server. `revision` is null while nothing is saved. */
  getPreference(scope: OwnerScope, ownerId: string): Promise<PreferenceRecord>;
  /**
   * Replaces the saved look, but only while `expected` is still the stored
   * revision (null: nothing saved yet). Empty values remove the record.
   * Rejects with 409 when someone else saved first.
   */
  putPreference(
    scope: OwnerScope,
    ownerId: string,
    values: Partial<AudioVideoSettings>,
    expected: string | null,
  ): Promise<PreferenceRecord>;

  /** A server's default rules and its per-channel overrides. */
  getChannelRules(guildId: string): Promise<GuildChannelSettings>;
  /**
   * Merges changes channel by channel, so edits to different channels never
   * conflict. A setting set to null goes back to inheriting.
   */
  patchChannelRules(
    guildId: string,
    changes: GuildChannelChanges,
  ): Promise<GuildChannelSettings>;

  getBlock(scope: OwnerScope, id: string): Promise<Block | undefined>;
  /** Newest first, at most 1000. */
  listBlocks(): Promise<Block[]>;
  /** Blocks, or replaces the reason of an existing block and keeps its date. */
  putBlock(
    scope: OwnerScope,
    id: string,
    reason: string,
    createdAt: number,
  ): Promise<Block>;
  /** Answers whether there was a block to lift. */
  removeBlock(scope: OwnerScope, id: string): Promise<boolean>;

  /** Who may see an owner's usage totals. Defaults apply while nothing is saved. */
  getStatsOptions(scope: OwnerScope, ownerId: string): Promise<MetricOptions>;
  /** Changes only the options given. */
  patchStatsOptions(
    scope: OwnerScope,
    ownerId: string,
    changes: Partial<MetricOptions>,
  ): Promise<MetricOptions>;

  close(): void;
}

export const conflict = () =>
  new HttpError(409, "Settings changed elsewhere. Reload them before saving.");
export const unavailable = () =>
  new HttpError(503, "Saved settings are unavailable. Please try again later.");

function owner(message: string) {
  return (scope: unknown, id: unknown) => {
    if ((scope !== "user" && scope !== "guild") || !validDiscordId(id)) {
      throw new HttpError(400, message);
    }
  };
}
// Adapters call these first, so every backend refuses the same input.
export const checkLookOwner = owner("Invalid settings owner.");
export const checkStatsOwner = owner("Invalid stats owner.");
export const checkBlockSubject = owner("Choose a user or server ID.");
export function checkGuild(id: unknown) {
  if (!validDiscordId(id)) throw new HttpError(400, "Invalid server.");
}

// Look values and channel rules are small documents. Adapters keep them as
// JSON in a text column and validate them on the way in and out.
export const lookText = (values: unknown) =>
  JSON.stringify(validateAudioVideoPatch(values, false));
export const lookFrom = (text: string) =>
  validateAudioVideoPatch(JSON.parse(text), false) as Partial<
    AudioVideoSettings
  >;
export const rulesText = (values: unknown) =>
  JSON.stringify(validateChannelPatch(values, false));
export const rulesFrom = (text: string) =>
  validateChannelPatch(JSON.parse(text), false) as Partial<ChannelSettings>;

/** The look a patch leads to. Refuses a patch based on an older revision. */
export function nextLook(
  current: PreferenceRecord,
  patch: AudioVideoPatch,
  revision: string | null,
): Partial<AudioVideoSettings> {
  const changes = validateAudioVideoPatch(patch);
  if (revision !== current.revision) throw conflict();
  return mergeAudioVideoPatch(current.values, changes);
}
/**
 * Applies a patch on top of the saved look. The store compares the revision
 * again as it writes, so a save in between is refused there.
 */
export async function patchPreference(
  store: SettingsStore,
  scope: OwnerScope,
  ownerId: string,
  patch: AudioVideoPatch,
  revision: string | null,
): Promise<PreferenceRecord> {
  const current = await store.getPreference(scope, ownerId);
  return store.putPreference(
    scope,
    ownerId,
    nextLook(current, patch, revision),
    revision,
  );
}
export function resetPreference(
  store: SettingsStore,
  scope: OwnerScope,
  ownerId: string,
  revision: string | null,
): Promise<PreferenceRecord> {
  const clear = Object.fromEntries(
    Object.keys(resolveAudioVideo()).map((key) => [key, null]),
  );
  return patchPreference(store, scope, ownerId, clear, revision);
}
/** Built-in defaults, then the server's look, then the account's, then one-off options. */
export async function resolveLook(
  store: SettingsStore,
  userId: string,
  guildId?: string,
  overrides?: Partial<AudioVideoSettings>,
): Promise<AudioVideoSettings> {
  const chosen = validateAudioVideoPatch(overrides ?? {}, false) as Partial<
    AudioVideoSettings
  >;
  try {
    const [server, user] = await Promise.all([
      guildId ? store.getPreference("guild", guildId) : undefined,
      store.getPreference("user", userId),
    ]);
    return resolveAudioVideo(server?.values, user.values, chosen);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unavailable();
  }
}

/**
 * What a channel patch writes: the merged values of each touched channel,
 * keyed by channel ID with "" for the server default. Empty values mean the
 * row goes away. Throws before anything is written when the server would end
 * up with too many overrides.
 */
export function planChannelRules(
  current: GuildChannelSettings,
  input: GuildChannelChanges,
) {
  const changes = validateGuildChannelChanges(input);
  const rows = new Map<string, Partial<ChannelSettings>>();
  const next: GuildChannelSettings = {
    server: current.server,
    channels: { ...current.channels },
  };
  if (changes.server) {
    next.server = mergeChannelPatch(current.server, changes.server);
    rows.set("", next.server);
  }
  for (const [id, patch] of Object.entries(changes.channels ?? {})) {
    const values = mergeChannelPatch(current.channels[id] ?? {}, patch);
    rows.set(id, values);
    if (Object.keys(values).length) next.channels[id] = values;
    else delete next.channels[id];
  }
  if (Object.keys(next.channels).length > maxChannelOverrides) {
    throw new HttpError(
      409,
      "This server has too many channel overrides. Reset some channels first.",
    );
  }
  return { rows, next };
}

export const blockedMessage = {
  user:
    "Your account can no longer use MPEG-V because of a terms of service violation.",
  guild:
    "This server can no longer use MPEG-V because of a terms of service violation.",
} as const;
/**
 * Refuses work for blocked accounts and servers, checking the account first.
 * A store that cannot answer refuses too. The store is only opened when there
 * is someone to check.
 */
export async function assertAllowed(
  actor: { userId?: string; guildId?: string } | undefined,
  getStore: () => SettingsStore,
) {
  if (!actor) return;
  const store = getStore();
  const [user, server] = await Promise.all([
    actor.userId ? store.getBlock("user", actor.userId) : undefined,
    actor.guildId ? store.getBlock("guild", actor.guildId) : undefined,
  ]);
  if (user) throw new HttpError(403, blockedMessage.user);
  if (server) throw new HttpError(403, blockedMessage.guild);
}
export function addBlock(
  store: SettingsStore,
  scope: OwnerScope,
  id: string,
  reason: unknown,
  now = Date.now(),
): Promise<Block> {
  const text = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
  return store.putBlock(scope, id, text, now);
}
