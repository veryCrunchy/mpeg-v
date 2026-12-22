import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import { shareJson, shareService, uploadTicket } from "../../utils/share";

/** Gives an upload up. Whatever arrived is deleted from the worker. */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-cancel:${user.id}`, 20);
  return shareJson<{ cancelled: boolean }>(
    shareService(useRuntimeConfig(event)),
    `/uploads/${uploadTicket(getQuery(event).u)}?userId=${user.id}`,
    "DELETE",
  );
});
