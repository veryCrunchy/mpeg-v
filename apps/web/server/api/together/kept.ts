import { readBoundedBody } from "../../utils/files";
import { openRoomsAllowed, togetherHub } from "../../utils/togetherAccess";
import { testKept, togetherKeeper } from "../../utils/togetherKeeping";
import { CloseCode, keptTestRoom } from "../../../utils/together/protocol";

/**
 * Test machines only, and 404 anywhere else: looks at what a kept test room
 * last saved, and makes the server forget the room or refuse its saves, so
 * reopening from a save can be tried without Discord.
 *
 *   GET  ?room=name             what the stand-in message holds
 *   GET  ?room=name&file=name   one of its files
 *   POST { room, action }       "drop" | "flush" | "expire" | "accept" | "clear"
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  if (!openRoomsAllowed()) throw createError({ statusCode: 404 });
  const config = useRuntimeConfig(event);
  const named = (value: unknown) => {
    if (typeof value !== "string" || !/^[\w-]{1,64}$/.test(value)) {
      throw createError({ statusCode: 400, statusMessage: "Invalid request." });
    }
    return value;
  };
  if (event.method === "GET") {
    const query = getQuery(event), room = named(query.room);
    const message = testKept.message(room);
    if (typeof query.file === "string") {
      const file = message?.files.find((item) => item.name === query.file);
      if (!file) throw createError({ statusCode: 404 });
      setHeader(event, "Content-Type", file.type);
      return file.bytes;
    }
    return {
      unsaved: togetherKeeper(config).unsaved(keptTestRoom(room)),
      message: message
        ? {
          card: message.card,
          files: message.files.map((file) => ({
            name: file.name,
            type: file.type,
            size: file.bytes.length,
          })),
        }
        : null,
    };
  }
  if (event.method !== "POST") throw createError({ statusCode: 405 });
  const body = JSON.parse((await readBoundedBody(event, 512)).toString("utf8"));
  const room = named(body?.room), key = keptTestRoom(room);
  if (body.action === "flush") await togetherKeeper(config).flush();
  else if (body.action === "drop") {
    // As after a restart: connections are cut, and the room is gone.
    togetherHub(config).close(key, CloseCode.idle, "Dropped for a test.");
  } else if (body.action === "expire") testKept.refuse(room, "expired");
  else if (body.action === "accept") testKept.refuse(room, undefined);
  else if (body.action === "clear") testKept.clear(room);
  else throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  return { done: true };
});
