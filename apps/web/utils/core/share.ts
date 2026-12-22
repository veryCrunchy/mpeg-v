/**
 * File sharing and file requests: a file too large to attach in Discord is
 * kept in the operator's own storage for a short, bounded time and handed
 * over by link. Shared by the worker, the bot and the website.
 *
 * Every limit is named here, with its default and the environment variable
 * that changes it on the worker.
 */
import { formatBytes } from "./metrics.ts";

const MiB = 1024 * 1024, GiB = 1024 * MiB;

/** How long a file may be kept, as offered in the commands. */
export const shareLifetimes = [
  { key: "1h", label: "1 hour", seconds: 3600 },
  { key: "24h", label: "24 hours", seconds: 86_400 },
  { key: "7d", label: "7 days", seconds: 604_800 },
] as const;
export type ShareLifetime = typeof shareLifetimes[number]["key"];
export const isLifetime = (value: unknown): value is ShareLifetime =>
  shareLifetimes.some((item) => item.key === value);
export const lifetimeOf = (key: ShareLifetime) =>
  shareLifetimes.find((item) => item.key === key)!;

export interface ShareLimits {
  /** Largest file. SHARE_MAX_FILE_BYTES */
  maxFileBytes: number;
  /** All stored files together; new uploads are refused past it. SHARE_MAX_STORED_BYTES */
  maxStoredBytes: number;
  /** The lifetime used when none is chosen. SHARE_DEFAULT_LIFETIME */
  defaultLifetime: ShareLifetime;
  /** Shares and open requests one account may have at once. SHARE_ACTIVE_PER_ACCOUNT */
  activePerAccount: number;
  /** Bytes one account may upload in 24 hours. SHARE_DAILY_BYTES_PER_ACCOUNT */
  dailyBytesPerAccount: number;
  /** Files one request takes before it closes. SHARE_REQUEST_FILES */
  requestFiles: number;
  /** Minutes an upload link waits for its upload to start. SHARE_LINK_MINUTES */
  linkMinutes: number;
  /** Minutes an unfinished upload may receive nothing before it is deleted. SHARE_STALLED_MINUTES */
  stalledMinutes: number;
  /** Hours an upload may take from its first byte to its last. SHARE_UPLOAD_HOURS */
  uploadHours: number;
}
export const shareDefaults: Readonly<ShareLimits> = Object.freeze({
  maxFileBytes: 2 * GiB,
  maxStoredBytes: 20 * GiB,
  defaultLifetime: "24h",
  activePerAccount: 3,
  dailyBytesPerAccount: 4 * GiB,
  requestFiles: 1,
  linkMinutes: 30,
  stalledMinutes: 15,
  uploadHours: 6,
});
/**
 * One piece of an upload. The proxy in front of the website refuses request
 * bodies over 100 MB, so files travel in pieces well under that.
 */
export const SHARE_CHUNK_BYTES = 16 * MiB;
/** How long Discord lets a command's reply be followed up. */
export const FOLLOW_UP_MS = 15 * 60_000;
/** The longest note a request may carry. */
export const SHARE_NOTE_LENGTH = 200;
/**
 * Files of one request that each bring the person who asked a message of
 * their own. Later ones are told about together, so nobody is flooded.
 */
export const REQUEST_NOTICES = 3;
/** How long later files are collected before one message tells about them. */
export const NOTICE_QUIET_MS = 60_000;
/** A size in bytes: a plain number, or one with MiB or GiB after it. */
function byteCount(text: string): number {
  const match = text.match(/^(\d+(?:\.\d+)?)\s*(mib|gib|mb|gb)?$/i);
  if (!match) return NaN;
  const unit = match[2]?.toLowerCase();
  return Math.round(
    Number(match[1]) * (unit?.startsWith("g") ? GiB : unit ? MiB : 1),
  );
}
/**
 * The limits in force: the defaults, changed by whatever the environment
 * sets. Throws a message meant for the operator when a value cannot be used.
 */
export function shareLimits(
  env: (name: string) => string | undefined = () => undefined,
): ShareLimits {
  const read = <T>(
    name: string,
    fallback: T,
    parse: (text: string) => T | undefined,
    hint: string,
  ): T => {
    const text = env(name)?.trim();
    if (!text) return fallback;
    const value = parse(text);
    if (value === undefined) throw new Error(`${name} must be ${hint}.`);
    return value;
  };
  const bytes = (text: string) => {
    const value = byteCount(text);
    return Number.isSafeInteger(value) && value > 0 ? value : undefined;
  };
  const whole = (text: string) =>
    /^\d{1,6}$/.test(text) && Number(text) > 0 ? Number(text) : undefined;
  const size = "a size such as 500MiB or 2GiB", count = "a whole number above 0";
  const limits: ShareLimits = {
    maxFileBytes: read(
      "SHARE_MAX_FILE_BYTES",
      shareDefaults.maxFileBytes,
      bytes,
      size,
    ),
    maxStoredBytes: read(
      "SHARE_MAX_STORED_BYTES",
      shareDefaults.maxStoredBytes,
      bytes,
      size,
    ),
    defaultLifetime: read(
      "SHARE_DEFAULT_LIFETIME",
      shareDefaults.defaultLifetime,
      (text) => isLifetime(text) ? text : undefined,
      `one of ${shareLifetimes.map((item) => item.key).join(", ")}`,
    ),
    activePerAccount: read(
      "SHARE_ACTIVE_PER_ACCOUNT",
      shareDefaults.activePerAccount,
      whole,
      count,
    ),
    dailyBytesPerAccount: read(
      "SHARE_DAILY_BYTES_PER_ACCOUNT",
      shareDefaults.dailyBytesPerAccount,
      bytes,
      size,
    ),
    requestFiles: read(
      "SHARE_REQUEST_FILES",
      shareDefaults.requestFiles,
      whole,
      count,
    ),
    linkMinutes: read(
      "SHARE_LINK_MINUTES",
      shareDefaults.linkMinutes,
      whole,
      count,
    ),
    stalledMinutes: read(
      "SHARE_STALLED_MINUTES",
      shareDefaults.stalledMinutes,
      whole,
      count,
    ),
    uploadHours: read(
      "SHARE_UPLOAD_HOURS",
      shareDefaults.uploadHours,
      whole,
      count,
    ),
  };
  if (limits.maxFileBytes > limits.maxStoredBytes) {
    throw new Error(
      "SHARE_MAX_FILE_BYTES cannot be larger than SHARE_MAX_STORED_BYTES.",
    );
  }
  return limits;
}

/** Ids are random, lower-case and safe as file names on any system. */
export const shareIdPattern = /^[a-z2-7]{26}$/;
export const validShareId = (value: unknown): value is string =>
  typeof value === "string" && shareIdPattern.test(value);
/** 130 random bits as 26 letters and digits. */
export function newShareId(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let id = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(26))) {
    id += alphabet[byte & 31];
  }
  return id;
}

/**
 * A file name as it is stored and shown: the last path part, without control
 * characters, at most 180 characters. Never empty.
 */
export function shareFileName(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  const base = text.split(/[\\/]/).pop() ?? "";
  const clean = base.normalize("NFC").replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "").trim();
  if (!clean || /^\.+$/.test(clean)) return "file";
  if (clean.length <= 180) return clean;
  // The extension says what the file is, so it survives the cut.
  const extension = clean.match(/\.[A-Za-z\d]{1,10}$/)?.[0] ?? "";
  return `${clean.slice(0, 180 - extension.length)}${extension}`;
}
/** A person's name as it is stored and shown. */
export function shareDisplayName(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  const clean = text.normalize("NFC").replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, "").trim().slice(0, 64);
  return clean || "Someone";
}
/** A request's note: one line of plain words. */
export function shareNote(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, " ").replace(/\s+/g, " ")
      .trim().slice(0, SHARE_NOTE_LENGTH)
    : "";
}

/** How many pieces a file of this size is sent in. */
export const chunkCount = (size: number, chunk = SHARE_CHUNK_BYTES) =>
  Math.max(1, Math.ceil(size / chunk));
/** The exact length piece `index` must have. */
export function chunkLength(
  size: number,
  index: number,
  chunk = SHARE_CHUNK_BYTES,
): number {
  const start = index * chunk;
  return Math.max(0, Math.min(chunk, size - start));
}

/** Why a file can be reported. The words are shown on the download page. */
export const reportReasons = [
  ["illegal", "Illegal content"],
  ["malware", "Malware"],
  ["rights", "Someone else's work, shared without permission"],
  ["harassment", "Harassment"],
  ["other", "Something else"],
] as const;
export type ReportReason = typeof reportReasons[number][0];
export const isReportReason = (value: unknown): value is ReportReason =>
  reportReasons.some(([key]) => key === value);
export const SHARE_REPORT_DETAIL_LENGTH = 300;

/** The words for refusals, the same wherever they are shown. */
export const shareText = {
  gone: "This file is gone. It expired, was deleted or was already downloaded.",
  linkGone: "This upload link no longer works. Run /share again.",
  linkUsed: "This upload link was already used.",
  wrongAccount:
    "This upload link belongs to another Discord account. Sign in with the account that ran the command.",
  requestClosed: "This request is closed and takes no more files.",
  requestGone: "This request is gone.",
  requestOther: "This request is for someone else.",
  requestFull: "This request already has its file.",
  full: "File storage is full right now. Try again later.",
  tooMany: (count: number) =>
    `You already have ${count} shares or requests. Delete one, or wait for one to expire.`,
  daily: (limit: number) =>
    `That is more than you can upload today (${formatBytes(limit)} in 24 hours).`,
  tooLarge: (limit: number) => `Choose a file up to ${formatBytes(limit)}.`,
  empty: "This file is empty.",
  ownerOnly: "Only the person who asked for this file can download it.",
  notYours: "Only the person who shared this can delete it.",
  unavailable: "File sharing is unavailable right now. Try again later.",
} as const;

/** What a page may know about a stored file. */
export interface ShareFile {
  id: string;
  name: string;
  size: number;
  /** Who uploaded it. */
  from: string;
  /** Who asked for it, when it answers a request. */
  requestedBy?: string;
  /** When it is deleted, in milliseconds since 1970. */
  expiresAt: number;
  /** Deleted after the first complete download. */
  once: boolean;
  /** Only the person who asked for it may download it. */
  restricted: boolean;
  /** The viewer may delete it. */
  mine: boolean;
  /** The viewer may download it. */
  allowed: boolean;
}
/** What an upload page may know before a file is chosen. */
export interface UploadOffer {
  kind: "share" | "request";
  maxFileBytes: number;
  chunkBytes: number;
  /** How long the file is kept once uploaded, in seconds. */
  keepSeconds: number;
  once: boolean;
  /** When the link or the request stops taking a file. */
  closesAt: number;
  /** Requests only: who is asking, and what for. */
  requestedBy?: string;
  note?: string;
  /** Requests only: nobody but the person who asked may download the file. */
  restricted?: boolean;
  /** Requests only: the one person it is meant for, when one was named. */
  askedOf?: string;
  /** False when the signed-in account is not the one this link is for. */
  allowed?: boolean;
}
/** A request as the person who made it sees it. */
export interface RequestView {
  id: string;
  note: string;
  askedOf?: string;
  open: boolean;
  closesAt: number;
  restricted: boolean;
  once: boolean;
  files: ShareFile[];
}
/** What the upload page is told when a file has arrived. */
export interface UploadResult {
  id: string;
  expiresAt: number;
  once: boolean;
  /** The card was posted in Discord. False: the link has to be passed on by hand. */
  announced: boolean;
}

/** "1.4 GiB", in the same form everywhere. */
export const shareSize = formatBytes;
/** "24 hours", "7 days": a lifetime in words. */
export function keepText(seconds: number): string {
  const known = shareLifetimes.find((item) => item.seconds === seconds);
  if (known) return known.label;
  const hours = Math.round(seconds / 3600);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
}

/** Keeps names and notes from being read as Discord formatting or mentions. */
export function discordPlain(value: string, limit = 120): string {
  const clipped = value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
  return clipped.replace(/[\r\n\t]+/g, " ").replace(
    /([\\`*_~|<>@#\[\]()])/g,
    "\\$1",
  );
}
/** Where a stored file is downloaded from. */
export const downloadPage = (site: string, id: string) =>
  new URL(`/f/${id}`, site).href;
/** Where a file is uploaded for a request. */
export const requestUploadPage = (site: string, id: string) =>
  new URL(`/share?r=${id}`, site).href;
/** Where the person who asked sees what arrived. */
export const requestPage = (site: string, id: string) =>
  new URL(`/share?m=${id}`, site).href;
/** The address of a message in Discord. */
export const messageLink = (
  place: { guildId?: string; channelId: string; messageId: string },
) =>
  `https://discord.com/channels/${
    place.guildId ?? "@me"
  }/${place.channelId}/${place.messageId}`;

export interface AnnouncedFile {
  id: string;
  name: string;
  size: number;
  /** Who uploaded it. */
  uploaderId: string;
  /** Who asked for it, when it answers a request. */
  requesterId?: string;
  expiresAt: number;
  once: boolean;
  restricted: boolean;
}
// Discord's numbers for the few components a card is made of.
const ACTION_ROW = 1, BUTTON = 2, LINK = 5, TEXT = 10, CONTAINER = 17;
const COMPONENTS_V2 = 1 << 15, ACCENT = 0xff893a;
const linkButton = (label: string, url: string) => ({
  type: BUTTON,
  style: LINK,
  label,
  url,
});
/** One card: a few lines of text over a row of link buttons. */
function card(
  lines: (string | false | undefined)[],
  buttons: ReturnType<typeof linkButton>[],
  /** The one account the message may ping. Nobody, when left out. */
  ping?: string,
) {
  return {
    flags: COMPONENTS_V2,
    allowed_mentions: ping
      ? { parse: [] as never[], users: [ping] }
      : { parse: [] as never[] },
    components: [{
      type: CONTAINER,
      accent_color: ACCENT,
      components: [
        { type: TEXT, content: lines.filter(Boolean).join("\n") },
        ...(buttons.length ? [{ type: ACTION_ROW, components: buttons }] : []),
      ],
    }],
  };
}
/**
 * "Deleted in a day": Discord fills the time in for each reader, and it reads
 * right only after a verb.
 */
const deleted = (file: { expiresAt: number; once: boolean }) =>
  `Deleted <t:${Math.floor(file.expiresAt / 1000)}:R>${
    file.once ? ", or after the first download" : ""
  }.`;
/**
 * The card posted where the command was run once a file has arrived: its
 * name and size, who it is from, when it goes and a button to the download
 * page. Mentions are shown as names and nobody is pinged, unless `ping` is
 * set: then the person who asked for the file is, and only they.
 */
export function shareAnnouncement(
  file: AnnouncedFile,
  site: string,
  ping = false,
) {
  const gone = deleted(file);
  return {
    flags: COMPONENTS_V2,
    allowed_mentions: ping && file.requesterId
      ? { parse: [] as never[], users: [file.requesterId] }
      : { parse: [] as never[] },
    components: [{
      type: CONTAINER,
      accent_color: ACCENT,
      components: [
        {
          type: TEXT,
          content: [
            `### ${discordPlain(file.name)}`,
            file.requesterId
              ? `${shareSize(file.size)} · from <@${file.uploaderId}> for <@${file.requesterId}>`
              : `${shareSize(file.size)} · shared by <@${file.uploaderId}>`,
            `-# ${
              file.restricted && file.requesterId
                ? `Only <@${file.requesterId}> can download it. `
                : ""
            }${gone}`,
          ].join("\n"),
        },
        {
          type: ACTION_ROW,
          components: [{
            type: BUTTON,
            style: LINK,
            label: "Download",
            url: downloadPage(site, file.id),
          }],
        },
      ],
    }],
  };
}

/** A request as its card in the chat shows it. */
export interface RequestCardState {
  id: string;
  ownerId: string;
  /** The one person asked, when one was named. */
  askedOfId?: string;
  note?: string;
  maxFileBytes: number;
  closesAt: number;
  restricted: boolean;
  /** Files that have arrived so far. */
  received?: number;
  /** Files it takes before it closes. */
  maxFiles?: number;
  /** It takes no more files. */
  closed?: boolean;
  /** The file that arrived, when there is exactly one. */
  fileId?: string;
}
/**
 * The public card of a request: who is asking, what for, the limits, and a
 * button that works for people who have never used MPEG-V. Once files have
 * arrived it says how many, and a request that has its file leads to it.
 * Names are shown as mentions, and nobody is pinged.
 */
export function requestCardBody(state: RequestCardState, site: string) {
  const received = state.received ?? 0, most = state.maxFiles ?? 1;
  const who = state.restricted
    ? `Only <@${state.ownerId}> can download it.`
    : "Anyone here can download it.";
  const note = state.note?.trim();
  const arrived = received === 1 ? "1 file" : `${received} files`;
  return card(
    [
      "### File request",
      `<@${state.ownerId}> is asking ${
        state.askedOfId ? `<@${state.askedOfId}> ` : ""
      }for a file.`,
      note && `> ${discordPlain(note, SHARE_NOTE_LENGTH)}`,
      state.closed
        ? `-# Closed. ${
          received
            ? `${arrived} ${received === 1 ? "has" : "have"} arrived. ${who}`
            : "It takes no more files."
        }`
        : `-# Up to ${shareSize(state.maxFileBytes)}. Closes <t:${
          Math.floor(state.closesAt / 1000)
        }:R>. ${who}`,
      !state.closed && received > 0 &&
      `-# ${received} of ${most} files received.`,
    ],
    [
      !state.closed
        ? linkButton("Upload a file", requestUploadPage(site, state.id))
        : state.fileId
        ? linkButton("Download", downloadPage(site, state.fileId))
        : linkButton("Open request", requestPage(site, state.id)),
    ],
  );
}

/** What a notice says about the request a file answers. */
export interface NoticeRequest {
  id: string;
  ownerId: string;
  note: string;
  createdAt: number;
  /** The request's card in the chat, when it was posted in one. */
  messageUrl?: string;
}
/** "It answers your request" and what was asked for, or when. */
const answers = (request: NoticeRequest, subject: "It answers" | "They answer") =>
  request.note
    ? [
      `${subject} your request:`,
      `> ${discordPlain(request.note, SHARE_NOTE_LENGTH)}`,
    ]
    : [
      `${subject} your file request from <t:${
        Math.floor(request.createdAt / 1000)
      }:f>.`,
    ];
const requestButtons = (request: NoticeRequest, site: string) => [
  linkButton("Open request", requestPage(site, request.id)),
  ...(request.messageUrl
    ? [linkButton("Go to the request", request.messageUrl)]
    : []),
];
/**
 * What the person who asked is sent when a file has arrived: the file, who it
 * is from, which request it answers, when it goes, and where to get it.
 */
export function arrivalNotice(
  file: Omit<AnnouncedFile, "uploaderId"> & { uploaderId?: string },
  request: NoticeRequest,
  site: string,
) {
  return card(
    [
      "### A file has arrived",
      `**${discordPlain(file.name)}** · ${shareSize(file.size)}`,
      file.uploaderId
        ? `From <@${file.uploaderId}>.`
        : "From someone with the link.",
      ...answers(request, "It answers"),
      `-# ${deleted(file)}`,
    ],
    [
      linkButton("Download", downloadPage(site, file.id)),
      ...requestButtons(request, site),
    ],
  );
}
/**
 * One message for several files that arrived close together. With `ping` it
 * is for the chat the request was made in, and calls the person who asked.
 */
export function arrivalGroupNotice(
  count: number,
  request: NoticeRequest,
  site: string,
  ping = false,
) {
  return card(
    [
      `### ${count === 1 ? "1 more file has" : `${count} more files have`} arrived`,
      ping && `<@${request.ownerId}>`,
      ...answers(request, count === 1 ? "It answers" : "They answer"),
      "-# The request page lists each file, with its download and when it is deleted.",
    ],
    requestButtons(request, site),
    ping ? request.ownerId : undefined,
  );
}
