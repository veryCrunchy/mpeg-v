import { createError } from "h3";
import { validDiscordId } from "../../utils/core/audioVideo";

const ADMINISTRATOR = 8n, MANAGE_GUILD = 32n, VIEW_CHANNEL = 1024n;
/** Channels where people can post messages: text, voice, announcement, stage, forum and media. */
const postable = new Set([0, 2, 5, 13, 15, 16]);
const CATEGORY = 4;

export interface GuildChannel {
  id: string;
  name: string;
  type: number;
  category: string | null;
}
export interface GuildAccess {
  name: string;
  /** Owner, Administrator or Manage Server. */
  canManage: boolean;
  /** Postable channels this member can see, in the server's own order. */
  channels: GuildChannel[];
  /** Every channel ID in the server, to tell deleted channels from hidden ones. */
  allChannelIds: Set<string>;
}
interface Overwrite {
  id: string;
  allow?: string;
  deny?: string;
}
const bits = (value: unknown) =>
  typeof value === "string" && /^\d{1,30}$/.test(value) ? BigInt(value) : 0n;

async function bot(token: string, path: string, fetcher: typeof fetch) {
  let response: Response;
  try {
    response = await fetcher(`https://discord.com/api/v10${path}`, {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw createError({
      statusCode: 503,
      statusMessage: "Discord could not be reached. Try again shortly.",
    });
  }
  if (response.ok) return response.json();
  await response.body?.cancel();
  return response.status;
}

/**
 * Reads the server with the bot's token and works out what this member may
 * manage and see, following Discord's role and channel-overwrite rules.
 */
export async function guildAccess(
  botToken: string,
  guildId: string,
  userId: string,
  fetcher: typeof fetch = fetch,
): Promise<GuildAccess> {
  if (!botToken) {
    throw createError({
      statusCode: 503,
      statusMessage:
        "Channel settings are not available here. Use /settings auto-convert in Discord.",
    });
  }
  if (!validDiscordId(guildId) || !validDiscordId(userId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid server." });
  }
  const [guild, member, channels] = await Promise.all([
    bot(botToken, `/guilds/${guildId}`, fetcher),
    bot(botToken, `/guilds/${guildId}/members/${userId}`, fetcher),
    bot(botToken, `/guilds/${guildId}/channels`, fetcher),
  ]);
  if (typeof guild === "number" || typeof channels === "number") {
    const status = typeof guild === "number" ? guild : channels;
    if (status === 403 || status === 404) {
      throw createError({
        statusCode: 404,
        statusMessage:
          "MPEG-V is not in this server. Add it first, then come back.",
      });
    }
    throw createError({
      statusCode: 503,
      statusMessage: status === 429
        ? "Discord is busy. Try again shortly."
        : "Server details could not be loaded.",
    });
  }
  if (typeof member === "number") {
    throw createError({
      statusCode: member === 404 || member === 403 ? 403 : 503,
      statusMessage: member === 404 || member === 403
        ? "You do not have access to this server's settings."
        : "Server details could not be loaded.",
    });
  }
  if (!Array.isArray(guild.roles) || !Array.isArray(channels)) {
    throw createError({
      statusCode: 503,
      statusMessage: "Server details could not be loaded.",
    });
  }
  const roles = new Set<string>(
    Array.isArray(member.roles) ? member.roles.map(String) : [],
  );
  roles.add(guildId);
  let base = 0n;
  for (const role of guild.roles) {
    if (roles.has(String(role.id))) base |= bits(role.permissions);
  }
  const all = guild.owner_id === userId || (base & ADMINISTRATOR) !== 0n;
  const visible = (overwrites: unknown) => {
    if (all) return true;
    const list: Overwrite[] = Array.isArray(overwrites) ? overwrites : [];
    let permissions = base;
    const everyone = list.find((item) => item.id === guildId);
    if (everyone) {
      permissions = permissions & ~bits(everyone.deny) | bits(everyone.allow);
    }
    let allow = 0n, deny = 0n;
    for (const item of list) {
      if (item.id !== guildId && roles.has(item.id)) {
        allow |= bits(item.allow);
        deny |= bits(item.deny);
      }
    }
    permissions = permissions & ~deny | allow;
    const own = list.find((item) => item.id === userId);
    if (own) permissions = permissions & ~bits(own.deny) | bits(own.allow);
    return (permissions & VIEW_CHANNEL) !== 0n;
  };
  const order = (a: { position?: number; id: string }, b: typeof a) =>
    (a.position ?? 0) - (b.position ?? 0) || (BigInt(a.id) < BigInt(b.id) ? -1 : 1);
  const categories = new Map<string, { name: string; position: number }>(
    channels.filter((item) => item.type === CATEGORY).map((item) => [
      String(item.id),
      { name: String(item.name ?? ""), position: item.position ?? 0 },
    ]),
  );
  const rank = (item: { parent_id?: string | null }) =>
    item.parent_id ? categories.get(item.parent_id)?.position ?? 0 : -1;
  return {
    name: String(guild.name ?? "Server").slice(0, 100),
    canManage: all || (base & MANAGE_GUILD) !== 0n,
    allChannelIds: new Set(channels.map((item) => String(item.id))),
    channels: channels
      .filter((item) =>
        postable.has(item.type) && validDiscordId(item.id) &&
        visible(item.permission_overwrites)
      )
      .sort((a, b) => rank(a) - rank(b) || order(a, b))
      .map((item) => ({
        id: String(item.id),
        name: String(item.name ?? "").slice(0, 100),
        type: Number(item.type),
        category: item.parent_id
          ? categories.get(item.parent_id)?.name ?? null
          : null,
      })),
  };
}

export interface ManagedGuild {
  id: string;
  name: string;
  /** Address of the server's icon, when it has one. */
  icon: string | null;
}
/** Servers where the signed-in person is the owner or has Administrator or Manage Server. */
export async function manageableGuilds(
  authorization: string,
  fetcher: typeof fetch = fetch,
): Promise<ManagedGuild[]> {
  const response = await fetcher(
    "https://discord.com/api/v10/users/@me/guilds?limit=200",
    {
      headers: { Authorization: authorization },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw createError({
      statusCode: 403,
      statusMessage: "Reconnect to Discord to see your servers.",
    });
  }
  const guilds = await response.json();
  if (!Array.isArray(guilds)) {
    throw createError({
      statusCode: 503,
      statusMessage: "Your servers could not be loaded.",
    });
  }
  return guilds
    .filter((guild) =>
      validDiscordId(guild?.id) &&
      (guild.owner === true ||
        (bits(guild.permissions) & (ADMINISTRATOR | MANAGE_GUILD)) !== 0n)
    )
    .map((guild) => ({
      id: guild.id as string,
      name: String(guild.name ?? "Server").slice(0, 100),
      icon: typeof guild.icon === "string" && /^(a_)?[a-f\d]{32}$/.test(guild.icon)
        ? `https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.webp?size=64`
        : null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const presence = new Map<string, { joined: boolean; until: number }>();
/**
 * Keeps the servers the bot has joined. Discord is asked once per server, a
 * few at a time, and each answer is remembered briefly. A server stays listed
 * when Discord gives no clear answer, so an outage never hides it.
 */
export async function joinedGuilds<T extends { id: string }>(
  botToken: string,
  guilds: T[],
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<T[]> {
  if (!botToken) return guilds;
  if (presence.size > 5000) presence.clear();
  const joined: boolean[] = [];
  let next = 0;
  const check = async () => {
    while (next < guilds.length) {
      const index = next++, id = guilds[index]!.id;
      const known = presence.get(id);
      if (known && known.until > now) {
        joined[index] = known.joined;
        continue;
      }
      const answer = await bot(botToken, `/guilds/${id}`, fetcher).catch(() => 0);
      const absent = answer === 403 || answer === 404;
      joined[index] = !absent;
      if (absent || typeof answer !== "number") {
        // A server the bot is missing from is checked again soon, in case it was just added.
        presence.set(id, { joined: !absent, until: now + (absent ? 60_000 : 600_000) });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, guilds.length) }, check));
  return guilds.filter((_, index) => joined[index]);
}
