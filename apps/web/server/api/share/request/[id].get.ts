import { discordIdentity } from "../../../utils/discord";
import { rateLimit } from "../../../utils/files";
import { shareId, shareJson, shareService } from "../../../utils/share";
import type { RequestView } from "../../../../utils/core/share";

/** A request and what was uploaded to it, for the person who made it. */
export default defineEventHandler(async (event): Promise<RequestView> => {
  const user = await discordIdentity(event);
  rateLimit(`share-request:${user.id}`, 60);
  return shareJson(
    shareService(useRuntimeConfig(event)),
    `/requests/${shareId(getRouterParam(event, "id"), "request")}?userId=${user.id}`,
  );
});
