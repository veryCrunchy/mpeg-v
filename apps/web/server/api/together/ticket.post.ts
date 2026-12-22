import { randomBytes } from "node:crypto";
import { readBoundedBody, rateLimit } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import { blockCheck } from "../../utils/channelPost";
import { TogetherError } from "../../utils/together";
import {
  admitToActivity,
  discordProfile,
  openRoomsAllowed,
  togetherHub,
} from "../../utils/togetherAccess";
import { togetherInvites } from "../../utils/togetherInvites";
import { serviceJson } from "../../utils/service";
import { testKept, togetherKeeper } from "../../utils/togetherKeeping";
import {
  activityRoom,
  INVITE_ENDED,
  keptTestRoom,
  messageRoom,
  openRoom,
} from "../../../utils/together/protocol";
import { validDiscordId } from "../../../utils/core/audioVideo";
import {
  isRoomKind,
  LEAST_UPLOAD,
  type RoomGrant,
} from "../../../utils/core/messageRoom";

/**
 * Hands out a short-lived ticket for one connection to the shared room of the
 * caller's Activity. The person is verified with Discord, and must be taking
 * part in that Activity by Discord's own record of it.
 *
 * With `message` the ticket is for the room of a board or document started
 * in chat. Which message a person may enter is the worker's record, written by
 * the bot when they pressed Join; the browser only says which of its own
 * entries it means. That room is opened from its last save before the ticket
 * is handed out.
 *
 * With `invite` the ticket is for the shared room an invite link was sent
 * from, which belongs to another Activity. The person stays in it only while
 * still taking part in the Activity they came through themselves.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  const config = useRuntimeConfig(event);
  let body: {
    instanceId?: unknown;
    message?: unknown;
    invite?: unknown;
    room?: unknown;
    name?: unknown;
    keep?: unknown;
    limit?: unknown;
  } | null;
  try {
    body = JSON.parse((await readBoundedBody(event, 1024)).toString("utf8"));
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  const hub = togetherHub(config);
  try {
    if (body?.room !== undefined) {
      // Rooms by name, with no sign-in: only where the operator turned them on.
      if (
        !openRoomsAllowed() || typeof body.room !== "string" ||
        !/^[\w-]{1,64}$/.test(body.room)
      ) throw new TogetherError(404, "This room cannot be opened.");
      rateLimit(`together:${event.node.req.socket.remoteAddress ?? "unknown"}`, 60);
      const guest = {
        id: `guest-${randomBytes(6).toString("hex")}`,
        name: typeof body.name === "string" ? body.name : "",
        avatar: null,
      };
      if (body.keep !== undefined) {
        // The test stand-in for a room that belongs to a message.
        if (!isRoomKind(body.keep)) {
          throw new TogetherError(400, "This room cannot be opened.");
        }
        const room = keptTestRoom(body.room);
        await togetherKeeper(config).enter({
          room,
          verified: false,
          id: body.room,
          kind: body.keep,
          channelId: "1",
          starterId: "1",
          limit: typeof body.limit === "number" && body.limit >= 1024
            ? body.limit
            : LEAST_UPLOAD,
          saved: testKept.saved(body.room),
        });
        return {
          ticket: hub.issue(room, guest, false, undefined, { kept: true }),
          path: "/api/together/socket",
        };
      }
      return {
        ticket: hub.issue(openRoom(body.room), guest, false),
        path: "/api/together/socket",
      };
    }
    const user = await discordIdentity(event);
    rateLimit(`together:${user.id}`, 30);
    const { instanceId, guildId } = await admitToActivity({
      instanceId: body?.instanceId,
      userId: user.id,
      botToken: config.discordBotToken,
      applicationId: config.public.discordClientId,
      blocked: config.preferencesUrl && config.preferencesToken
        ? blockCheck(config.preferencesUrl, config.preferencesToken)
        : undefined,
    });
    if (body?.message !== undefined) {
      if (!validDiscordId(body.message)) {
        throw new TogetherError(400, "This room cannot be opened.");
      }
      const grant = await serviceJson<RoomGrant>(
        config.preferencesUrl,
        config.preferencesToken,
        `/rooms/${body.message}/people/${user.id}`,
        "POST",
        { instanceId },
      );
      if (
        !validDiscordId(grant?.id) || !isRoomKind(grant.kind) ||
        !validDiscordId(grant.channelId) || !Array.isArray(grant.saved)
      ) throw new TogetherError(503, "Shared rooms are busy. Try again shortly.");
      const room = messageRoom(grant.id);
      await togetherKeeper(config).enter({ ...grant, room, verified: true });
      const place = grant.guildId ?? guildId;
      return {
        ticket: hub.issue(
          room,
          await discordProfile(user.id, user.authorization),
          true,
          { origin: "activity", ...(place ? { guildId: place } : {}) },
          // People reach one message from different calls; each stays only
          // while still taking part in the Activity they came through.
          { via: activityRoom(instanceId), kept: true },
        ),
        path: "/api/together/socket",
      };
    }
    const profile = await discordProfile(user.id, user.authorization);
    if (body?.invite !== undefined) {
      const invite = togetherInvites.find(body.invite);
      // Good while the room it names is still open: an invite is to people, not to an empty room.
      if (!invite || invite.message || hub.connections(invite.room) === undefined) {
        throw new TogetherError(410, INVITE_ENDED);
      }
      if (invite.room !== activityRoom(instanceId)) {
        return {
          ticket: hub.issue(
            invite.room,
            profile,
            true,
            { origin: "activity", ...(guildId ? { guildId } : {}) },
            { via: activityRoom(instanceId) },
          ),
          path: "/api/together/socket",
        };
      }
    }
    return {
      // A room behind an Activity is only ever entered from that Activity.
      ticket: hub.issue(activityRoom(instanceId), profile, true, {
        origin: "activity",
        ...(guildId ? { guildId } : {}),
      }),
      path: "/api/together/socket",
    };
  } catch (error) {
    if (error instanceof TogetherError) {
      throw createError({ statusCode: error.status, statusMessage: error.message });
    }
    throw error;
  }
});
