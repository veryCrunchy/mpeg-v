import { determineSizeLimit } from "@mpeg-v/utils";
import {
  convertAudio,
  MAX_INPUT_BYTES,
  withConversionSlot,
} from "./converter.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { preferencesStore } from "./preferencesStore.ts";
import { assertAllowed } from "./blockStore.ts";
import { inputFormat, recordJob, recording } from "./metrics.ts";
import {
  type AudioVideoSettings,
  resolveAudioVideo,
  validateAudioVideoPatch,
  validDiscordId,
} from "../web/utils/core/audioVideo.ts";

export function validateAttachmentUrl(value: unknown): URL {
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    throw new HttpError(400, "Invalid attachment URL.");
  }
  if (
    url.protocol !== "https:" || url.username || url.password || url.port ||
    !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) ||
    !/^\/attachments\/\d+\/\d+\/[^/]+$/.test(url.pathname)
  ) {
    throw new HttpError(400, "Use a Discord attachment URL.");
  }
  return url;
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
    assertAllowed(json.actor);
    return await withConversionSlot(async () => {
      const url = validateAttachmentUrl(json.url);
      let settings: AudioVideoSettings;
      try {
        const overrides = validateAudioVideoPatch(
          json.audioVideo ?? {},
          false,
        ) as Partial<AudioVideoSettings>;
        settings = json.actor
          ? preferencesStore().resolve(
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
        const result = await convertAudio(
          file.body,
          json.max_output_bytes ?? determineSizeLimit(json.tier_limit),
          signal,
          settings,
        );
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
        return videoResponse(result);
      } finally {
        controller.abort();
      }
    });
  } catch (error) {
    return errorResponse(error);
  }
}

/** The authenticated web gateway uses the same bounded converter as the bot. */
export async function generateUpload(req: Request): Promise<Response> {
  try {
    return await withConversionSlot(async () => {
      if (!req.body) throw new HttpError(400, "Choose an audio file.");
      return videoResponse(
        await convertAudio(req.body, determineSizeLimit(0), req.signal),
      );
    });
  } catch (error) {
    return errorResponse(error);
  }
}

function videoResponse(result: Awaited<ReturnType<typeof convertAudio>>) {
  return new Response(result.bytes, {
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(result.bytes.length),
      "Conversion-Time": String(result.milliseconds),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
