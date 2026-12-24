import { createError } from "h3";
import { validDiscordId } from "../../utils/core/audioVideo";
import { validShareId } from "../../utils/core/share";

/**
 * The admin workspace's server side. Admins are the Discord accounts named in
 * NUXT_ADMIN_IDS; to everyone else these routes do not exist.
 */

/** The account IDs in the setting, separated by commas or spaces. */
export function adminIds(setting: unknown): Set<string> {
  return new Set(
    String(setting ?? "").split(/[\s,]+/).filter((id) => /^[1-9]\d{16,19}$/.test(id)),
  );
}
export const notFound = () =>
  createError({ statusCode: 404, statusMessage: "Page not found." });

export interface WorkerCall {
  path: string;
  method: "GET" | "PUT" | "DELETE";
  /** Whether the request's body goes along. */
  body?: boolean;
  /** What the admin did, for the log. Only for changes. */
  action?: string;
}
/**
 * Where on the worker an admin's request goes. Anything not listed here goes
 * nowhere, so a new worker route is not reachable from the website by accident.
 */
export function workerCall(
  method: string,
  path: string,
  days?: unknown,
): WorkerCall | undefined {
  const span = typeof days === "string" && /^\d{1,3}$/.test(days) ? `?days=${days}` : "";
  if (method === "GET") {
    if (path === "usage" || path === "installs" || path === "errors") {
      return { method, path: `/admin/${path}${span}` };
    }
    if (path === "shares") return { method, path: "/admin/shares" };
    if (path === "blocks") return { method, path: "/blocks" };
    const error = path.match(/^errors\/([A-Za-z0-9-]{1,64})$/);
    if (error) return { method, path: `/admin/errors/${error[1]}` };
    return undefined;
  }
  const block = path.match(/^blocks\/(user|guild)\/(\d+)$/);
  if (block && validDiscordId(block[2])) {
    const target = `${block[1] === "guild" ? "server" : "account"} ${block[2]}`;
    if (method === "PUT") {
      return { method, path: `/${path}`, body: true, action: `blocked ${target}` };
    }
    if (method === "DELETE") {
      return { method, path: `/${path}`, action: `unblocked ${target}` };
    }
  }
  const share = path.match(/^shares\/([a-z0-9]+)$/);
  if (share && validShareId(share[1]) && method === "DELETE") {
    return {
      method,
      path: `/shares/admin/${share[1]}`,
      action: `took down share ${share[1]}`,
    };
  }
  return undefined;
}

export interface DiscordProfile {
  name: string;
  /** An account's user name, where it differs from the name shown. */
  handle?: string;
  image?: string;
  /** A server's member count, as Discord estimates it. */
  members?: number;
  ownerId?: string;
  bot?: boolean;
}
type Fetcher = typeof fetch;
async function discord(
  token: string,
  path: string,
  fetcher: Fetcher,
  method = "GET",
): Promise<Response | undefined> {
  if (!token) return undefined;
  try {
    return await fetcher(`https://discord.com/api/v10${path}`, {
      method,
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return undefined;
  }
}

const profiles = new Map<string, { until: number; value: DiscordProfile | null }>();
/**
 * The name and picture of an account or server, read with the bot token and
 * remembered for an hour. Null when Discord does not show it to the bot, as
 * with a server it is not in.
 */
export async function profileOf(
  token: string,
  scope: "user" | "guild",
  id: string,
  fetcher: Fetcher = fetch,
  now = Date.now(),
): Promise<DiscordProfile | null | undefined> {
  const key = `${scope}:${id}`, hit = profiles.get(key);
  if (hit && hit.until > now) return hit.value;
  const response = await discord(
    token,
    scope === "user" ? `/users/${id}` : `/guilds/${id}?with_counts=true`,
    fetcher,
  );
  // Without an answer nothing is remembered, so the next look asks again.
  if (!response) return undefined;
  if (response.status === 429 || response.status >= 500) {
    await response.body?.cancel();
    return undefined;
  }
  let value: DiscordProfile | null = null;
  if (response.ok) {
    const data = await response.json();
    const image = (kind: string, hash: unknown) =>
      typeof hash === "string" && /^[a-z0-9_]+$/i.test(hash)
        ? `https://cdn.discordapp.com/${kind}/${id}/${hash}.webp?size=64`
        : undefined;
    value = scope === "user"
      ? {
        name: String(data.global_name || data.username || id).slice(0, 80),
        ...(data.global_name && data.username ? { handle: String(data.username).slice(0, 40) } : {}),
        ...(image("avatars", data.avatar) ? { image: image("avatars", data.avatar) } : {}),
        ...(data.bot ? { bot: true } : {}),
      }
      : {
        name: String(data.name || id).slice(0, 100),
        ...(image("icons", data.icon) ? { image: image("icons", data.icon) } : {}),
        ...(Number.isFinite(data.approximate_member_count)
          ? { members: data.approximate_member_count }
          : {}),
        ...(validDiscordId(data.owner_id) ? { ownerId: data.owner_id } : {}),
      };
  } else await response.body?.cancel();
  if (profiles.size >= 2000) {
    for (const [name, entry] of profiles) if (entry.until <= now) profiles.delete(name);
    if (profiles.size >= 2000) profiles.clear();
  }
  profiles.set(key, { until: now + 3_600_000, value });
  return value;
}

/** Names for a page of IDs, a few at a time. IDs Discord does not show are left out. */
export async function discordNames(
  token: string,
  wanted: { users: string[]; guilds: string[] },
  fetcher: Fetcher = fetch,
): Promise<{ users: Record<string, DiscordProfile>; guilds: Record<string, DiscordProfile> }> {
  const found = { users: {} as Record<string, DiscordProfile>, guilds: {} as Record<string, DiscordProfile> };
  const jobs = [
    ...wanted.users.map((id) => ["user", id] as const),
    ...wanted.guilds.map((id) => ["guild", id] as const),
  ];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, jobs.length) }, async () => {
      while (next < jobs.length) {
        const [scope, id] = jobs[next++]!;
        const profile = await profileOf(token, scope, id, fetcher);
        if (profile) found[scope === "user" ? "users" : "guilds"][id] = profile;
      }
    }),
  );
  return found;
}

/** The IDs in a query value, at most `most` of them and each one once. */
export function idList(value: unknown, most = 40): string[] {
  return [...new Set(String(value ?? "").split(","))].filter(validDiscordId).slice(0, most);
}

let counts: { until: number; value: { servers: number | null; accounts: number | null } } | undefined;
/** How many servers and accounts have the app installed, as Discord estimates it. */
export async function installCounts(
  token: string,
  fetcher: Fetcher = fetch,
  now = Date.now(),
): Promise<{ servers: number | null; accounts: number | null } | null> {
  if (counts && counts.until > now) return counts.value;
  const response = await discord(token, "/applications/@me", fetcher);
  if (!response?.ok) {
    await response?.body?.cancel();
    return null;
  }
  const data = await response.json();
  const count = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : null;
  const value = {
    servers: count(data.approximate_guild_count),
    accounts: count(data.approximate_user_install_count),
  };
  counts = { until: now + 300_000, value };
  return value;
}

/** Takes the bot out of a server. True when it left or was not there. */
export async function leaveGuild(
  token: string,
  guildId: string,
  fetcher: Fetcher = fetch,
): Promise<boolean> {
  const response = await discord(token, `/users/@me/guilds/${guildId}`, fetcher, "DELETE");
  await response?.body?.cancel();
  if (response?.ok || response?.status === 404) {
    profiles.delete(`guild:${guildId}`);
    return true;
  }
  return false;
}
