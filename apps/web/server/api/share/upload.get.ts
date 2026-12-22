import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import {
  clientKey,
  shareId,
  shareJson,
  shareService,
  uploadTicket,
  visitorLimit,
} from "../../utils/share";
import type { UploadOffer } from "../../../utils/core/share";

/**
 * What an upload page may show before a file is chosen: the size limit, how
 * long the file is kept and, for a request, who is asking. A request answers
 * without a sign-in, so a person who has never used MPEG-V sees what it is
 * first. An upload link from /share answers only its own account.
 */
export default defineEventHandler(async (event): Promise<UploadOffer> => {
  setHeader(event, "Cache-Control", "no-store");
  const query = getQuery(event);
  const service = shareService(useRuntimeConfig(event));
  const user = getHeader(event, "authorization") || query.r === undefined
    ? await discordIdentity(event)
    : undefined;
  if (user) rateLimit(`share-offer:${user.id}`, 30);
  else visitorLimit.take(`offer:${clientKey(event)}`, 30);
  const who = user ? `&userId=${user.id}` : "";
  return shareJson(
    service,
    query.r === undefined
      ? `/offer?ticket=${uploadTicket(query.t)}${who}`
      : `/offer?request=${shareId(query.r, "request")}${who}`,
  );
});
