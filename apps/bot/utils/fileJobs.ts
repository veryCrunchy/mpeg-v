import { AttachmentBuilder } from "seyfert";
import { Authorization } from "@mpeg-v/utils";
import type {
  FileOperation,
  FileToolOptions,
  FileToolRequest,
} from "../../mpeg-v/types/fileTools.ts";
import { readLimited } from "../../web/utils/core/streams.ts";
import { formatBytes } from "../../web/utils/core/metrics.ts";
import {
  begin,
  deliver,
  type DeliverContext,
  type PlaceContext,
  placement,
} from "utils/posting.ts";
import { sized } from "utils/resultFiles.ts";
import {
  fileResult,
  progress,
  textResult,
} from "utils/results.ts";
import { notice, plain, type Reply, send, uploadName } from "utils/ui.ts";

export class FileJobRegistry {
  private jobs = new Map<string, AbortController>();
  private attempts = new Map<string, number[]>();
  start(user: string, now = Date.now()) {
    if (this.jobs.has(user)) {
      throw new Error(
        "You already have a file job running. Use /file cancel first.",
      );
    }
    for (const [id, times] of this.attempts) {
      if (times.every((time) => now - time >= 60_000)) this.attempts.delete(id);
    }
    const recent = (this.attempts.get(user) ?? []).filter((time) =>
      now - time < 60_000
    );
    if (recent.length >= 6 || this.attempts.size >= 10_000) {
      throw new Error("Please wait a minute before starting another file job.");
    }
    recent.push(now);
    this.attempts.set(user, recent);
    const controller = new AbortController();
    this.jobs.set(user, controller);
    return controller;
  }
  finish(user: string, controller: AbortController) {
    if (this.jobs.get(user) === controller) this.jobs.delete(user);
  }
  cancel(user: string) {
    const controller = this.jobs.get(user);
    if (!controller) return false;
    controller.abort();
    return true;
  }
}
export const fileJobs = new FileJobRegistry();
export interface JobFile {
  filename: string;
  url: string;
  size: number;
}
export interface FileCommandInput {
  file: JobFile;
  file2?: JobFile;
  file3?: JobFile;
  file4?: JobFile;
  file5?: JobFile;
  /** Keeps the result to the person who asked. */
  private?: boolean;
  [key: string]: unknown;
}
/** The parts of an interaction a file job needs, whichever way it was started. */
export interface JobContext {
  author: { id: string };
  guildId?: string;
  channelId?: string;
  interaction: { attachmentSizeLimit?: number; replied?: boolean };
}
export interface JobResult {
  /** Name chosen by the worker, as the person should see it. */
  name: string;
  type: string;
  bytes: Uint8Array;
}
export class JobCancelled extends Error {
  constructor() {
    super("Cancelled. Your original attachments are unchanged.");
  }
}
const unfinished =
  "The file service did not finish. Try a smaller file or use /tools.";

/**
 * Runs one job on the worker for the caller and returns the result bytes.
 * Errors carry a message that is safe to show as it is.
 */
export async function fileJob(
  ctx: JobContext,
  operation: FileOperation,
  options: FileToolOptions,
  files: JobFile[],
  source: NonNullable<FileToolRequest["source"]> = "slash",
): Promise<JobResult> {
  let controller: AbortController | undefined;
  try {
    controller = fileJobs.start(ctx.author.id);
    if (files.reduce((sum, file) => sum + file.size, 0) > 100 * 1024 * 1024) {
      throw new Error("Choose files totaling no more than 100 MiB.");
    }
    const base = Deno.env.get("STREAM");
    if (!base || !Authorization) {
      throw new Error(
        "The bot's file service is unavailable. Use the browser toolbox instead.",
      );
    }
    const discordLimit = ctx.interaction.attachmentSizeLimit;
    const limit = Number.isInteger(discordLimit) && discordLimit! > 0
      ? Math.min(discordLimit!, 100 * 1024 * 1024)
      : 10 * 1024 * 1024;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(130_000),
    ]);
    const response = await fetch(`${base.replace(/\/+$/, "")}/tools/file`, {
      method: "POST",
      headers: { Authorization, "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        operation,
        options,
        files: files.map((file) => ({ name: file.filename, url: file.url })),
        maxOutputBytes: limit,
        actor: {
          userId: ctx.author.id,
          guildId: ctx.guildId,
          channelId: ctx.channelId,
        },
        // Slash commands are the worker's default; only other entry points say so.
        ...(source === "slash" ? {} : { source }),
      } satisfies FileToolRequest),
    });
    if (!response.ok) {
      const bytes = response.body
        ? await readLimited(response.body, 4096, signal)
        : new Uint8Array();
      let detail =
        "The file could not be processed. Try again with a smaller file.";
      try {
        const body = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof body.error === "string") detail = body.error.slice(0, 500);
      } catch { /* Keep the safe fallback. */ }
      throw new Error(detail);
    }
    if (!response.body) throw new Error("No file was returned.");
    const bytes = await readLimited(response.body, limit, signal);
    signal.throwIfAborted();
    return {
      name: decodeURIComponent(
        response.headers.get("X-File-Name") ?? "result.bin",
      ),
      type: response.headers.get("Content-Type") ?? "application/octet-stream",
      bytes,
    };
  } catch (error) {
    if (controller?.signal.aborted) throw new JobCancelled();
    throw new Error(
      error instanceof Error &&
        !/fetch|network|http|abort|timeout|stream/i.test(error.message)
        ? error.message
        : unfinished,
    );
  } finally {
    if (controller) fileJobs.finish(ctx.author.id, controller);
  }
}

const labels: Record<FileOperation, string> = {
  image: "Image",
  audio: "Audio",
  video: "Video",
  pdf: "PDF",
  archive: "Archive",
  text: "Text",
  checksum: "Checksum",
  info: "File info",
};
/** What a job did, in a few words: "Audio to mp3", "PDF merge". */
export function jobDetail(
  operation: FileOperation,
  options: FileToolOptions,
): string {
  const label = labels[operation];
  if (options.format && operation !== "checksum") {
    return `${label} to ${
      options.format === "waveform" ? "waveform video" : options.format
    }`;
  }
  return options.mode ? `${label} ${options.mode}` : label;
}
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** Short reports go in the message itself; everything else is attached. */
export function jobReply(
  result: JobResult,
  operation: FileOperation,
  options: FileToolOptions,
  ownerId: string,
  ephemeral: boolean,
): Reply {
  if (operation === "info" && result.bytes.length <= 4096) {
    try {
      const info = JSON.parse(decode(result.bytes));
      if (typeof info.sha256 === "string" && Number.isFinite(info.bytes)) {
        return textResult(
          plain(String(info.filename ?? "File")),
          `Size     ${formatBytes(info.bytes)} (${
            Number(info.bytes).toLocaleString("en-US")
          } bytes)\nSHA-256  ${info.sha256}`,
          ownerId,
          ephemeral,
        );
      }
    } catch { /* Fall through and attach the report. */ }
  }
  if (
    (operation === "checksum" ||
      operation === "archive" && options.mode === "list") &&
    result.bytes.length <= 1500
  ) {
    return textResult(
      operation === "checksum" ? "Checksums" : "Archive contents",
      decode(result.bytes).trim(),
      ownerId,
      ephemeral,
    );
  }
  const filename = uploadName(result.name);
  return fileResult({
    filename,
    size: result.bytes.length,
    file: sized(
      new AttachmentBuilder({
        filename,
        resolvable: result.bytes,
        type: "buffer",
      }),
      result.bytes.length,
    ),
    ownerId,
    ephemeral,
    detail: jobDetail(operation, options),
  });
}
export const jobFailure = (error: unknown, ephemeral = true): Reply =>
  notice(error instanceof Error ? error.message : unfinished, {
    tone: error instanceof JobCancelled ? "brand" : "error",
    ephemeral,
  });

type CommandLike = JobContext & PlaceContext & DeliverContext & {
  options: unknown;
};
export async function runFileCommand(
  ctx: CommandLike,
  operation: FileOperation,
  options: FileToolOptions,
) {
  const input = ctx.options as FileCommandInput;
  const place = placement(ctx, { private: input.private === true });
  const ephemeral = place.ephemeral;
  await begin(ctx, place);
  const files = [
    input.file,
    input.file2,
    input.file3,
    input.file4,
    input.file5,
  ].filter((file): file is JobFile => Boolean(file));
  try {
    // Best effort: the job must not fail because the progress note could not be shown.
    await Promise.resolve(send(ctx, progress(
      `Working on **${plain(files[0]?.filename ?? "your file")}**${
        files.length > 1 ? ` and ${files.length - 1} more` : ""
      }…`,
      ctx.author.id,
      ephemeral,
    ))).catch(() => {});
    const result = await fileJob(ctx, operation, options, files);
    return await deliver(
      ctx,
      place,
      jobReply(result, operation, options, ctx.author.id, ephemeral),
    );
  } catch (error) {
    // Told to the person who asked, never to the channel.
    return await deliver(ctx, place, jobFailure(error));
  }
}
