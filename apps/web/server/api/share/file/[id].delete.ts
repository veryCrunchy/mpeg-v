import { discordIdentity } from "../../../utils/discord";
import { rateLimit } from "../../../utils/files";
import { shareId, shareJson, shareService } from "../../../utils/share";

/** Deletes a file early, for whoever shared it or asked for it. The bytes go at once. */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-delete:${user.id}`, 20);
  return shareJson<{ removed: boolean }>(
    shareService(useRuntimeConfig(event)),
    `/files/${shareId(getRouterParam(event, "id"))}?userId=${user.id}`,
    "DELETE",
  );
});
