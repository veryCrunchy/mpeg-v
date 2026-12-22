import { discordIdentity } from "../../../../utils/discord";
import {
  clientKey,
  clientMark,
  shareId,
  shareJson,
  shareService,
  smallJson,
  visitorLimit,
} from "../../../../utils/share";

/**
 * Reports a file to the operator. No sign-in is needed; with one, the report
 * says who sent it. A few a minute for each visitor.
 */
export default defineEventHandler(async (event) => {
  const id = shareId(getRouterParam(event, "id"));
  const client = clientKey(event);
  visitorLimit.take(`report:${client}`, 5);
  const user = getHeader(event, "authorization")
    ? await discordIdentity(event)
    : undefined;
  const body = await smallJson(event);
  return shareJson<{ reported: boolean }>(
    shareService(useRuntimeConfig(event)),
    `/files/${id}/report`,
    "POST",
    {
      userId: user?.id,
      reason: body.reason,
      detail: body.detail,
      // Tells one visitor's reports from another's without keeping an address.
      from: clientMark(client),
    },
  );
});
