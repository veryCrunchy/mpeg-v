import { discordIdentity } from "../../../utils/discord";
import { rateLimit } from "../../../utils/files";
import {
  knownTokens,
  relayChunk,
  shareService,
  uploadSlots,
  uploadTicket,
} from "../../../utils/share";
import { SHARE_CHUNK_BYTES } from "../../../../utils/core/share";

/**
 * Takes one piece of an upload and streams it straight on to the worker.
 * Pieces stay well under the 100 MB the proxy in front of this site allows
 * in one request, and are never held whole in memory here.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  let userId = knownTokens.get(getHeader(event, "authorization"));
  if (!userId) {
    const user = await discordIdentity(event);
    knownTokens.set(user.authorization, userId = user.id);
  }
  // A fast connection sends several pieces a second; the places below are the real limit.
  rateLimit(`share-chunk:${userId}`, 600);
  const query = getQuery(event);
  const ticket = uploadTicket(query.u), index = Number(query.i);
  if (!Number.isInteger(index) || index < 0 || index > 999_999) {
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  if (Number(getHeader(event, "content-length")) > SHARE_CHUNK_BYTES) {
    throw createError({
      statusCode: 413,
      statusMessage: "This piece is larger than agreed.",
    });
  }
  const body = getRequestWebStream(event);
  if (!body) {
    throw createError({ statusCode: 400, statusMessage: "This piece is empty." });
  }
  const release = uploadSlots.take(userId);
  // Stop sending to the worker when the browser goes away mid-piece.
  const stop = new AbortController();
  const gone = () => {
    if (!event.node.res.writableFinished) stop.abort();
  };
  event.node.res.once("close", gone);
  try {
    return await relayChunk(
      shareService(useRuntimeConfig(event)),
      { ticket, index, userId },
      body as ReadableStream<Uint8Array>,
      SHARE_CHUNK_BYTES,
      stop.signal,
    );
  } finally {
    event.node.res.off("close", gone);
    release();
  }
});
