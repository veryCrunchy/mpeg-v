import { createError } from "h3";
import { isUtf8 } from "node:buffer";
import { validDiscordId } from "../../utils/core/audioVideo";
import { uniqueNames } from "../../utils/core/tools";
import { serviceJson } from "./service";

export const Permission = {
  ADMINISTRATOR: 1n << 3n,
  VIEW_CHANNEL: 1n << 10n,
  SEND_MESSAGES: 1n << 11n,
  ATTACH_FILES: 1n << 15n,
  READ_MESSAGE_HISTORY: 1n << 16n,
  MANAGE_THREADS: 1n << 34n,
  SEND_MESSAGES_IN_THREADS: 1n << 38n,
} as const;
const EVERYTHING = (1n << 64n) - 1n;

export interface Overwrite {
  id: string;
  allow?: unknown;
  deny?: unknown;
}
const bits = (value: unknown) =>
  typeof value === "string" && /^\d{1,30}$/.test(value) ? BigInt(value) : 0n;

/**
 * A member's permissions in one channel, by Discord's documented order: the
 * roles they hold, then the channel's overwrites for @everyone, for their
 * roles (denials first) and for the member. For a thread, pass the parent
 * channel's overwrites.
 */
export function channelPermissions(input: {
  guildId: string;
  userId: string;
  ownerId: string;
  /** Every role in the server; @everyone has the server's own ID. */
  roles: { id: string; permissions?: unknown }[];
  memberRoles: string[];
  overwrites: Overwrite[];
  /** A timed-out member can only look. */
  timedOut?: boolean;
}): bigint {
  const held = new Set(input.memberRoles);
  held.add(input.guildId);
  let permissions = 0n;
  for (const role of input.roles) {
    if (held.has(role.id)) permissions |= bits(role.permissions);
  }
  // The owner and administrators skip overwrites and time-outs alike.
  if (
    input.userId === input.ownerId ||
    (permissions & Permission.ADMINISTRATOR) !== 0n
  ) return EVERYTHING;
  const everyone = input.overwrites.find((item) => item.id === input.guildId);
  if (everyone) {
    permissions = permissions & ~bits(everyone.deny) | bits(everyone.allow);
  }
  let allow = 0n, deny = 0n;
  for (const item of input.overwrites) {
    if (item.id !== input.guildId && held.has(item.id)) {
      allow |= bits(item.allow);
      deny |= bits(item.deny);
    }
  }
  permissions = permissions & ~deny | allow;
  const own = input.overwrites.find((item) => item.id === input.userId);
  if (own) permissions = permissions & ~bits(own.deny) | bits(own.allow);
  return input.timedOut
    ? permissions & (Permission.VIEW_CHANNEL | Permission.READ_MESSAGE_HISTORY)
    : permissions;
}

/** Whether these permissions allow posting a file in a channel or a thread. */
export function canPostFiles(
  permissions: bigint,
  place: { thread?: boolean; locked?: boolean } = {},
) {
  const has = (bit: bigint) => (permissions & bit) !== 0n;
  // Send Messages does not carry into threads; they have their own permission.
  const send = place.thread
    ? Permission.SEND_MESSAGES_IN_THREADS
    : Permission.SEND_MESSAGES;
  return has(Permission.VIEW_CHANNEL) && has(send) &&
    has(Permission.ATTACH_FILES) &&
    (!place.locked || has(Permission.MANAGE_THREADS));
}

const at = (bytes: Uint8Array, from: number, text: string) => {
  for (let index = 0; index < text.length; index++) {
    if (bytes[from + index] !== text.charCodeAt(index)) return false;
  }
  return true;
};
const plainText = (bytes: Uint8Array) => {
  for (const byte of bytes) {
    if ((byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) || byte === 127) {
      return false;
    }
  }
  return isUtf8(bytes);
};
const text = "text/plain; charset=utf-8";
/**
 * The kinds of file the toolbox produces, recognised by their first bytes,
 * each with the extensions it may keep. The first extension is used when the
 * requested name has a different one.
 */
const kinds: [(bytes: Uint8Array) => boolean, Record<string, string>][] = [
  [(b) => at(b, 0, "\x89PNG\r\n\x1a\n"), { png: "image/png" }],
  [
    (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
    { jpg: "image/jpeg", jpeg: "image/jpeg" },
  ],
  [(b) => at(b, 0, "GIF87a") || at(b, 0, "GIF89a"), { gif: "image/gif" }],
  [(b) => at(b, 0, "RIFF") && at(b, 8, "WEBP"), { webp: "image/webp" }],
  [(b) => at(b, 0, "RIFF") && at(b, 8, "WAVE"), { wav: "audio/wav" }],
  [
    (b) => at(b, 4, "ftyp") && (at(b, 8, "avif") || at(b, 8, "avis")),
    { avif: "image/avif" },
  ],
  [
    (b) => b.length >= 12 && at(b, 4, "ftyp"),
    {
      mp4: "video/mp4",
      m4v: "video/mp4",
      m4a: "audio/mp4",
      mov: "video/quicktime",
    },
  ],
  [
    (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
    { webm: "video/webm", mkv: "video/x-matroska" },
  ],
  [
    (b) => at(b, 0, "OggS"),
    { ogg: "audio/ogg", opus: "audio/ogg", oga: "audio/ogg" },
  ],
  [(b) => at(b, 0, "fLaC"), { flac: "audio/flac" }],
  [(b) => at(b, 0, "%PDF-"), { pdf: "application/pdf" }],
  [
    (b) => at(b, 0, "PK\x03\x04") || at(b, 0, "PK\x05\x06"),
    { zip: "application/zip" },
  ],
  [
    (b) => b[0] === 0x1f && b[1] === 0x8b && b[2] === 8,
    { gz: "application/gzip", gzip: "application/gzip", tgz: "application/gzip" },
  ],
  [
    (b) =>
      b.length >= 26 && at(b, 0, "BM") && at(b, 6, "\0\0\0\0") &&
      [12, 40, 52, 56, 108, 124].includes(b[14]!) && at(b, 15, "\0\0\0"),
    { bmp: "image/bmp" },
  ],
  [
    // An ID3 tag, or the start of an MPEG layer III frame.
    (b) =>
      at(b, 0, "ID3") ||
      (b[0] === 0xff && (b[1]! & 0xe6) === 0xe2 && (b[2]! & 0xf0) !== 0xf0 &&
        (b[2]! & 0x0c) !== 0x0c),
    { mp3: "audio/mpeg" },
  ],
  [(b) => b[0] === 0xff && (b[1]! & 0xf6) === 0xf0, { aac: "audio/aac" }],
  [
    plainText,
    {
      txt: text,
      json: text,
      csv: text,
      tsv: text,
      md: text,
      // A board saved from a shared room.
      mvboard: "application/json",
      log: text,
      srt: text,
      vtt: text,
    },
  ],
];
// Marks that reorder text on screen can make a name read as another type.
const reordering = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Decides the content type from the bytes and makes the requested name safe
 * to post. The extension always agrees with what the file really is.
 * Returns nothing for a file the toolbox would not produce.
 */
export function describeFile(
  bytes: Uint8Array,
  requested: unknown,
): { name: string; type: string } | undefined {
  const types = kinds.find(([matches]) => matches(bytes))?.[1];
  if (!types) return;
  const safe = uniqueNames([
    typeof requested === "string" ? requested.replace(reordering, "") : "",
  ])[0]!;
  const dot = safe.lastIndexOf(".");
  const extension = dot > 0 ? safe.slice(dot + 1).toLowerCase() : "";
  if (Object.hasOwn(types, extension)) {
    return { name: safe, type: types[extension]! };
  }
  const usual = Object.keys(types)[0]!;
  const stem = /^[a-z\d]{1,10}$/.test(extension) ? safe.slice(0, dot) : safe;
  return { name: `${stem}.${usual}`, type: types[usual]! };
}

/** Why a file cannot be posted here, when the share dialog is the way out. */
export type FallbackReason =
  | "unavailable"
  | "no_instance"
  | "dm"
  | "bot_missing"
  | "bot_permission"
  | "unsupported_channel";
// 409 with a reason tells the browser to offer Discord's share dialog instead.
const fallback = (reason: FallbackReason, statusMessage: string) =>
  createError({ statusCode: 409, statusMessage, data: { reason } });
// Always 503, never 502 or 504: the proxies in front of this site replace
// those with their own page, and the message would never arrive.
const upstream = (status?: number) =>
  createError({
    statusCode: 503,
    statusMessage: status === 429
      ? "Discord is busy. Try again shortly."
      : "Discord could not be reached. Try again shortly.",
  });
const absent = (status: number) => status === 403 || status === 404;
const cannotSee = () =>
  fallback("bot_permission", "MPEG-V cannot post in this channel.");

async function bot(token: string, path: string, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(`https://discord.com/api/v10${path}`, {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw upstream();
  }
  if (response.ok) return response.json().catch(() => 500);
  await response.body?.cancel();
  return response.status;
}

const remembered = new Map<string, { value: unknown; until: number }>();
/**
 * Asks Discord and keeps the useful part of a good answer for half a minute,
 * so a run of sends to one channel does not repeat the same lookups.
 */
async function recall<T>(
  token: string,
  path: string,
  fetcher: typeof fetch,
  now: number,
  shape: (answer: any) => T | undefined,
): Promise<T | number> {
  const known = remembered.get(path);
  if (known && known.until > now) return known.value as T;
  const answer = await bot(token, path, fetcher);
  if (typeof answer === "number") return answer;
  const value = shape(answer);
  if (value === undefined) return 500;
  if (remembered.size > 2000) remembered.clear();
  remembered.set(path, { value, until: now + 30_000 });
  return value;
}

const MIB = 1024 * 1024;
/**
 * The most a message's files may weigh together, which Discord sets by the
 * server's boost level: 10 MiB, then 50 MiB at level 2 and 100 MiB at level 3.
 */
export const uploadLimit = (tier: unknown) =>
  tier === 3 ? 100 * MIB : tier === 2 ? 50 * MIB : 10 * MIB;

interface GuildRoles {
  ownerId: string;
  tier: number;
  roles: { id: string; permissions: string }[];
}
const guildRoles = (answer: any): GuildRoles | undefined =>
  Array.isArray(answer?.roles)
    ? {
      ownerId: String(answer.owner_id ?? ""),
      tier: Number(answer.premium_tier) || 0,
      roles: answer.roles.map((role: any) => ({
        id: String(role?.id),
        permissions: String(role?.permissions ?? "0"),
      })),
    }
    : undefined;
interface ChannelShape {
  type: number;
  guildId: string;
  parentId: string;
  overwrites: Overwrite[];
  locked: boolean;
}
const channelShape = (answer: any): ChannelShape | undefined =>
  typeof answer?.type === "number"
    ? {
      type: answer.type,
      guildId: String(answer.guild_id ?? ""),
      parentId: String(answer.parent_id ?? ""),
      overwrites: Array.isArray(answer.permission_overwrites)
        ? answer.permission_overwrites.map((item: any) => ({
          id: String(item?.id),
          allow: item?.allow,
          deny: item?.deny,
        }))
        : [],
      locked: answer.thread_metadata?.locked === true,
    }
    : undefined;

/** Text, announcement, voice and stage channels take messages directly. */
const direct = new Set([0, 2, 5, 13]);
const threads = new Set([10, 11, 12]);

export const blockedMessage = {
  user:
    "Your account can no longer use MPEG-V because of a terms of service violation.",
  guild:
    "This server can no longer use MPEG-V because of a terms of service violation.",
} as const;
export type BlockCheck = (scope: "user" | "guild", id: string) => Promise<boolean>;
/** Asks the worker whether an account or a server is blocked. No answer refuses. */
export function blockCheck(
  base: string,
  token: string,
  fetcher: typeof fetch = fetch,
): BlockCheck {
  return async (scope, id) => {
    const answer = await serviceJson<{ blocked?: unknown }>(
      base,
      token,
      `/blocks/${scope}/${id}`,
      "GET",
      undefined,
      fetcher,
    );
    if (typeof answer?.blocked !== "boolean") {
      throw createError({
        statusCode: 503,
        statusMessage: "This is unavailable right now. Please try again later.",
      });
    }
    return answer.blocked;
  };
}

export interface PostingTarget {
  guildId: string;
  channelId: string;
  /** The most the files of one message may weigh together here. */
  uploadBytes: number;
}
/**
 * Works out where this person's Activity is running and whether they may post
 * files there. The server and channel come from Discord's own record of the
 * Activity, never from the browser, and the person must be taking part in it.
 */
export async function postingTarget(
  instanceId: unknown,
  userId: string,
  options: {
    botToken: string;
    applicationId: string;
    blocked: BlockCheck;
    fetcher?: typeof fetch;
    now?: number;
  },
): Promise<PostingTarget> {
  const { botToken, applicationId, fetcher = fetch, now = Date.now() } = options;
  if (typeof instanceId !== "string" || !/^[\w-]{1,128}$/.test(instanceId)) {
    throw createError({
      statusCode: 400,
      statusMessage: "Open the toolbox in Discord to send files to chat.",
    });
  }
  if (!botToken || !validDiscordId(applicationId) || !validDiscordId(userId)) {
    throw fallback("unavailable", "Sending to chat is not available here.");
  }
  const instance = await bot(
    botToken,
    `/applications/${applicationId}/activity-instances/${instanceId}`,
    fetcher,
  );
  if (typeof instance === "number") {
    if (instance === 404) {
      throw fallback("no_instance", "This Activity could not be found.");
    }
    if (instance !== 429) {
      console.warn(`Discord refused an Activity lookup with status ${instance}.`);
    }
    throw upstream(instance);
  }
  if (!Array.isArray(instance?.users) || !instance.users.includes(userId)) {
    throw createError({
      statusCode: 403,
      statusMessage: "Open the toolbox in the channel you want to post in.",
    });
  }
  const location = instance.location;
  const guildId = location?.guild_id, channelId = location?.channel_id;
  if (location?.kind !== "gc" || !validDiscordId(guildId)) {
    throw fallback("dm", "Files cannot be sent straight into a private chat.");
  }
  if (!validDiscordId(channelId)) throw upstream();
  for (const [scope, id] of [["user", userId], ["guild", guildId]] as const) {
    if (await options.blocked(scope, id)) {
      throw createError({ statusCode: 403, statusMessage: blockedMessage[scope] });
    }
  }
  // Roles and channels are remembered briefly; the member is read every time,
  // so a removed role or a time-out counts at once.
  const [guild, member, channel] = await Promise.all([
    recall(botToken, `/guilds/${guildId}`, fetcher, now, guildRoles),
    bot(botToken, `/guilds/${guildId}/members/${userId}`, fetcher),
    recall(botToken, `/channels/${channelId}`, fetcher, now, channelShape),
  ]);
  if (typeof guild === "number") {
    if (absent(guild)) {
      throw fallback("bot_missing", "MPEG-V is not in this server.");
    }
    throw upstream(guild);
  }
  if (typeof channel === "number") {
    if (absent(channel)) throw cannotSee();
    throw upstream(channel);
  }
  const denied = createError({
    statusCode: 403,
    statusMessage: "You do not have permission to post files in this channel.",
  });
  if (typeof member === "number") {
    if (absent(member)) throw denied;
    throw upstream(member);
  }
  if (channel.guildId !== guildId) throw upstream();
  const thread = threads.has(channel.type);
  if (!thread && !direct.has(channel.type)) {
    throw fallback(
      "unsupported_channel",
      "Files cannot be sent straight into this kind of channel.",
    );
  }
  let overwrites = channel.overwrites;
  if (thread) {
    // A thread has no overwrites of its own; its parent channel's apply.
    // Taking part in the Activity already shows the person can open the thread.
    if (!validDiscordId(channel.parentId)) throw upstream();
    const parent = await recall(
      botToken,
      `/channels/${channel.parentId}`,
      fetcher,
      now,
      channelShape,
    );
    if (typeof parent === "number") {
      if (absent(parent)) throw cannotSee();
      throw upstream(parent);
    }
    overwrites = parent.overwrites;
  }
  const until = Date.parse(member?.communication_disabled_until ?? "");
  const permissions = channelPermissions({
    guildId,
    userId,
    ownerId: guild.ownerId,
    roles: guild.roles,
    memberRoles: Array.isArray(member?.roles) ? member.roles.map(String) : [],
    overwrites,
    timedOut: Number.isFinite(until) && until > now,
  });
  if (!canPostFiles(permissions, { thread, locked: channel.locked })) throw denied;
  return { guildId, channelId, uploadBytes: uploadLimit(guild.tier) };
}

export interface PostedFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}
/**
 * Posts the file as a message from the bot, with a small line naming the
 * sender. Several files go into the one message. Nobody is pinged by it.
 */
export async function postFile(
  botToken: string,
  target: Pick<PostingTarget, "guildId" | "channelId">,
  userId: string,
  file: PostedFile | PostedFile[],
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; link: string }> {
  const files = Array.isArray(file) ? file : [file];
  const form = new FormData();
  form.append(
    "payload_json",
    JSON.stringify({
      content: `-# Sent by <@${userId}> with MPEG-V`,
      allowed_mentions: { parse: [] },
      attachments: files.map((item, id) => ({ id, filename: item.name })),
    }),
  );
  files.forEach((item, index) =>
    form.append(
      `files[${index}]`,
      new Blob([new Uint8Array(item.bytes)], { type: item.type }),
      item.name,
    )
  );
  let response: Response;
  try {
    response = await fetcher(
      `https://discord.com/api/v10/channels/${target.channelId}/messages`,
      {
        method: "POST",
        headers: { Authorization: `Bot ${botToken}` },
        body: form,
        signal: AbortSignal.timeout(30_000),
      },
    );
  } catch {
    throw upstream();
  }
  if (!response.ok) {
    await response.body?.cancel();
    console.warn(`Discord refused a file sent to chat with status ${response.status}.`);
    // The person was allowed to post; a refusal here is about the bot.
    if (response.status === 403) throw cannotSee();
    if (response.status === 413) {
      throw createError({
        statusCode: 413,
        statusMessage: "This file is too large for this channel. Download it instead.",
      });
    }
    if (response.status === 400) {
      throw createError({
        statusCode: 422,
        statusMessage: "Discord did not accept this file. Download it instead.",
      });
    }
    throw upstream(response.status);
  }
  const message = await response.json().catch(() => null);
  if (!validDiscordId(message?.id)) {
    console.warn("Discord accepted a file sent to chat but returned no message.");
    throw upstream();
  }
  return {
    id: message.id,
    link:
      `https://discord.com/channels/${target.guildId}/${target.channelId}/${message.id}`,
  };
}
