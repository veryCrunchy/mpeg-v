import { discordIdentity } from "../utils/discord";
import { guildAccess } from "../utils/guildAccess";
import { verifySettingsGuild } from "../utils/preferences";
import { serviceJson } from "../utils/service";
import { rateLimit, readBoundedBody } from "../utils/files";
import { validDiscordId } from "../../utils/core/audioVideo";
import {
  type MetricOptions,
  type MetricSummary,
  type MetricView,
  validateMetricOptions,
} from "../../utils/core/metrics";

/**
 * GET ?scope=global            public totals, no sign-in
 * GET ?scope=user[&id=]        your own stats, or another account's if it made them public
 * GET ?scope=guild&id=         a server's stats for its managers, or anyone if public
 * PATCH { scope, guildId?, options }   change recording and visibility
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  if (event.method !== "GET" && event.method !== "PATCH") {
    throw createError({ statusCode: 405, statusMessage: "Unsupported method." });
  }
  const config = useRuntimeConfig(event), query = getQuery(event);
  const service = <T>(path: string, method = "GET", body?: unknown) =>
    serviceJson<T>(
      config.preferencesUrl,
      config.preferencesToken,
      `/metrics/${path}`,
      method,
      body,
    );
  const signedIn = Boolean(getHeader(event, "authorization"));
  const identity = signedIn ? await discordIdentity(event) : undefined;
  rateLimit(
    identity
      ? `stats:${identity.id}`
      : `stats-ip:${event.node.req.socket.remoteAddress ?? "unknown"}`,
    30,
  );
  // A manager is checked against Discord each time; channel names need the bot token.
  const manager = async (guildId: string, writing: boolean) => {
    if (!identity) return undefined;
    try {
      if (config.discordBotToken) {
        const access = await guildAccess(
          config.discordBotToken,
          guildId,
          identity.id,
        );
        return access.canManage ? access : undefined;
      }
      return await verifySettingsGuild(identity.authorization, guildId, false)
        ? { name: "", channels: [] }
        : undefined;
    } catch (error) {
      if (writing) throw error;
      return undefined;
    }
  };

  if (event.method === "PATCH") {
    if (!identity) {
      throw createError({
        statusCode: 401,
        statusMessage: "Connect to Discord first.",
      });
    }
    let body, options: Partial<MetricOptions>;
    try {
      body = JSON.parse((await readBoundedBody(event, 2048)).toString("utf8"));
      options = validateMetricOptions(body?.options);
    } catch (error) {
      if (isError(error)) throw error;
      throw createError({
        statusCode: 400,
        statusMessage: error instanceof SyntaxError
          ? "Invalid stats request."
          : (error as Error).message,
      });
    }
    if (body.scope === "user") {
      return service<{ options: MetricOptions }>(
        `user/${identity.id}`,
        "PATCH",
        { options },
      );
    }
    if (body.scope !== "guild" || !validDiscordId(body.guildId)) {
      throw createError({
        statusCode: 400,
        statusMessage: "Choose your account or a server.",
      });
    }
    if (!(await manager(body.guildId, true))) {
      throw createError({
        statusCode: 403,
        statusMessage:
          "You need Manage Server permission to change this server's stats options.",
      });
    }
    return service<{ options: MetricOptions }>(
      `guild/${body.guildId}`,
      "PATCH",
      { options },
    );
  }

  const scope = query.scope ?? "global";
  if (scope === "global") {
    return service<{ summary: MetricSummary }>("global");
  }
  if (scope === "user") {
    const id = query.id === undefined ? identity?.id : query.id;
    if (!validDiscordId(id)) {
      throw createError({
        statusCode: identity ? 400 : 401,
        statusMessage: identity ? "Invalid account." : "Connect to Discord first.",
      });
    }
    if (id === identity?.id) {
      return { ...(await service<MetricView>(`user/${id}`)), own: true };
    }
    return publicView(await service<{ options: MetricOptions }>(`user/${id}?options=1`), () =>
      service<MetricView>(`user/${id}`));
  }
  if (scope !== "guild" || !validDiscordId(query.id)) {
    throw createError({ statusCode: 400, statusMessage: "Choose a server." });
  }
  const id = query.id;
  const access = await manager(id, false);
  if (access) {
    const view = await service<MetricView>(`guild/${id}`);
    const names = new Map(
      access.channels.map((channel) => [channel.id, channel.name]),
    );
    // Only channels this manager can see are named; the rest are counted together.
    const channels = new Map<string, number>();
    for (const item of names.size ? view.summary.channels ?? [] : []) {
      const key = names.has(item.key)
        ? `#${names.get(item.key)}`
        : "Other channels";
      channels.set(key, (channels.get(key) ?? 0) + item.count);
    }
    return {
      ...view,
      own: true,
      name: access.name,
      summary: {
        ...view.summary,
        channels: [...channels].map(([key, count]) => ({ key, count })),
      },
    };
  }
  return publicView(
    await service<{ options: MetricOptions }>(`guild/${id}?options=1`),
    () => service<MetricView>(`guild/${id}`),
  );
});

/** Shared totals never include channel IDs or the owner's options. */
async function publicView(
  choice: { options: MetricOptions },
  load: () => Promise<MetricView>,
) {
  if (!choice.options.public) {
    throw createError({
      statusCode: 403,
      statusMessage: "These stats are private.",
    });
  }
  const { summary } = await load();
  delete summary.channels;
  return { summary, own: false };
}
