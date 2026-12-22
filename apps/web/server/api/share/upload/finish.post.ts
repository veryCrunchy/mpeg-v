import { discordIdentity } from "../../../utils/discord";
import { rateLimit } from "../../../utils/files";
import {
  shareJson,
  shareService,
  smallJson,
  uploadTicket,
} from "../../../utils/share";
import type { UploadResult } from "../../../../utils/core/share";

/**
 * Finishes an upload once every piece has arrived. The worker posts the card
 * in Discord where it still can; `announced` says whether it did, so the page
 * can hand the link over to be pasted instead.
 */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-finish:${user.id}`, 20);
  const body = await smallJson(event);
  return shareJson<UploadResult>(
    shareService(useRuntimeConfig(event)),
    `/uploads/${uploadTicket(body.u)}/finish`,
    "POST",
    { userId: user.id },
  );
});
