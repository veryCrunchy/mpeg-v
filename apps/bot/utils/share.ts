import { Authorization } from "@mpeg-v/utils";
import { createStringOption } from "seyfert";
import { ButtonStyle, MessageFlags } from "seyfert/lib/types/index.js";
import { readLimited } from "../../web/utils/core/streams.ts";
import {
  keepText,
  requestCardBody,
  type ShareLifetime,
  shareLifetimes,
  shareSize,
  shareText,
  validShareId,
} from "../../web/utils/core/share.ts";
import { siteUrl } from "utils/activity.ts";
import { cid } from "utils/customId.ts";
import { errorReply } from "utils/error.ts";
import { BlockedError } from "utils/generateVideo.ts";
import {
  begin,
  deliver,
  type DeliverContext,
  type PlaceContext,
  placement,
} from "utils/posting.ts";
import {
  button,
  container,
  link,
  notice,
  replaced,
  type Reply,
  reply,
  row,
  text,
} from "utils/ui.ts";

/** A refusal from the worker, in words that can be shown as they are. */
export class ShareRefused extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}
const noSite =
  "Files are uploaded on the MPEG-V website, which is not set up for this bot.";

/** Calls one of the worker's share routes. Blocked accounts get the same card as everywhere else. */
async function worker<T>(
  path: string,
  method: string,
  body?: unknown,
): Promise<T> {
  const unavailable = () =>
    new ShareRefused("unavailable", shareText.unavailable);
  const base = Deno.env.get("STREAM");
  if (!base || !Authorization) throw unavailable();
  let response: Response, data: { error?: unknown; code?: unknown } | undefined;
  try {
    const signal = AbortSignal.timeout(20_000);
    response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
      method,
      headers: { Authorization, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    data = JSON.parse(
      new TextDecoder().decode(
        response.body
          ? await readLimited(response.body, 64 * 1024, signal)
          : new Uint8Array(),
      ),
    );
  } catch {
    throw unavailable();
  }
  if (response.ok) return data as T;
  if (data?.code === "blocked") throw new BlockedError();
  // The worker writes its 4xx messages for the person who asked.
  if (
    response.status >= 400 && response.status < 500 &&
    typeof data?.error === "string" && typeof data.code === "string"
  ) throw new ShareRefused(data.code, data.error.slice(0, 300));
  throw unavailable();
}
const failure = (error: unknown): Reply =>
  error instanceof BlockedError
    ? errorReply(error)
    : notice(
      error instanceof ShareRefused ? error.message : shareText.unavailable,
      { tone: "error" },
    );

/** The parts of a command's context that sharing needs. */
export type ShareContext = PlaceContext & DeliverContext & {
  author: { id: string; username?: string; globalName?: string | null };
  channelId?: string;
  interaction: { token: string; applicationId?: string };
};
const named = (user: ShareContext["author"]) => ({
  id: user.id,
  name: user.globalName || user.username || "",
});
/**
 * What the worker needs to know about where a command was run. With
 * `announce`, it also gets the means to post the file's card there once the
 * file has arrived. Without, nothing is posted and the link is passed on by hand.
 */
function origin(ctx: ShareContext, site: string, announce: boolean) {
  return {
    owner: named(ctx.author),
    guildId: ctx.guildId,
    channelId: ctx.channelId,
    site: new URL(site).origin,
    ...(announce
      ? {
        followUp: {
          applicationId: ctx.interaction.applicationId,
          token: ctx.interaction.token,
        },
      }
      : {}),
  };
}
/**
 * Discord fills these in for each reader. `when` reads "in a day", so it only
 * follows a verb: "closes in a day". After "until", "after" or "by" the
 * sentence needs a moment instead, which `at` gives: "until 16 March, 14:05".
 */
const when = (time: number) => `<t:${Math.floor(time / 1000)}:R>`;
const at = (time: number) => `<t:${Math.floor(time / 1000)}:f>`;
const deletion = (keepSeconds: number, once: boolean) =>
  `Deleted after ${keepText(keepSeconds)}${
    once ? ", or after the first download" : ""
  }.`;

/** How long a file is kept and when it goes: the same two options on /share and /request. */
export const keepOptions = {
  expires: createStringOption({
    description: "How long the file is kept before it is deleted",
    choices: shareLifetimes.map((item) => ({
      name: item.label,
      value: item.key,
    })),
  }),
  delete: createStringOption({
    description: "Delete it after the first download, or only when it expires",
    choices: [
      { name: "After the first download", value: "once" },
      { name: "When it expires", value: "expiry" },
    ],
  }),
};
/** The two options as the worker takes them. Left out means the default for the place. */
export const keepChoices = (
  options: { expires?: string; delete?: string },
): ShareChoices => ({
  lifetime: options.expires as ShareLifetime | undefined,
  once: options.delete === undefined ? undefined : options.delete === "once",
});

export interface ShareChoices {
  lifetime?: ShareLifetime;
  /** Deleted after the first download. Left out, the worker decides by where the command was run. */
  once?: boolean;
}
interface CreatedShare {
  id: string;
  ticket: string;
  startBy: number;
  keepSeconds: number;
  once: boolean;
  maxFileBytes: number;
  announceUntil: number | null;
}
/** The sender's private card: where to upload, what happens to the file, and a way to take it back. */
export function shareCard(created: CreatedShare, uploadUrl: string): Reply {
  return reply([
    container([
      text(
        [
          "### Share a file",
          created.announceUntil
            ? "Upload it on the website. Its download link is posted here when the upload finishes."
            : "Upload it on the website. You get its download link there, to send yourself.",
          `-# Up to ${shareSize(created.maxFileBytes)}. ${
            deletion(created.keepSeconds, created.once)
          }`,
          `-# The upload link is for your account only and stops working ${
            when(created.startBy)
          }.${
            created.announceUntil
              ? ` An upload that finishes after ${
                at(created.announceUntil)
              } gives you a link to paste here yourself.`
              : ""
          }`,
        ].join("\n"),
      ),
      row(
        link("Upload a file", uploadUrl),
        button("Delete", cid("share", "del", created.id), ButtonStyle.Danger),
      ),
    ]),
  ], { ephemeral: true });
}
/**
 * Answers /share: makes the place for one file and shows the sender where to
 * upload it. That card is the sender's own business and stays private. The
 * file's card is the public part, posted once the file has arrived, unless
 * the server keeps the bot out of this channel.
 */
export async function shareReply(
  ctx: ShareContext,
  choices: ShareChoices = {},
): Promise<Reply> {
  const page = siteUrl("/share");
  if (!page) return notice(noSite);
  try {
    const created = await worker<CreatedShare>("/shares", "POST", {
      ...origin(ctx, page, !placement(ctx).ephemeral),
      lifetime: choices.lifetime,
      once: choices.once,
    });
    return shareCard(created, siteUrl("/share", { t: created.ticket })!);
  } catch (error) {
    return failure(error);
  }
}

export interface RequestChoices extends ShareChoices {
  note?: string;
  /** The one person who may answer. */
  from?: { id: string; username?: string; globalName?: string | null };
  /** Anyone who sees the card may download the file. */
  anyone?: boolean;
}
interface CreatedRequest {
  id: string;
  closesAt: number;
  keepSeconds: number;
  once: boolean;
  restricted: boolean;
  maxFileBytes: number;
}
/**
 * The public card of a request, as it is first posted. The worker draws the
 * same card again when files arrive, so both use the one layout.
 */
export function requestCard(
  created: CreatedRequest,
  request: { ownerId: string; fromId?: string; note?: string },
  site: string,
): Reply {
  return requestCardBody({
    id: created.id,
    ownerId: request.ownerId,
    askedOfId: request.fromId,
    note: request.note,
    maxFileBytes: created.maxFileBytes,
    closesAt: created.closesAt,
    restricted: created.restricted,
  }, site) as unknown as Reply;
}
/** The requester's private card: where the file will be, and a way to stop asking. */
export function requestOwnerCard(
  created: CreatedRequest,
  pageUrl: string,
  /** Set when the public card did not reach the chat, with the link to pass on. */
  unposted?: string,
): Reply {
  return reply([
    container([
      text(
        [
          "### Your file request",
          `The file shows up on the request page. ${
            deletion(created.keepSeconds, created.once)
          }`,
          unposted
            ? `The request could not be posted here. Send this link yourself:\n${unposted}`
            : "",
          `-# The request closes ${
            when(created.closesAt)
          }, or when its file has arrived.`,
        ].filter(Boolean).join("\n"),
      ),
      row(
        link("Open request", pageUrl),
        button("Close request", cid("share", "close", created.id)),
      ),
    ]),
  ], { ephemeral: true });
}
/**
 * Answers /request. The request is the command's own answer, posted where it
 * was asked for everyone to see. The card to manage it follows for the
 * requester alone, and so does any refusal. Where the server keeps the bot
 * out of the channel nothing is posted, and the requester gets the link to
 * pass on instead.
 */
export async function runRequest(
  ctx: ShareContext,
  choices: RequestChoices = {},
) {
  const place = placement(ctx);
  await begin(ctx, place);
  const page = siteUrl("/share");
  if (!page) return deliver(ctx, place, notice(noSite));
  let created: CreatedRequest;
  try {
    created = await worker<CreatedRequest>("/shares/requests", "POST", {
      ...origin(ctx, page, !place.ephemeral),
      askedOf: choices.from ? named(choices.from) : undefined,
      note: choices.note,
      lifetime: choices.lifetime,
      once: choices.once,
      restricted: choices.anyone === undefined ? undefined : !choices.anyone,
    });
  } catch (error) {
    return deliver(ctx, place, failure(error));
  }
  const upload = siteUrl("/share", { r: created.id })!;
  const manage = siteUrl("/share", { m: created.id })!;
  let posted = false;
  if (!place.ephemeral) {
    try {
      const message = await deliver(
        ctx,
        place,
        requestCard(created, {
          ownerId: ctx.author.id,
          fromId: choices.from?.id,
          note: choices.note,
        }, new URL(page).origin),
      ) as { id?: string; flags?: number } | undefined;
      // Where a person may not post through apps, Discord shows the card to them alone.
      posted = !((message?.flags ?? 0) & MessageFlags.Ephemeral);
      // The worker updates this card when a file arrives, and links back to it.
      if (posted && message?.id) {
        await worker(`/shares/requests/${created.id}/posted`, "POST", {
          userId: ctx.author.id,
          messageId: message.id,
        }).catch(() => {});
      }
    } catch {
      // Told on the private card below. The unanswered response is not left hanging.
      try {
        await ctx.deleteResponse();
      } catch { /* Already gone. */ }
    }
  }
  return deliver(
    ctx,
    place,
    requestOwnerCard(created, manage, posted ? undefined : upload),
  );
}

interface ButtonContext {
  author: { id: string };
  deferUpdate(): unknown;
  editResponse(body: Reply): unknown;
}
/**
 * The buttons on the private cards: delete a shared file, or the place
 * waiting for one, and close a request. The worker checks whose it is.
 */
export async function shareButton(
  ctx: ButtonContext,
  [action, id]: string[],
) {
  if (!validShareId(id) || (action !== "del" && action !== "close")) return;
  await ctx.deferUpdate();
  let body: Reply;
  try {
    if (action === "del") {
      await worker(`/shares/files/${id}?userId=${ctx.author.id}`, "DELETE");
      body = notice("Deleted. Its link no longer works.", { tone: "success" });
    } else {
      await worker(`/shares/requests/${id}/close`, "POST", {
        userId: ctx.author.id,
      });
      const page = siteUrl("/share", { m: id });
      body = notice(
        "Closed. A file that already arrived stays until it expires or you delete it.",
        { tone: "success", buttons: page ? [link("Open request", page)] : [] },
      );
    }
  } catch (error) {
    body = failure(error);
  }
  return ctx.editResponse(replaced(body));
}
