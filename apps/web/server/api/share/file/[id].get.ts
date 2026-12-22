import { discordIdentity } from "../../../utils/discord";
import {
  clientKey,
  shareId,
  shareJson,
  shareService,
  visitorLimit,
} from "../../../utils/share";
import type { ShareFile } from "../../../../utils/core/share";

/**
 * What the download page shows: name, size, who it is from and when it goes.
 * No sign-in is needed, the link is the secret. Signed in, the answer also
 * says whether the file is the viewer's to delete or to download.
 */
export default defineEventHandler(async (event): Promise<ShareFile> => {
  setHeader(event, "Cache-Control", "no-store");
  const id = shareId(getRouterParam(event, "id"));
  visitorLimit.take(`file:${clientKey(event)}`, 60);
  const user = getHeader(event, "authorization")
    ? await discordIdentity(event)
    : undefined;
  return shareJson(
    shareService(useRuntimeConfig(event)),
    `/files/${id}${user ? `?userId=${user.id}` : ""}`,
  );
});
