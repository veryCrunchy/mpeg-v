import { discordIdentity } from "../../../../utils/discord";
import { rateLimit } from "../../../../utils/files";
import { shareId, shareJson, shareService } from "../../../../utils/share";

/** Stops a request taking files, for the person who made it. */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-close:${user.id}`, 20);
  return shareJson<{ closed: boolean }>(
    shareService(useRuntimeConfig(event)),
    `/requests/${shareId(getRouterParam(event, "id"), "request")}/close`,
    "POST",
    { userId: user.id },
  );
});
