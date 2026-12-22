import { readBoundedBody, rateLimit } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import { blockCheck } from "../../utils/channelPost";
import { TogetherError } from "../../utils/together";
import { admitToActivity, togetherHub } from "../../utils/togetherAccess";
import { togetherInvites } from "../../utils/togetherInvites";
import { activityRoom, messageRoom } from "../../../utils/together/protocol";
import { validDiscordId } from "../../../utils/core/audioVideo";

/**
 * Makes the code an invite link carries, so that whoever follows the link
 * lands in the room it was sent from. Without `message` that is the shared
 * room of the caller's Activity. With it, it is the board or document from
 * chat, and only someone who is in that room right now may ask others in.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const user = await discordIdentity(event);
  rateLimit(`together-invite:${user.id}`, 30);
  const config = useRuntimeConfig(event);
  let body: { instanceId?: unknown; message?: unknown } | null;
  try {
    body = JSON.parse((await readBoundedBody(event, 512)).toString("utf8"));
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  try {
    const { instanceId } = await admitToActivity({
      instanceId: body?.instanceId,
      userId: user.id,
      botToken: config.discordBotToken,
      applicationId: config.public.discordClientId,
      blocked: config.preferencesUrl && config.preferencesToken
        ? blockCheck(config.preferencesUrl, config.preferencesToken)
        : undefined,
    });
    if (body?.message === undefined) {
      return {
        code: togetherInvites.make({ room: activityRoom(instanceId), by: user.id }),
      };
    }
    if (!validDiscordId(body.message)) {
      throw new TogetherError(400, "This room cannot be opened.");
    }
    const room = messageRoom(body.message);
    if (!togetherHub(config).people(room).some((person) => person.id === user.id)) {
      throw new TogetherError(403, "Open this before asking others in.");
    }
    return {
      code: togetherInvites.make({ room, message: body.message, by: user.id }),
    };
  } catch (error) {
    if (error instanceof TogetherError) {
      throw createError({ statusCode: error.status, statusMessage: error.message });
    }
    throw error;
  }
});
