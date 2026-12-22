import { discordIdentity } from "../../utils/discord";
import { blockCheck, postingTarget } from "../../utils/channelPost";
import { rateLimit } from "../../utils/files";

/**
 * How much one message may carry in the channel the person's Activity is
 * running in, so the browser can cut what it sends to size beforehand.
 * Refuses exactly as sending would.
 */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`send-limit:${user.id}`, 20);
  const config = useRuntimeConfig(event);
  const target = await postingTarget(getQuery(event).instanceId, user.id, {
    botToken: config.discordBotToken,
    applicationId: config.public.discordClientId,
    blocked: blockCheck(config.preferencesUrl, config.preferencesToken),
  });
  return { bytes: target.uploadBytes };
});
