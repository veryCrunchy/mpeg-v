import { validDiscordId } from "../../web/utils/core/audioVideo.ts";
import { openablePage } from "../../web/utils/core/openPage.ts";

/** How long a handoff waits for the Activity to collect it. */
export const PENDING_OPEN_TTL_MS = 10 * 60_000;
/** After collection the files stay downloadable for this long, then the record is gone. */
export const PENDING_OPEN_DOWNLOAD_MS = 3 * 60_000;
export const PENDING_OPEN_MAX_FILES = 10;
/** Matches the workspace's own limit for one batch of files. */
export const PENDING_OPEN_MAX_BYTES = 100 * 1024 * 1024;

export interface PendingFile {
  url: string;
  name: string;
  size: number;
  contentType: string;
}
/** Where the files came from, so the workspace can say so. */
export interface PendingSource {
  guildId?: string;
  channelId?: string;
  messageId?: string;
}
export interface PendingOpenInput {
  files: PendingFile[];
  source: PendingSource;
  /** Attachments left out because they were too large or too many. */
  skipped: number;
  /**
   * A page of this site to show instead of files, as path and query: what one
   * of MPEG-V's own messages is about, such as a file request.
   */
  page?: string;
  /**
   * The words of a message that has no files, to open as a text file. Held
   * like the rest of the handoff: in memory, for a few minutes, handed over once.
   */
  text?: PendingText;
}
export interface PendingText {
  name: string;
  content: string;
}
/** Longer than any Discord message, with room for a forwarded one. */
export const PENDING_TEXT_MAX = 8000;
export function pendingText(value: unknown): PendingText | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { name, content } = value as Partial<PendingText>;
  if (
    typeof name !== "string" || !/^[\w.-]{1,60}$/.test(name) ||
    typeof content !== "string" || !content.trim() ||
    content.length > PENDING_TEXT_MAX
  ) return undefined;
  return { name, content };
}
export interface PendingOpenRecord extends PendingOpenInput {
  id: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
}

/** Discord's own attachment hosts and paths only. Anything else is refused. */
export function discordAttachmentUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" || url.username || url.password || url.port ||
    !["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) ||
    !/^\/(?:ephemeral-)?attachments\/\d+\/\d+\/[^/]+$/.test(url.pathname)
  ) return undefined;
  return url;
}

const text = (value: unknown, limit: number) =>
  typeof value === "string" && value.length > 0 && value.length <= limit;

export function validatePendingOpen(value: unknown): PendingOpenInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid file handoff.");
  }
  const input = value as Partial<PendingOpenInput>;
  const page = input.page === undefined || input.page === null
    ? undefined
    : openablePage(input.page);
  if (input.page && !page) throw new Error("This page cannot be opened here.");
  const words = input.text === undefined || input.text === null
    ? undefined
    : pendingText(input.text);
  if (input.text && !words) throw new Error("This text cannot be opened here.");
  if (
    !Array.isArray(input.files) || !input.files.length && !page && !words ||
    input.files.length > PENDING_OPEN_MAX_FILES
  ) {
    throw new Error(
      `Choose between one and ${PENDING_OPEN_MAX_FILES} attachments.`,
    );
  }
  let total = 0;
  const files = input.files.map((file) => {
    if (
      !file || typeof file !== "object" || !text(file.name, 200) ||
      /[\\/\x00-\x1f]/.test(file.name) ||
      !Number.isSafeInteger(file.size) || file.size < 1 ||
      typeof file.contentType !== "string" || file.contentType.length > 100 ||
      !/^[\w.+\-/; =]*$/.test(file.contentType)
    ) throw new Error("Invalid attachment details.");
    if (!discordAttachmentUrl(file.url)) {
      throw new Error("Use a Discord attachment URL.");
    }
    total += file.size;
    return {
      url: file.url,
      name: file.name,
      size: file.size,
      contentType: file.contentType,
    };
  });
  if (total > PENDING_OPEN_MAX_BYTES) {
    throw new Error("Choose files totaling no more than 100 MiB.");
  }
  const source: PendingSource = {};
  const from = input.source ?? {};
  if (!from || typeof from !== "object" || Array.isArray(from)) {
    throw new Error("Invalid file handoff.");
  }
  for (const key of ["guildId", "channelId", "messageId"] as const) {
    const id = (from as PendingSource)[key];
    if (id === undefined || id === null) continue;
    if (!validDiscordId(id)) throw new Error("Invalid file handoff.");
    source[key] = id;
  }
  const skipped = input.skipped ?? 0;
  if (!Number.isInteger(skipped) || skipped < 0 || skipped > 100) {
    throw new Error("Invalid file handoff.");
  }
  return {
    files,
    source,
    skipped,
    ...(page ? { page } : {}),
    ...(words ? { text: words } : {}),
  };
}

interface AttachmentLike {
  url: string;
  filename: string;
  size: number;
  contentType?: string | null;
}
/**
 * Keeps attachments in message order until the count or size budget runs out.
 * Later attachments that still fit are kept, so one large file does not hide the rest.
 */
export function selectPendingFiles(
  attachments: readonly AttachmentLike[],
): Pick<PendingOpenInput, "files" | "skipped"> {
  const files: PendingFile[] = [];
  let total = 0, skipped = 0;
  for (const attachment of attachments) {
    const name = attachment.filename.replace(/[\\/\x00-\x1f]/g, "_").slice(
      0,
      200,
    );
    const type = attachment.contentType ?? "";
    if (
      files.length >= PENDING_OPEN_MAX_FILES || !name ||
      !Number.isSafeInteger(attachment.size) || attachment.size < 1 ||
      total + attachment.size > PENDING_OPEN_MAX_BYTES ||
      !discordAttachmentUrl(attachment.url)
    ) {
      skipped++;
      continue;
    }
    total += attachment.size;
    files.push({
      url: attachment.url,
      name,
      size: attachment.size,
      contentType: /^[\w.+\-/; =]{0,100}$/.test(type) ? type : "",
    });
  }
  return { files, skipped };
}
