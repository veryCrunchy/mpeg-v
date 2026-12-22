import { determineSizeLimit } from "@mpeg-v/utils";
import {
  convertAudio,
  MAX_INPUT_BYTES,
  withConversionSlot,
} from "./converter.ts";
import { BoundedCache } from "./boundedCache.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { settingsStore } from "./settings.ts";
import { assertAllowed, resolveLook } from "./settingsStore.ts";
import { discordAttachmentUrl } from "../mpeg-v/types/pendingOpen.ts";
import {
  inputFormat,
  type JobRecord,
  recordJob,
  recording,
} from "./metrics.ts";
import {
  type AudioVideoSettings,
  resolveAudioVideo,
  validateAudioVideoPatch,
  validDiscordId,
} from "../web/utils/core/audioVideo.ts";

export function validateAttachmentUrl(value: unknown): URL {
  try {
    new URL(String(value));
  } catch {
    throw new HttpError(400, "Invalid attachment URL.");
  }
  // Files attached to a slash command live under /ephemeral-attachments/.
  const url = discordAttachmentUrl(String(value));
  if (!url) throw new HttpError(400, "Use a Discord attachment URL.");
  return url;
}

type Conversion = Awaited<ReturnType<typeof convertAudio>>;
/**
 * Videos made in the last few minutes, by source attachment and look, so
 * switching back to a look that was already rendered costs nothing. Memory
 * only: a restart simply means the next request converts again.
 */
export const recentConversions = new BoundedCache<Conversion>({
  entries: 24,
  bytes: 64 * 1024 * 1024,
  ttl: 10 * 60_000,
  item: 16 * 1024 * 1024,
});
/** The attachment's own path identifies the file; its signed query does not. */
export function conversionKey(url: URL, settings: AudioVideoSettings): string {
  return [
    url.pathname,
    settings.visualization,
    settings.color,
    settings.background,
    settings.size,
    settings.fps,
    settings.bitrate,
  ].join("|");
}

export default async function generate(req: Request): Promise<Response> {
  try {
    // Parse and refuse blocked actors before taking a conversion slot, so a
    // busy worker never answers a blocked account with "try again".
    const json = await readJson(req);
    if (!json || typeof json !== "object") {
      throw new HttpError(400, "Invalid request.");
    }
    if (
      json.actor !== undefined &&
      (!json.actor || !validDiscordId(json.actor.userId) ||
        json.actor.guildId !== undefined &&
          !validDiscordId(json.actor.guildId))
    ) throw new HttpError(400, "Invalid settings owner.");
    await assertAllowed(json.actor, settingsStore);
    const url = validateAttachmentUrl(json.url);
    let settings: AudioVideoSettings;
    try {
      const overrides = validateAudioVideoPatch(
        json.audioVideo ?? {},
        false,
      ) as Partial<AudioVideoSettings>;
      settings = json.actor
        ? await resolveLook(
          settingsStore(),
          json.actor.userId,
          json.actor.guildId,
          overrides,
        )
        : resolveAudioVideo(overrides);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "Invalid audio-to-video settings.");
    }
    if (
      !Number.isInteger(json.tier_limit) || json.tier_limit < 0 ||
      json.tier_limit > 3
    ) {
      throw new HttpError(400, "Invalid upload tier.");
    }
    if (
      json.max_output_bytes !== undefined &&
      (!Number.isInteger(json.max_output_bytes) ||
        json.max_output_bytes < 1 ||
        json.max_output_bytes > 100 * 1024 * 1024)
    ) {
      throw new HttpError(400, "Invalid output limit.");
    }
    const limit = json.max_output_bytes ?? determineSizeLimit(json.tier_limit);
    // Looked up before taking a slot: going back to a look that was already
    // made for this file never waits, and is not recorded as another job.
    const key = conversionKey(url, settings);
    const kept = recentConversions.get(key);
    if (kept) {
      if (kept.bytes.length > limit) {
        throw new HttpError(413, "Output exceeds the size limit.");
      }
      return videoResponse(kept, settings, true);
    }
    return await withConversionSlot(async () => {
      const controller = new AbortController();
      const signal = AbortSignal.any([
        req.signal,
        controller.signal,
        AbortSignal.timeout(120_000),
      ]);
      try {
        const file = await fetch(url, { signal, redirect: "error" });
        if (!file.ok || !file.body) {
          throw new HttpError(422, "The attachment could not be downloaded.");
        }
        if (Number(file.headers.get("content-length")) > MAX_INPUT_BYTES) {
          await file.body.cancel();
          throw new HttpError(413, "Input exceeds 100 MiB.");
        }
        const result = await convertAudio(file.body, limit, signal, settings);
        recentConversions.set(key, result);
        if (recording() && json.actor && json.logs) {
          void recordJob({
            tool: "audio-to-video",
            type: String(json.logs.type),
            format: inputFormat(url.pathname),
            userId: json.actor.userId,
            guildId: json.actor.guildId,
            channelId: json.actor.channelId,
            date: json.logs.date_created,
            milliseconds: result.milliseconds,
            inputSize: result.inputSize,
            outputSize: result.bytes.length,
            duration: result.duration,
            bitrate: settings.bitrate * 1000,
          });
        }
        return videoResponse(result, settings);
      } finally {
        controller.abort();
      }
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * The authenticated web gateway uses the same bounded converter as the bot.
 * The website's server names the verified account in `userId` and where the
 * upload came from in `origin`, so the job is recorded like any other.
 */
export async function generateUpload(
  req: Request,
  record: (job: JobRecord) => unknown = (job) =>
    recording() && void recordJob(job),
): Promise<Response> {
  try {
    const query = new URL(req.url).searchParams;
    const userId = query.get("userId"), format = query.get("format") ?? "";
    return await withConversionSlot(async () => {
      if (!req.body) throw new HttpError(400, "Choose an audio file.");
      const result = await convertAudio(
        req.body,
        determineSizeLimit(0),
        req.signal,
      );
      if (validDiscordId(userId)) {
        record({
          tool: "audio-to-video",
          type: query.get("origin") === "activity" ? "activity" : "web",
          format: /^[a-z\d]{1,8}$/.test(format) ? format : "unknown",
          userId,
          milliseconds: result.milliseconds,
          inputSize: result.inputSize,
          outputSize: result.bytes.length,
          duration: result.duration,
        });
      }
      return videoResponse(result);
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function videoResponse(
  result: Conversion,
  settings?: AudioVideoSettings,
  kept = false,
) {
  return new Response(result.bytes, {
    headers: {
      // Lets the bot show which look was used once saved defaults were applied.
      ...(settings ? { "X-Audio-Video": JSON.stringify(settings) } : {}),
      ...(kept ? { "X-Result-Cache": "hit" } : {}),
      "Content-Type": "video/mp4",
      "Content-Length": String(result.bytes.length),
      "Conversion-Time": String(result.milliseconds),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
