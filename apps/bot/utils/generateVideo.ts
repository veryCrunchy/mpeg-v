import { ConversionLogs, GenerateVideoRequest } from "@mpeg-v/types";
import { Authorization, determineSizeLimit } from "@mpeg-v/utils";
import { AttachmentBuilder } from "seyfert";
import { ALLOWED_EXTENSIONS } from "utils/general.ts";
import type { AudioVideoSettings } from "../../web/utils/core/audioVideo.ts";
import { sized } from "utils/resultFiles.ts";
import { lookFromHeader, videoResult } from "utils/results.ts";
import { recentSources } from "utils/sources.ts";
import type { Reply } from "utils/ui.ts";

/** The worker refused this account or server. See the terms of service. */
export class BlockedError extends Error {
  constructor() {
    super("MPEG-V is not available to this account or server.", {
      cause: "Access was removed for breaking the terms of service.",
    });
  }
}

export function filterAudioFiles<T extends { filename: string }>(
  files: T[],
): T[] {
  const filteredFiles = files.filter((file) => {
    return isValidAudioFile(file.filename);
  });

  if (filteredFiles.length === 0) {
    throw new Error(
      "Unsupported file type, must be one of the following types:\n`" +
        ALLOWED_EXTENSIONS.join(", ") +
        "`",
    );
  }

  return filteredFiles;
}

export function isValidAudioFile(filename: string): boolean {
  const extension = filename.match(/\.([^.]+)$/)?.[1]?.toLowerCase();
  return ALLOWED_EXTENSIONS.includes(extension ?? "");
}

export function formatFileSize(size: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (size >= 1024) {
    size /= 1024;
    i++;
  }
  return size.toFixed(2) + " " + units[i];
}

/**
 * Whatever started the conversion: a command, a menu entry, a button, a modal
 * or (for automatic replies) the message itself, which has no interaction.
 */
export interface ConversionContext {
  guildId?: string;
  channelId: string;
  author: { id: string };
  guild(): Promise<unknown>;
  interaction?: { attachmentSizeLimit?: number; createdAt: Date };
  createdAt?: Date;
}
export interface GeneratedVideo {
  file: AttachmentBuilder;
  filename: string;
  milliseconds: number;
  /** The look used once saved defaults were applied, when the worker reports it. */
  look?: AudioVideoSettings;
}

export async function generateVideo(
  file: { filename: string; url: string; id: string },
  ctx: ConversionContext,
  type: ConversionLogs["type"],
  audioVideo?: Partial<AudioVideoSettings>,
): Promise<GeneratedVideo> {
  const guild = ctx.guildId
    ? await ctx.guild() as { premiumTier?: number } | undefined
    : undefined;
  const discordLimit = ctx.interaction?.attachmentSizeLimit;
  const outputLimit = Number.isInteger(discordLimit) && discordLimit! > 0
    ? Math.min(discordLimit!, 100 * 1024 * 1024)
    : determineSizeLimit(guild?.premiumTier || 0);

  const data: GenerateVideoRequest = {
    url: file.url,
    logs: {
      date_created: ctx.interaction?.createdAt ?? ctx.createdAt ?? new Date(),
      type,
    },
    tier_limit: guild?.premiumTier || 0,
    max_output_bytes: outputLimit,
    actor: {
      userId: ctx.author.id,
      guildId: ctx.guildId,
      channelId: ctx.channelId,
    },
    audioVideo,
  };
  const res = await fetch(Deno.env.get("STREAM") + "/generate", {
    signal: AbortSignal.timeout(130_000),
    headers: {
      "Content-Type": "application/json",
      Authorization,
    },
    method: "POST",
    body: JSON.stringify(data),
  });

  if (res.status === 403) {
    await res.body?.cancel();
    throw new BlockedError();
  }
  if (res.status === 429) {
    await res.body?.cancel();
    throw new Error("All converters are busy. Please try again shortly.");
  }

  if (res.status == 413) {
    await res.body?.cancel();
    throw new Error(
      "Audio is too long or the converted video is too large",
      {
        cause: `Audio must be at most 15 minutes and the output must fit ${
          guild ? "this guilds" : "discords"
        } upload limit of \`${outputLimit / 1024 / 1024}MB\``,
      }, //TODO: Promote Pro Plan
    );
  }

  if (res.ok && res.body) {
    const filename = file.id + ".mp4";
    return {
      file: sized(
        new AttachmentBuilder({
          type: "buffer",
          resolvable: res.body,
          filename,
        }),
        Number(res.headers.get("Content-Length")),
      ),
      filename,
      milliseconds: Number(res.headers.get("Conversion-Time")),
      look: lookFromHeader(res.headers.get("X-Audio-Video")),
    };
  } else {
    await res.body?.cancel();
    throw new Error("Failed to generate video", {
      cause: res.statusText,
    });
  }
}

export interface VideoJob {
  file: { id: string; url: string; filename: string; size?: number };
  type: ConversionLogs["type"];
  /** Who may change the look of the result or delete it. */
  ownerId: string;
  ephemeral: boolean;
  /** The message holding the audio, when the bot can read it again later. */
  message?: { id: string; channelId: string; url?: string };
  overrides?: Partial<AudioVideoSettings>;
}
/** Converts one audio file and builds the reply that shows the video. */
export async function videoReply(
  ctx: ConversionContext,
  job: VideoJob,
): Promise<Reply> {
  const video = await generateVideo(job.file, ctx, job.type, job.overrides);
  // Lets "Change look" find the same audio again without asking for it.
  recentSources.remember({
    id: job.file.id,
    url: job.file.url,
    filename: job.file.filename,
    size: job.file.size,
  });
  return videoResult({
    ...video,
    name: job.file.filename,
    ownerId: job.ownerId,
    ephemeral: job.ephemeral,
    source: {
      attachmentId: job.file.id,
      channelId: job.message?.channelId,
      messageId: job.message?.id,
    },
    jumpUrl: job.message?.url,
  });
}
