import { discordIdentity } from "../utils/discord";
import { guildAccess } from "../utils/guildAccess";
import { serviceJson } from "../utils/service";
import { rateLimit, readBoundedBody } from "../utils/files";
import { validDiscordId } from "../../utils/core/audioVideo";
import {
  type GuildChannelChanges,
  type GuildChannelSettings,
  validateGuildChannelChanges,
} from "../../utils/core/channelSettings";

export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  if (event.method !== "GET" && event.method !== "PATCH") {
    throw createError({
      statusCode: 405,
      statusMessage: "Unsupported settings method.",
    });
  }
  const identity = await discordIdentity(event);
  rateLimit(`channel-settings:${identity.id}`, 30);
  const config = useRuntimeConfig(event);
  const guildId = getQuery(event).guildId;
  if (!validDiscordId(guildId)) {
    throw createError({ statusCode: 400, statusMessage: "Choose a server." });
  }
  let changes: GuildChannelChanges | undefined;
  if (event.method === "PATCH") {
    try {
      changes = validateGuildChannelChanges(
        JSON.parse((await readBoundedBody(event, 16 * 1024)).toString("utf8"))
          ?.changes,
      );
    } catch (error) {
      if (isError(error)) throw error;
      throw createError({
        statusCode: 400,
        statusMessage: error instanceof SyntaxError
          ? "Invalid settings request."
          : (error as Error).message,
      });
    }
  }
  // Membership, permissions and visible channels are read from Discord on every request.
  const access = await guildAccess(
    config.discordBotToken,
    guildId,
    identity.id,
  );
  const service = (method = "GET", body?: unknown) =>
    serviceJson<GuildChannelSettings>(
      config.preferencesUrl,
      config.preferencesToken,
      `/channel-settings/${guildId}`,
      method,
      body,
    );
  const visible = new Set(access.channels.map((channel) => channel.id));
  if (changes) {
    if (!access.canManage) {
      throw createError({
        statusCode: 403,
        statusMessage:
          "You need Manage Server permission to change these settings.",
      });
    }
    if (Object.keys(changes.channels ?? {}).some((id) => !visible.has(id))) {
      throw createError({
        statusCode: 403,
        statusMessage: "You can only change channels you can see.",
      });
    }
  }
  let settings = changes
    ? await service("PATCH", { changes })
    : await service();
  // Overrides for channels that no longer exist are removed as they are found.
  const deleted = Object.keys(settings.channels).filter((id) =>
    !access.allChannelIds.has(id)
  );
  if (deleted.length && access.canManage) {
    settings = await service("PATCH", {
      changes: {
        channels: Object.fromEntries(
          deleted.slice(0, 100).map((id) => [id, { autoConvert: null }]),
        ),
      },
    }).catch(() => settings);
  }
  return {
    guild: { id: guildId, name: access.name },
    canManage: access.canManage,
    // People without Manage Server see the server default only.
    channels: access.canManage ? access.channels : [],
    settings: {
      server: settings.server,
      channels: access.canManage
        ? Object.fromEntries(
          Object.entries(settings.channels).filter(([id]) => visible.has(id)),
        )
        : {},
    },
  };
});
