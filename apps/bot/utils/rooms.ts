import { ButtonStyle, MessageFlags } from "seyfert/lib/types/index.js";
import {
  cleanRoomName,
  isRoomKind,
  kindName,
  LEAST_UPLOAD,
  readRoomCard,
  type RoomCard,
  roomCard,
  type RoomKind,
  type RoomRecordInput,
  savedFileUrl,
  savedPicture,
  savedWork,
} from "../../web/utils/core/messageRoom.ts";
import { validDiscordId } from "../../web/utils/core/audioVideo.ts";
import {
  activityEnabled,
  launchActivity,
  toolboxReply,
} from "utils/activity.ts";
import { cid, parseCid } from "utils/customId.ts";
import { errorReply } from "utils/error.ts";
import { BlockedError } from "utils/generateVideo.ts";
import { type PlaceContext, placement } from "utils/posting.ts";
import {
  type MessageLike,
  messageFiles,
  rawComponents,
} from "utils/resultFiles.ts";
import {
  button,
  container,
  customIds,
  edited,
  failureText,
  notice,
  type Reply,
  reply,
  row,
  text,
  type TopLevel,
} from "utils/ui.ts";
import { workerJson } from "utils/worker.ts";

/**
 * Boards and documents started in chat. The message the bot posts is the
 * room: its Join button opens the Activity straight into it, and the website
 * saves the work back into the same message.
 */

const failed = "This could not be opened right now. Try again shortly.";
type Launchable = Parameters<typeof launchActivity>[0];
interface Where {
  author: { id: string };
  guildId?: string;
  channelId?: string;
  interaction: Launchable["interaction"] & { attachmentSizeLimit?: number };
}
// A card only its starter sees is private from the first response on.
const card = (body: RoomCard): Reply =>
  reply(roomCard(body) as TopLevel[], { ephemeral: body.hidden });
const isHidden = (message: unknown) =>
  Boolean(
    Number((message as { flags?: unknown } | undefined)?.flags) &
      MessageFlags.Ephemeral,
  );
const record = (
  ctx: Where,
  kind: RoomKind,
  starterId: string,
  hidden: boolean,
): Omit<RoomRecordInput, "saved"> => ({
  kind,
  channelId: ctx.channelId!,
  ...(ctx.guildId ? { guildId: ctx.guildId } : {}),
  starterId,
  limit: ctx.interaction.attachmentSizeLimit ?? LEAST_UPLOAD,
  ...(hidden ? { hidden } : {}),
});

export interface StartContext extends Where {
  write(body: Reply, withResponse?: boolean): unknown;
  editResponse(body: Reply): unknown;
}
/** `/board` and `/document`: posts the message that others join from. */
export async function startRoom(
  ctx: StartContext & PlaceContext,
  kind: RoomKind,
  given: unknown,
) {
  if (!activityEnabled()) return ctx.write(toolboxReply(false));
  if (!validDiscordId(ctx.channelId)) return ctx.write(notice(failed));
  // Asked before anything public is posted. No answer refuses.
  try {
    const answers = await Promise.all(
      ([["user", ctx.author.id], ["guild", ctx.guildId]] as const).map(
        ([scope, id]) =>
          id
            ? workerJson<{ blocked?: unknown }>(
              `/blocks/${scope}/${id}`,
              "GET",
              undefined,
              failed,
              1_500,
            )
            : { blocked: false },
      ),
    );
    if (answers.some((answer) => answer.blocked !== false)) {
      return ctx.write(errorReply(new BlockedError()));
    }
  } catch (error) {
    return ctx.write(notice(failureText(error, failed), { tone: "error" }));
  }
  const name = cleanRoomName(given) || kindName(kind);
  // The card is the command's own answer: for everyone, unless the server
  // keeps the bot out of this channel. Then its starter alone gets it.
  let hidden = placement(ctx).ephemeral;
  const shown = () => card({ kind, name, starterId: ctx.author.id, hidden });
  const sent = await ctx.write(shown(), true) as
    | { id?: string; flags?: number }
    | undefined;
  // Discord itself hides the answer where this person may not use apps in public.
  const forced = !hidden && isHidden(sent);
  hidden ||= forced;
  try {
    if (!validDiscordId(sent?.id)) throw new Error(failed);
    await workerJson(
      `/rooms/${sent.id}/people/${ctx.author.id}`,
      "PUT",
      {
        ...record(ctx, kind, ctx.author.id, hidden),
        saved: [],
        name,
        // Lets the website save into this message where the bot is no member.
        ...(hidden ? {} : { token: ctx.interaction.token }),
        started: true,
      } satisfies RoomRecordInput,
      failed,
    );
    if (forced) await ctx.editResponse(edited(shown()));
  } catch (error) {
    // A Join button that leads nowhere is worse than no message.
    await ctx.editResponse({
      ...notice(failureText(error, failed), { tone: "error" }),
      flags: MessageFlags.IsComponentsV2,
    });
  }
}

type Opening = Where & Launchable;
interface Pressed extends Where, Launchable {
  member?: { permissions?: unknown };
  deferUpdate(): unknown;
  editResponse(body: Reply): unknown;
  interaction: Where["interaction"] & {
    message?: MessageLike;
    followup(body: Reply): unknown;
  };
}
/** What the message holds from its last save, as Discord lists it now. */
const savedFiles = (message: MessageLike | undefined) =>
  messageFiles(message).flatMap((file) =>
    savedFileUrl(file.url)
      ? [{ url: file.url, name: file.filename, size: file.size ?? 0 }]
      : []
  );

/**
 * Join: notes that this person may enter the message's room, then launches
 * the Activity, which asks the worker where to go. Discord allows three
 * seconds for the launch, so the note has a short deadline of its own.
 */
async function join(
  ctx: Opening,
  message: MessageLike | undefined,
  kind: RoomKind,
  starterId: string,
): Promise<boolean> {
  const tell = async (body: Reply) => {
    await ctx.write(body);
    return false;
  };
  if (!activityEnabled()) return tell(toolboxReply(false));
  if (!validDiscordId(message?.id) || !validDiscordId(ctx.channelId)) {
    return tell(notice(failed));
  }
  const path = `/rooms/${message.id}/people/${ctx.author.id}`;
  const name = readRoomCard(rawComponents(message))?.name;
  try {
    await workerJson(
      path,
      "PUT",
      {
        ...record(ctx, kind, starterId, isHidden(message)),
        saved: savedFiles(message),
        ...(name ? { name } : {}),
      } satisfies RoomRecordInput,
      failed,
      2_000,
    );
  } catch (error) {
    return tell(notice(failureText(error, failed), { tone: "error" }));
  }
  const launched = await launchActivity(ctx);
  // Nothing should stay waiting if the workspace did not open.
  if (!launched) await workerJson(path, "DELETE").catch(() => {});
  return launched;
}

/**
 * The room a message leads to: one of this bot's own cards that still has its
 * Join button. Any app can write a button id like ours, so the sender counts.
 */
export function roomOf(
  message: MessageLike | undefined,
  applicationId: string | undefined,
): { kind: RoomKind; starterId: string } | undefined {
  if (
    !message || !applicationId ||
    message.author?.id !== applicationId &&
      message.applicationId !== applicationId
  ) return undefined;
  for (const id of customIds(rawComponents(message))) {
    const parsed = parseCid(id);
    const [action, kind, starterId] = parsed?.args ?? [];
    if (
      parsed?.route === "room" && action === "join" && isRoomKind(kind) &&
      validDiscordId(starterId)
    ) return { kind, starterId };
  }
  return undefined;
}
/** "Open in MPEG-V" on a card: the same as pressing its Join button. */
export const openRoom = (
  ctx: Opening,
  message: MessageLike,
  room: { kind: RoomKind; starterId: string },
) => join(ctx, message, room.kind, room.starterId);

const manages = (ctx: Pressed) =>
  Boolean(
    (ctx.member?.permissions as { has?(bits: string[]): boolean } | undefined)
      ?.has?.(["ManageMessages"]),
  );
/**
 * End: nobody joins after this. The Join button goes and the last save stays
 * on the message. The website closes the room and saves once more if it can.
 */
async function end(ctx: Pressed, kind: RoomKind, starterId: string) {
  if (ctx.author.id !== starterId && !manages(ctx)) {
    return ctx.write(notice(
      "Only the person who started this, or someone who can manage messages, can end it.",
    ));
  }
  const message = ctx.interaction.message;
  if (!validDiscordId(message?.id)) return ctx.write(notice(failed));
  await ctx.deferUpdate();
  try {
    await workerJson(
      `/rooms/${message.id}/end`,
      "POST",
      { token: ctx.interaction.token },
      failed,
    );
  } catch {
    // The room would go on saving a Join button back onto the message.
    return ctx.interaction.followup(
      notice("This could not be ended right now. Try again shortly.", {
        tone: "error",
      }),
    );
  }
  const read = readRoomCard(rawComponents(message)), files = savedFiles(message);
  const picture = savedPicture(files);
  const ended = (byName: boolean): Reply => ({
    ...card({
      kind,
      name: read?.name || kindName(kind),
      starterId,
      savedAt: read?.savedAt,
      file: savedWork(files, kind)?.name,
      ...(byName ? { picture: picture?.name } : {}),
      ended: true,
    }),
    flags: MessageFlags.IsComponentsV2,
  });
  try {
    return await ctx.editResponse(ended(true));
  } catch {
    // Without the picture if Discord will not show it again by name.
    return await ctx.editResponse(ended(false));
  }
}

/** Handles `mv:room:<action>:<kind>:<starter>`. */
export function roomPressed(ctx: Pressed, [action, kind, starterId]: string[]) {
  if (!isRoomKind(kind) || !validDiscordId(starterId)) return;
  if (action === "join") {
    return join(ctx, ctx.interaction.message, kind, starterId);
  }
  if (action === "end") return end(ctx, kind, starterId);
}

/**
 * `/activity invite:true`: a public card with a Join button. Everyone who
 * presses it in this chat lands in the same Activity. Where the bot may not
 * post, the person is told how to invite from inside instead.
 */
export function inviteReply(ctx: PlaceContext & { author: { id: string } }): Reply {
  if (placement(ctx).ephemeral) {
    return notice(
      "MPEG-V may not post in this channel. Open the workspace and use Invite there.",
      { buttons: [button("Open workspace", cid("launch"), ButtonStyle.Primary)] },
    );
  }
  const userId = ctx.author.id;
  return reply([
    container([
      text(
        `### MPEG-V workspace\n<@${userId}> invites you to work on files together. Press Join.`,
      ),
      row(button("Join", cid("launch"), ButtonStyle.Primary)),
    ]),
  ]);
}
