import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import {
  discordName,
  shareId,
  shareJson,
  shareService,
  smallJson,
  uploadTicket,
} from "../../utils/share";

/**
 * Starts an upload for the signed-in account. The worker checks the file's
 * size against every limit, and the block list, before any of it is sent.
 * Answers with the ticket the pieces are sent with.
 */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  rateLimit(`share-start:${user.id}`, 10);
  const body = await smallJson(event);
  const target = body.r === undefined
    ? { ticket: uploadTicket(body.t) }
    : { request: shareId(body.r, "request") };
  return shareJson<{
    upload: string;
    chunkBytes: number;
    chunks: number;
    size: number;
    name: string;
  }>(
    shareService(useRuntimeConfig(event)),
    "/uploads",
    "POST",
    {
      ...target,
      // The name shown to whoever receives the file.
      user: { id: user.id, name: await discordName(user.authorization) },
      name: body.name,
      size: body.size,
    },
  );
});
