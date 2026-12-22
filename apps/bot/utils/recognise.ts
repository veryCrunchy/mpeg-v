import { Authorization } from "@mpeg-v/utils";
import { AttachmentBuilder } from "seyfert";
import { readLimited } from "../../web/utils/core/streams.ts";
import {
  confidenceText,
  parseRecognition,
  type Recognition,
  type RecogniseFailure,
  recogniseFailures,
  releasedText,
  releaseSummary,
  type SongCover,
  songLength,
  type SongLink,
  type SongMatch,
  songText,
  sourcesText,
  unsure,
} from "../../web/utils/core/song.ts";
import { cid } from "utils/customId.ts";
import { errorReply } from "utils/error.ts";
import { fileJobs, JobCancelled, type JobContext } from "utils/fileJobs.ts";
import { BlockedError } from "utils/generateVideo.ts";
import { convertible } from "utils/menus.ts";
import { serviceEmoji } from "utils/serviceEmojis.ts";
import {
  button,
  container,
  link,
  notice,
  plain,
  type Reply,
  reply,
  row,
  section,
  separator,
  text,
  thumbnail,
} from "utils/ui.ts";

export interface SongFile {
  filename: string;
  url: string;
  size: number;
}
/** The first attachment with sound in it: audio, or a video's audio track. */
export function songFile<T extends { filename: string }>(
  attachments: readonly T[],
): T | undefined {
  return attachments.find((file) => convertible(file.filename));
}

/** A recognition that did not happen, with the reason the worker gave. */
export class RecogniseFailed extends Error {
  constructor(public code: RecogniseFailure, message: string) {
    super(message);
  }
}
const fallback: Partial<Record<RecogniseFailure, string>> = {
  not_set_up: songText.notSetUp,
  busy: songText.busy,
  limit: songText.limit,
};

/**
 * Asks the worker which song is in a Discord attachment, for the caller. The
 * worker downloads the file itself; the bot never holds it.
 */
export async function recogniseSong(
  ctx: JobContext,
  file: SongFile,
  source: "slash" | "menu",
): Promise<Recognition> {
  let controller: AbortController | undefined;
  try {
    // One job at a time for each person, shared with the file tools.
    try {
      controller = fileJobs.start(ctx.author.id);
    } catch (error) {
      throw new RecogniseFailed("busy", (error as Error).message);
    }
    if (file.size > 100 * 1024 * 1024) {
      throw new RecogniseFailed("invalid", "Choose a file up to 100 MiB.");
    }
    const base = Deno.env.get("STREAM");
    if (!base || !Authorization) {
      throw new RecogniseFailed("unavailable", songText.unavailable);
    }
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(100_000),
    ]);
    let response: Response, bytes: Uint8Array;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}/recognise`, {
        method: "POST",
        headers: { Authorization, "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          url: file.url,
          name: file.filename,
          source,
          actor: {
            userId: ctx.author.id,
            guildId: ctx.guildId,
            channelId: ctx.channelId,
          },
        }),
      });
      bytes = response.body
        // Room for the cover art, which travels inside the answer.
        ? await readLimited(response.body, 768 * 1024, signal)
        : new Uint8Array();
    } catch {
      throw new RecogniseFailed("unavailable", songText.unavailable);
    }
    let body: { error?: unknown; code?: unknown } | undefined;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch { /* Handled below as an answer that cannot be used. */ }
    if (response.ok) {
      try {
        return parseRecognition(body);
      } catch {
        throw new RecogniseFailed("unavailable", songText.unavailable);
      }
    }
    if (response.status === 403) throw new BlockedError();
    const code = recogniseFailures.find((item) => item === body?.code) ??
      "unavailable";
    // The worker writes its 4xx messages for the person who asked.
    const message = response.status >= 400 && response.status < 500 &&
        typeof body?.error === "string"
      ? body.error.slice(0, 300)
      : fallback[code] ?? songText.unavailable;
    throw new RecogniseFailed(code, message);
  } catch (error) {
    if (controller?.signal.aborted) throw new JobCancelled();
    throw error;
  } finally {
    if (controller) fileJobs.finish(ctx.author.id, controller);
  }
}

interface CardOptions {
  /** Name of the file that was listened to. */
  filename: string;
  /** Who may remove the card when it is public. */
  ownerId: string;
  ephemeral: boolean;
  /** Link to the message the file is on, for a card that is not a reply to it. */
  jumpUrl?: string;
}
const removal = (options: CardOptions) =>
  button(options.ephemeral ? "Dismiss" : "Delete", cid("del", options.ownerId));
const by = (match: SongMatch) =>
  match.artists.length ? match.artists.map((name) => plain(name)).join(", ") : "";

const coverNames: Record<SongCover["type"], string> = {
  "image/jpeg": "cover.jpg",
  "image/png": "cover.png",
  "image/webp": "cover.webp",
};
/** The cover as an upload, so Discord shows it without fetching it anywhere. */
function coverFile(cover: SongCover): AttachmentBuilder | undefined {
  try {
    return new AttachmentBuilder({
      filename: coverNames[cover.type],
      type: "buffer",
      resolvable: Uint8Array.from(
        atob(cover.data),
        (character) => character.charCodeAt(0),
      ),
    });
  } catch {
    return undefined;
  }
}

const DOT = "  ·  ";
/** Link buttons in rows of even length: three fit side by side on a phone. */
function linkRows(links: SongLink[]) {
  const shown = links.slice(0, 9);
  const size = shown.length <= 3 ? 3 : Math.min(3, Math.ceil(shown.length / 2));
  const rows = [];
  for (let from = 0; from < shown.length; from += size) {
    rows.push(row(
      ...shown.slice(from, from + size).map((item) =>
        link(item.label, item.url, serviceEmoji(item.service))
      ),
    ));
  }
  return rows;
}

/**
 * The answer card, read from the top: which song it is, beside its cover;
 * what is known about the recording; where to hear it; and in small print how
 * the answer was found.
 */
export function songCard(result: Recognition, options: CardOptions): Reply {
  const [match, ...others] = result.matches;
  // Nothing to show the channel: only the person who asked hears of it.
  if (!match) return noMatchCard(result, { ...options, ephemeral: true });
  const cover = match.cover && coverFile(match.cover);
  const from = releaseSummary(match).map((part) => plain(part, 120));
  const heading = [
    `## ${plain(match.title, 200)}`,
    by(match) ? `**${by(match)}**` : "",
    from.length ? `-# ${from.join(DOT)}` : "",
  ].filter(Boolean).join("\n");
  // The year is already under the title; a full date says more.
  const dated = match.released && match.released.length > 4
    ? releasedText(match.released)
    : "";
  const details = [
    match.durationSeconds !== undefined ? `**${songLength(match.durationSeconds)}**` : "",
    match.genre ? plain(match.genre, 80) : "",
    dated && `Released ${dated}`,
    match.explicit ? "Explicit" : "",
  ].filter(Boolean).join(DOT);
  const small = [
    match.label ? `Label **${plain(match.label, 120)}**` : "",
    // Codes are checked letters and digits, so they are safe as code.
    match.isrc ? `ISRC \`${match.isrc}\`` : "",
    match.startsAt !== undefined
      ? `This file starts ${songLength(match.startsAt)} into the song`
      : "",
  ].filter(Boolean).join(DOT);
  const about = [details, small && `-# ${small}`].filter(Boolean).join("\n");
  const links = linkRows(match.links);
  return reply([
    container([
      cover
        ? section(
          heading,
          thumbnail(
            coverNames[match.cover!.type],
            `Cover of ${match.album ?? match.title}`,
          ),
        )
        : text(heading),
      about && separator(),
      about && text(about),
      // A doubtful match says so before anyone follows a link.
      unsure(match) && text(`**${confidenceText(match)}**`),
      links.length > 0 && separator(),
      ...links,
      separator(),
      text(
        [
          unsure(match) ? "" : confidenceText(match),
          `Listened to **${plain(options.filename)}**${
            options.jumpUrl ? ` in [this message](${options.jumpUrl})` : ""
          }`,
        ].filter(Boolean).map((line) => `-# ${line}`).join("\n"),
      ),
      others.length > 0 && text(
        `-# Could also be: ${
          others.map((other) =>
            `${plain(other.title, 80)}${by(other) ? ` by ${by(other)}` : ""}`
          ).join("; ")
        }`,
      ),
      row(removal(options)),
    ]),
  ], { ephemeral: options.ephemeral, files: cover ? [cover] : [] });
}
export function noMatchCard(
  result: Pick<Recognition, "asked">,
  options: CardOptions,
): Reply {
  const asked = sourcesText(result.asked);
  return notice(`Nothing matched **${plain(options.filename)}**.`, {
    title: "No match",
    hint: `${asked ? `${asked} did not know it. ` : ""}${songText.noMatchHint}`,
    buttons: [removal(options)],
    ephemeral: options.ephemeral,
  });
}
/** Why there is no answer. Blocked accounts get the same card as everywhere else. */
export function failureCard(error: unknown, options: CardOptions): Reply {
  if (error instanceof BlockedError) return errorReply(error);
  const waiting = error instanceof JobCancelled ||
    error instanceof RecogniseFailed &&
      ["not_set_up", "busy", "limit"].includes(error.code);
  return notice(
    error instanceof RecogniseFailed || error instanceof JobCancelled
      ? error.message
      : songText.unavailable,
    {
      title: error instanceof RecogniseFailed && error.code === "not_set_up"
        ? "Song recognition"
        : undefined,
      tone: waiting ? "brand" : "error",
      buttons: options.ephemeral ? [] : [removal(options)],
      ephemeral: options.ephemeral,
    },
  );
}

/** Recognises one attachment and builds the card that answers the command. */
export async function recogniseReply(
  ctx: JobContext,
  file: SongFile,
  source: "slash" | "menu",
  ephemeral: boolean,
  jumpUrl?: string,
): Promise<Reply> {
  const options = {
    filename: file.filename,
    ownerId: ctx.author.id,
    ephemeral,
    jumpUrl,
  };
  try {
    return songCard(await recogniseSong(ctx, file, source), options);
  } catch (error) {
    // Failures are told to the person who asked, never to the channel.
    return failureCard(error, { ...options, ephemeral: true });
  }
}
