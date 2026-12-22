import { discordIdentity } from "../../../../utils/discord";
import { rateLimit } from "../../../../utils/files";
import { shareId, shareJson, shareService } from "../../../../utils/share";

/**
 * A short-lived pass to download a requested file, for the person who asked
 * for it. The browser's own download cannot carry a sign-in, so it carries
 * this in its address instead.
 */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-grant:${user.id}`, 20);
  return shareJson<{ grant: string }>(
    shareService(useRuntimeConfig(event)),
    `/files/${shareId(getRouterParam(event, "id"))}/grant`,
    "POST",
    { userId: user.id },
  );
});
