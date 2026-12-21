import { discordIdentity } from "../utils/discord";
import { manageableGuilds } from "../utils/guildAccess";
import { rateLimit } from "../utils/files";

/** Servers the signed-in person can manage, for the settings and stats pickers. */
export default defineEventHandler(async (event) => {
  const identity = await discordIdentity(event);
  rateLimit(`guilds:${identity.id}`, 20);
  return { guilds: await manageableGuilds(identity.authorization) };
});
