import { readBoundedBody, rateLimit } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import { blockCheck } from "../../utils/channelPost";
import { serviceJson } from "../../utils/service";
import { TogetherError } from "../../utils/together";
import { admitToActivity } from "../../utils/togetherAccess";
import { validDiscordId } from "../../../utils/core/audioVideo";
import { isRoomKind } from "../../../utils/core/messageRoom";

/**
 * Tells the Activity which board or document to open: the one this person
 * pressed Join for in chat, or the one someone else in the same Activity is
 * working on. Answers `{ room: null }` when there is none.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const user = await discordIdentity(event);
  rateLimit(`together-waiting:${user.id}`, 30);
  const config = useRuntimeConfig(event);
  let body: { instanceId?: unknown } | null;
  try {
    body = JSON.parse((await readBoundedBody(event, 512)).toString("utf8"));
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  let instanceId: string;
  try {
    // Sharing an Activity with someone is what lets a person follow them into
    // a room, so taking part is checked with Discord before the worker is asked.
    ({ instanceId } = await admitToActivity({
      instanceId: body?.instanceId,
      userId: user.id,
      botToken: config.discordBotToken,
      applicationId: config.public.discordClientId,
      blocked: config.preferencesUrl && config.preferencesToken
        ? blockCheck(config.preferencesUrl, config.preferencesToken)
        : undefined,
    }));
  } catch (error) {
    if (error instanceof TogetherError) {
      throw createError({ statusCode: error.status, statusMessage: error.message });
    }
    throw error;
  }
  const { room } = await serviceJson<{
    room: { id?: unknown; kind?: unknown; name?: unknown } | null;
  }>(
    config.preferencesUrl,
    config.preferencesToken,
    `/rooms/waiting/${user.id}`,
    "POST",
    { instanceId },
  );
  if (!room || !validDiscordId(room.id) || !isRoomKind(room.kind)) {
    return { room: null };
  }
  return {
    room: {
      id: room.id,
      kind: room.kind,
      name: typeof room.name === "string" ? room.name.slice(0, 60) : "",
    },
  };
});
