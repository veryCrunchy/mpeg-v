import { MessageFlags } from "seyfert/lib/types/index.js";
import { type Reply, remember, send } from "utils/ui.ts";

/**
 * Results are for everyone in the conversation. A command's answer is posted
 * where it was asked, and an answer about a message is posted as a reply to
 * that message. What is one person's business stays private: settings,
 * mistakes and failures, and anything asked for with `private`. Where a server
 * has not let the bot post in a channel, answers there are private as well.
 */
export interface Placement {
  /** Whether results are shown only to the person who asked. */
  ephemeral: boolean;
  /** The message a public result is posted under. */
  replyTo?: Target;
  /** Set once the command's own response holds an answer, or has been removed. */
  used?: boolean;
}
export interface Target {
  id: string;
  channelId: string;
}

export interface PlaceContext {
  guildId?: string;
  interaction?: {
    /** What the bot may do in this channel. */
    appPermissions?: unknown;
    /** Where the command was used: 0 a server, 1 the bot's direct messages, 2 other private chats. */
    context?: number;
    /** Who installed the app here. Key "0" means the server did, so the bot is a member. */
    authorizingIntegrationOwners?: Record<string, unknown>;
    channel?: { isThread?(): boolean };
  };
}
const BOT_DM = 1;

/** Decides where a command's results go. Asked once, before the first response. */
export function placement(
  ctx: PlaceContext,
  options: { private?: boolean; target?: Target } = {},
): Placement {
  if (options.private) return { ephemeral: true };
  const interaction = ctx.interaction;
  const member = Boolean(
    ctx.guildId && interaction?.authorizingIntegrationOwners &&
      "0" in interaction.authorizingIntegrationOwners,
  );
  if (member) {
    const granted = interaction?.appPermissions as
      | { has?(bits: string[]): boolean }
      | undefined;
    const may = (...bits: string[]) => Boolean(granted?.has?.(bits));
    const writes = interaction?.channel?.isThread?.()
      ? "SendMessagesInThreads"
      : "SendMessages";
    // A server that keeps the bot out of a channel gets nothing posted there.
    if (!may("ViewChannel", writes, "AttachFiles")) return { ephemeral: true };
    return {
      ephemeral: false,
      replyTo: options.target && may("ReadMessageHistory")
        ? options.target
        : undefined,
    };
  }
  // Installed by a person only: the bot cannot write here itself, so the
  // command's own response carries the result. In its own direct messages it can.
  return {
    ephemeral: false,
    replyTo: interaction?.context === BOT_DM ? options.target : undefined,
  };
}

/** A reply under a message does not ping whoever wrote it. */
const quiet = { parse: [] as never[], replied_user: false };
const isPrivate = (body: Reply) => Boolean(body.flags & MessageFlags.Ephemeral);
const privately = (body: Reply): Reply => ({
  ...body,
  flags: body.flags | MessageFlags.Ephemeral,
});

export interface DeliverContext {
  interaction: {
    replied?: boolean;
    followup(body: Reply): unknown;
  };
  deferReply(ephemeral?: boolean): unknown;
  editOrReply(body: Reply): unknown;
  deleteResponse(): Promise<unknown> | unknown;
  client?: {
    messages?: {
      // The library's own type for a message body; nothing here depends on it.
      write(channelId: string, body: never): unknown;
    };
    logger?: { warn(message: string): unknown };
  };
}
/**
 * The first response. It is private when the command is, and also when the
 * result will be a reply under a message: then it only says "working" to the
 * person who asked, and goes away once the reply is posted.
 */
export const begin = (ctx: DeliverContext, place: Placement) =>
  ctx.deferReply(place.ephemeral || Boolean(place.replyTo));

/** Why Discord refused, without anything of the card itself. */
const refusal = (error: unknown) => {
  const { status, code, message } = (error ?? {}) as Record<string, unknown>;
  return [status, code, typeof message === "string" ? message.slice(0, 300) : ""]
    .filter((part) => part !== undefined && part !== "").join(" ");
};
const gone = async (ctx: DeliverContext) => {
  try {
    await ctx.deleteResponse();
  } catch {
    // Already removed, or never shown: either way nothing is left behind.
  }
};

/**
 * Shows one answer of a command that was started with `begin`. A body marked
 * private is only ever shown to the person who asked, which is how failures
 * stay out of the channel; everything else goes where `place` says.
 */
export async function deliver(
  ctx: DeliverContext,
  place: Placement,
  body: Reply,
) {
  const hidden = place.ephemeral || Boolean(place.replyTo);
  if (place.replyTo && !isPrivate(body) && ctx.client?.messages) {
    try {
      const sent = await ctx.client.messages.write(place.replyTo.channelId, {
        ...body,
        allowed_mentions: quiet,
        message_reference: {
          message_id: place.replyTo.id,
          fail_if_not_exists: false,
        },
      } as never);
      remember(sent, body);
      if (!place.used) {
        place.used = true;
        await gone(ctx);
      }
      return sent;
    } catch (error) {
      // The person who asked still gets the result, where only they see it.
      ctx.client.logger?.warn(
        `A result could not be posted as a reply: ${refusal(error)}`,
      );
    }
  }
  if (hidden) body = privately(body);
  if (place.used) {
    const sent = await ctx.interaction.followup(body);
    remember(sent, body);
    return sent;
  }
  place.used = true;
  if (isPrivate(body) && !hidden) {
    // A response everyone can see cannot be made private: it is removed and
    // the answer follows for one person.
    await gone(ctx);
    const sent = await ctx.interaction.followup(body);
    remember(sent, body);
    return sent;
  }
  return send(ctx, body);
}
