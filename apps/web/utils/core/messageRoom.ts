import { validDiscordId } from "./audioVideo.ts";

/**
 * A board or document started in chat with /board or /document. Its room
 * belongs to the message the bot posted: that message carries the Join button
 * and the last saved copy of the work. The bot, the worker and the website all
 * read this file, so it uses nothing only one of them has.
 */

export const roomKinds = ["board", "doc"] as const;
export type RoomKind = typeof roomKinds[number];
export const isRoomKind = (value: unknown): value is RoomKind =>
  (roomKinds as readonly unknown[]).includes(value);
export const kindName = (kind: RoomKind) =>
  kind === "board" ? "Board" : "Document";
export const ROOM_NAME_LENGTH = 60;

const MIB = 1024 * 1024;
/** What every chat takes, and the most any takes. */
export const LEAST_UPLOAD = 10 * MIB, MOST_UPLOAD = 500 * MIB;
/** A command's token edits its message for a quarter of an hour. */
export const TOKEN_MS = 15 * 60_000;

/** A file the message holds: part of the last save. */
export interface SavedFile {
  url: string;
  name: string;
  size: number;
}
/** What the bot notes about a message when someone starts or joins from it. */
export interface RoomRecordInput {
  kind: RoomKind;
  channelId: string;
  guildId?: string;
  starterId: string;
  /** The most a message's files may weigh here, as Discord told the bot. */
  limit: number;
  saved: SavedFile[];
  name?: string;
  /** Only the person who started it sees the message, so nothing is saved into it. */
  hidden?: boolean;
  /** Edits the message without the bot being a member here, while it lasts. */
  token?: string;
  /** Set by the command itself, so the start is counted once. */
  started?: boolean;
}
/** What the website is told once a person may enter. */
export interface RoomGrant extends Omit<RoomRecordInput, "token" | "started"> {
  id: string;
}

const attachment = (value: unknown) => {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password &&
      !url.port &&
      ["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) &&
      /^\/(?:ephemeral-)?attachments\/\d+\/\d+\/[^/]+$/.test(url.pathname);
  } catch {
    return false;
  }
};
/** Discord's own attachment addresses only. */
export const savedFileUrl = (value: unknown): URL | undefined =>
  attachment(value) ? new URL(value as string) : undefined;

/** Checks what the bot sent. Throws a plain message on anything else. */
export function validateRoomRecord(value: unknown): RoomRecordInput {
  const input = value as Partial<RoomRecordInput> | null;
  if (
    !input || typeof input !== "object" || !isRoomKind(input.kind) ||
    !validDiscordId(input.channelId) || !validDiscordId(input.starterId) ||
    (input.guildId !== undefined && !validDiscordId(input.guildId)) ||
    !Array.isArray(input.saved) || input.saved.length > 10 ||
    (input.token !== undefined &&
      (typeof input.token !== "string" || !/^[\w.-]{20,400}$/.test(input.token)))
  ) throw new Error("Invalid room.");
  const saved = input.saved.map((file): SavedFile => {
    if (
      !file || typeof file !== "object" || !attachment(file.url) ||
      typeof file.name !== "string" || !file.name || file.name.length > 200 ||
      !Number.isSafeInteger(file.size) || file.size < 0
    ) throw new Error("Invalid room.");
    return { url: file.url, name: file.name, size: file.size };
  });
  const limit = Number.isSafeInteger(input.limit)
    ? Math.min(MOST_UPLOAD, Math.max(LEAST_UPLOAD, input.limit!))
    : LEAST_UPLOAD;
  const name = cleanRoomName(input.name);
  return {
    kind: input.kind,
    channelId: input.channelId,
    starterId: input.starterId,
    limit,
    saved,
    ...(input.guildId ? { guildId: input.guildId } : {}),
    ...(name ? { name } : {}),
    ...(input.hidden === true ? { hidden: true } : {}),
    ...(input.token ? { token: input.token } : {}),
    ...(input.started === true ? { started: true } : {}),
  };
}

// Control characters and marks that reorder text have no place in a name.
const unwanted = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** A name as typed, made safe to keep: one line, no hidden marks, not too long. */
export function cleanRoomName(value: unknown): string {
  const name = typeof value === "string"
    ? value.replace(unwanted, " ").replace(/\s+/g, " ").trim()
    : "";
  return [...name].slice(0, ROOM_NAME_LENGTH).join("");
}

/**
 * Discord renames uploads with spaces or unusual characters, which would break
 * the card's reference to them. This is a name it leaves alone.
 */
export function savedName(name: string, extension: string): string {
  const stem = name.normalize("NFKD").replace(/\p{M}/gu, "")
    .replace(/[^\w\-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
  return `${/[A-Za-z\d]/.test(stem) ? stem : "untitled"}.${extension}`;
}
export const SAVED_BOARD = "mvboard", SAVED_DOC = "md", SAVED_PICTURE = "png";
/** The file of the last save a room is opened again from. */
export const savedWork = <T extends { name: string }>(files: T[], kind: RoomKind) =>
  files.find((file) =>
    file.name.toLowerCase().endsWith(`.${kind === "board" ? SAVED_BOARD : SAVED_DOC}`)
  );
export const savedPicture = <T extends { name: string }>(files: T[]) =>
  files.find((file) => file.name.toLowerCase().endsWith(`.${SAVED_PICTURE}`));

// The card. Components are written as Discord's own JSON, so the bot and the
// website build the same message.

const escaped = /([\\`*_~|<>@#\[\]()])/g;
const shown = (name: string) => name.replace(escaped, "\\$1");
/** `mv:room:<action>:<kind>:<starter>`: all a button press needs to know. */
export const roomButton = (
  action: "join" | "end",
  kind: RoomKind,
  starterId: string,
) => `mv:room:${action}:${kind}:${starterId}`;

export interface RoomCard {
  kind: RoomKind;
  name: string;
  starterId: string;
  /** When the work was last saved into the message, in milliseconds. */
  savedAt?: number;
  /** Names of the uploads this message shows. */
  picture?: string;
  file?: string;
  ended?: boolean;
  /** Shown to its starter alone, where the bot may not post. */
  hidden?: boolean;
}
export function roomCardText(card: RoomCard): string {
  const what = card.kind === "board" ? "A board" : "A document";
  if (card.hidden) {
    return [
      `### ${shown(card.name || kindName(card.kind))}`,
      `${what}. Only you see this: MPEG-V may not post in this channel.`,
      "Press Join, then Invite in the workspace to bring others in.",
      "-# Not saved here. Use Export in the workspace to keep it.",
    ].join("\n");
  }
  const saved = card.savedAt
    ? `-# Saved <t:${Math.floor(card.savedAt / 1000)}:R>`
    : "-# Nothing saved yet";
  return [
    `### ${shown(card.name || kindName(card.kind))}`,
    card.ended
      ? `${what} started by <@${card.starterId}>. Ended.`
      : `${what} started by <@${card.starterId}>. Press Join to work on it together.`,
    saved,
  ].join("\n");
}
/** The message's top-level components. Send them with the Components V2 flag. */
export function roomCard(card: RoomCard): unknown[] {
  return [{
    type: 17,
    accent_color: 0xff893a,
    components: [
      { type: 10, content: roomCardText(card) },
      ...(card.picture
        ? [{
          type: 12,
          items: [{
            media: { url: `attachment://${card.picture}` },
            description: `${kindName(card.kind)} as last saved`,
          }],
        }]
        : []),
      ...(card.file
        ? [{ type: 13, file: { url: `attachment://${card.file}` } }]
        : []),
      ...(card.ended ? [] : [{
        type: 1,
        components: [
          {
            type: 2,
            style: 1,
            label: "Join",
            custom_id: roomButton("join", card.kind, card.starterId),
          },
          // Nobody else can join from a card only its starter sees.
          ...(card.hidden ? [] : [{
            type: 2,
            style: 2,
            label: "End",
            custom_id: roomButton("end", card.kind, card.starterId),
          }]),
        ],
      }]),
    ],
  }];
}

/** What a card says about itself, read back from a message Discord sent us. */
export function readRoomCard(
  components: unknown,
): { name: string; savedAt?: number } | undefined {
  let content: string | undefined;
  const visit = (node: unknown) => {
    if (content !== undefined) return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (item.type === 10 && typeof item.content === "string") {
      content = item.content;
      return;
    }
    visit(item.components);
  };
  visit(components);
  const heading = content?.match(/^### (.*)$/m)?.[1];
  if (heading === undefined) return;
  const seconds = Number(content!.match(/<t:(\d{1,12}):[a-zA-Z]>/)?.[1]);
  return {
    name: cleanRoomName(heading.replace(/\\(.)/g, "$1")),
    ...(seconds > 0 ? { savedAt: seconds * 1000 } : {}),
  };
}
