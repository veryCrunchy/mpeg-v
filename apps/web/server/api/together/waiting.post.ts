import { readBoundedBody, rateLimit } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import { blockCheck } from "../../utils/channelPost";
import { serviceJson } from "../../utils/service";
import { TogetherError } from "../../utils/together";
import { admitToActivity, togetherHub } from "../../utils/togetherAccess";
import { togetherInvites } from "../../utils/togetherInvites";
import { activityRoom } from "../../../utils/together/protocol";
import { validDiscordId } from "../../../utils/core/audioVideo";
import { isRoomKind } from "../../../utils/core/messageRoom";

/**
 * Tells the Activity which board or document to open: the one this person
 * pressed Join for in chat, or the one someone else in the same Activity is
 * working on. Answers `{ room: null }` when there is none.
 *
 * `invite` is the code of the invite link this Activity was opened from. It
 * leads to the room the link was sent from, even though that room belongs to
 * another Activity. `shared` in the answer means the plain shared room is the
 * place to be: the one of this Activity, or with `invite` the one the code
 * names, which the ticket request then asks for.
 */
type Waiting = { id?: unknown; kind?: unknown; name?: unknown } | null;
function shown(room: Waiting) {
  if (!room || !validDiscordId(room.id) || !isRoomKind(room.kind)) return null;
  return {
    id: room.id,
    kind: room.kind,
    name: typeof room.name === "string" ? room.name.slice(0, 60) : "",
  };
}
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const user = await discordIdentity(event);
  rateLimit(`together-waiting:${user.id}`, 30);
  const config = useRuntimeConfig(event);
  let body: { instanceId?: unknown; invite?: unknown } | null;
  try {
    body = JSON.parse((await readBoundedBody(event, 512)).toString("utf8"));
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  let instanceId: string;
  try {
    // Sharing an Activity with someone is what lets a person follow them into
    // a room, so taking part is checked with Discord before the worker is asked.
    ({ instanceId } = await admitToActivity({
      instanceId: body?.instanceId,
      userId: user.id,
      botToken: config.discordBotToken,
      applicationId: config.public.discordClientId,
      blocked: config.preferencesUrl && config.preferencesToken
        ? blockCheck(config.preferencesUrl, config.preferencesToken)
        : undefined,
    }));
  } catch (error) {
    if (error instanceof TogetherError) {
      throw createError({ statusCode: error.status, statusMessage: error.message });
    }
    throw error;
  }
  const hub = togetherHub(config);
  const invite = togetherInvites.find(body?.invite);
  if (invite?.message) {
    try {
      const asked = shown((await serviceJson<{ room: Waiting }>(
        config.preferencesUrl,
        config.preferencesToken,
        `/rooms/${invite.message}/invited/${user.id}`,
        "POST",
        {},
      )).room);
      if (asked) return { room: asked };
    } catch { /* Ended since, or out of reach: the usual answer follows. */ }
  } else if (invite && hub.connections(invite.room) !== undefined) {
    return {
      room: null,
      shared: invite.room === activityRoom(instanceId) ? {} : { invite: body?.invite },
    };
  }
  const room = shown((await serviceJson<{ room: Waiting }>(
    config.preferencesUrl,
    config.preferencesToken,
    `/rooms/waiting/${user.id}`,
    "POST",
    { instanceId },
  )).room);
  if (room) return { room };
  // Others are in this Activity's shared room and this person is not yet.
  const there = hub.people(activityRoom(instanceId));
  return {
    room: null,
    ...(there.length && !there.some((person) => person.id === user.id)
      ? { shared: {} }
      : {}),
  };
});
