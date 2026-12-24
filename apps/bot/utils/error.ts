import { MessageFlags } from "seyfert/lib/types/index.js";
import { BlockedError } from "utils/generateVideo.ts";
import { siteUrl } from "utils/activity.ts";
import { link, notice, type Reply, send } from "utils/ui.ts";
import { reportInteractionError } from "utils/errors.ts";

const SUPPORT = "https://discord.gg/UeZ3KEbUUm";

/** The card shown when a command fails. A blocked account or server is told how to ask for a review. */
export function errorReply(error: unknown, removedAt?: number): Reply {
  const err = error instanceof Error
    ? error
    : new Error("Something went wrong", { cause: error });
  const blocked = err instanceof BlockedError;
  const terms = siteUrl("/terms");
  return notice(typeof err.cause === "string" ? err.cause : "", {
    title: err.message.slice(0, 200),
    tone: "error",
    hint: [
      blocked
        ? "If you think this is a mistake, ask for a review in the support server."
        : "",
      removedAt ? `This message is removed <t:${removedAt}:R>.` : "",
    ].filter(Boolean).join(" ") || undefined,
    buttons: blocked
      ? [
        link("Ask for a review", SUPPORT),
        ...(terms ? [link("Terms of service", terms)] : []),
      ]
      : [link("Get help", SUPPORT)],
  });
}

interface ErrorContext {
  interaction?: { replied?: boolean };
  // What the error log names the failure by, where the context has it.
  fullCommandName?: string;
  customId?: string;
  isMenu?: () => boolean;
  author?: { id?: string };
  guildId?: string;
  channelId?: string;
  editOrReply(body: Reply, fetchReply?: boolean): unknown;
  deleteResponse?(): Promise<unknown>;
}
export const handleError = async (ctx: ErrorContext, error: unknown) => {
  // A blocked account being turned away is the bot working, not failing.
  if (!(error instanceof BlockedError)) reportInteractionError(ctx, error);
  const removedAt = Math.round(Date.now() / 1000 + 15);
  const publicReply = async () => {
    const message = await ctx.editOrReply(
      { ...errorReply(error, removedAt), flags: MessageFlags.IsComponentsV2 },
      true,
    ) as { flags?: number } | undefined;
    // A reply that turned out private stays until the person dismisses it.
    if ((message?.flags ?? 0) & MessageFlags.Ephemeral) {
      await send(ctx, errorReply(error));
      return;
    }
    setTimeout(() => void ctx.deleteResponse?.().catch(() => {}), 15_000);
  };
  // Nothing sent yet: answer privately. Otherwise the visibility is already fixed.
  if (!ctx.interaction?.replied) return send(ctx, errorReply(error));
  return publicReply();
};
