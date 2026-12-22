import { discordIdentity } from "../utils/discord";
import { joinedGuilds, manageableGuilds } from "../utils/guildAccess";
import { rateLimit } from "../utils/files";

/**
 * Servers the signed-in person can manage and that MPEG-V has joined, for the
 * settings and stats pickers. `missing` counts the ones it has not joined.
 */
export default defineEventHandler(async (event) => {
  const identity = await discordIdentity(event);
  rateLimit(`guilds:${identity.id}`, 20);
  const managed = await manageableGuilds(identity.authorization);
  const guilds = await joinedGuilds(
    useRuntimeConfig(event).discordBotToken,
    managed,
  );
  return { guilds, missing: managed.length - guilds.length };
});
