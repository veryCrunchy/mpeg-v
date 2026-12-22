import type { AttachmentBuilder } from "seyfert";
import {
  type APIMessageActionRowComponent,
  type APIOverflowMenuComponent,
  ComponentType,
  MenuActionItemStyle,
} from "seyfert/lib/types/index.js";
import {
  type AudioVideoSettings,
  resolveAudioVideo,
  validateAudioVideoPatch,
} from "../../web/utils/core/audioVideo.ts";
import { formatBytes } from "../../web/utils/core/metrics.ts";
import { activityEnabled, latestComponents } from "utils/activity.ts";
import { cid } from "utils/customId.ts";
import {
  accentOf,
  attached,
  button,
  container,
  gallery,
  plain,
  type Reply,
  reply,
  row,
  text,
} from "utils/ui.ts";

/** One line naming every part of a waveform video's look. `parseLook` reads it back. */
export function describeLook(look: AudioVideoSettings): string {
  return `${look.visualization} · ${look.color} on ${look.background} · ${look.size} · ${look.fps} fps · ${look.bitrate} kbps`;
}
/**
 * Recovers the look from a result message, so "Change look" can start from
 * what the video actually used without the bot storing anything about it.
 */
export function parseLook(value: string): AudioVideoSettings | undefined {
  const match = value.match(
    /(wave|filled|dots|bars|classic) · (#[a-f\d]{6}) on (#[a-f\d]{6}) · (compact|standard|wide) · (15|24|30) fps · (64|128|192|256) kbps/i,
  );
  if (!match) return undefined;
  try {
    return resolveAudioVideo(
      validateAudioVideoPatch({
        visualization: match[1]!.toLowerCase(),
        color: match[2],
        background: match[3],
        size: match[4]!.toLowerCase(),
        fps: Number(match[5]),
        bitrate: Number(match[6]),
      }, false) as Partial<AudioVideoSettings>,
    );
  } catch {
    return undefined;
  }
}
/** The look the worker reports having used, after saved defaults were applied. */
export function lookFromHeader(
  value: string | null,
): AudioVideoSettings | undefined {
  if (!value) return undefined;
  try {
    return resolveAudioVideo(
      validateAudioVideoPatch(JSON.parse(value), false) as Partial<
        AudioVideoSettings
      >,
    );
  } catch {
    return undefined;
  }
}

/** Where a conversion's input came from, as carried in the follow-up buttons. */
export interface SourceRef {
  attachmentId: string;
  /** Present when the file is attached to a message the bot may read again. */
  channelId?: string;
  messageId?: string;
}
export const sourceArgs = (source: SourceRef) =>
  [source.channelId ?? "0", source.messageId ?? "0", source.attachmentId] as const;
export function sourceFromArgs(args: string[]): SourceRef | undefined {
  const [channelId, messageId, attachmentId] = args;
  if (!attachmentId || !/^\d{1,20}$/.test(attachmentId)) return undefined;
  const real = (id?: string) => id && /^[1-9]\d{0,19}$/.test(id) ? id : undefined;
  return {
    attachmentId,
    channelId: real(channelId),
    messageId: real(messageId),
  };
}

/**
 * Buttons under a result. `extra` holds less common actions: they sit in an
 * overflow menu beside the removal action where clients support one.
 */
function followUps(
  ownerId: string,
  ephemeral: boolean,
  first: APIMessageActionRowComponent[] = [],
  extra: [label: string, customId: string][] = [],
) {
  const remove = ephemeral ? "Dismiss" : "Delete";
  const open = activityEnabled() ? [button("Open in MPEG-V", cid("open"))] : [];
  if (!extra.length || !latestComponents()) {
    return row(
      ...first,
      ...open,
      ...extra.map(([label, id]) => button(label, id)),
      button(remove, cid("del", ownerId)),
    );
  }
  const more: APIOverflowMenuComponent = {
    type: ComponentType.OverflowMenu,
    groups: [{
      components: [
        ...extra.map(([label, id]) => ({
          type: ComponentType.MenuActionItem as const,
          style: MenuActionItemStyle.Default as const,
          label,
          custom_id: id,
        })),
        {
          type: ComponentType.MenuActionItem as const,
          style: MenuActionItemStyle.Danger as const,
          label: remove,
          custom_id: cid("del", ownerId),
        },
      ],
    }],
  };
  return row(...first, ...open, more);
}

export interface VideoResult {
  /** Name of the audio file, as the person knows it. */
  name: string;
  /** Name the video was uploaded under. */
  filename: string;
  file: AttachmentBuilder;
  ownerId: string;
  source: SourceRef;
  ephemeral: boolean;
  look?: AudioVideoSettings;
  milliseconds?: number;
  /** Link back to the message that held the audio. */
  jumpUrl?: string;
}
export function videoResult(result: VideoResult): Reply {
  const seconds = Number.isFinite(result.milliseconds)
    ? `${(result.milliseconds! / 1000).toFixed(1)} s`
    : "";
  const small = [result.look && describeLook(result.look), seconds].filter(
    Boolean,
  ).join(" · ");
  return reply([
    container([
      text(
        `**${plain(result.name)}**${
          result.jumpUrl ? ` · [original message](${result.jumpUrl})` : ""
        }`,
      ),
      gallery(result.filename),
      small && text(`-# ${small}`),
      followUps(
        result.ownerId,
        result.ephemeral,
        [
          button(
            "Change look",
            cid("restyle", result.ownerId, ...sourceArgs(result.source)),
          ),
        ],
        // Only offered when the message says which look it used.
        result.look
          ? [["Save look as my default", cid("savelook", result.ownerId)]]
          : [],
      ),
    ], accentOf(result.look?.color)),
  ], { ephemeral: result.ephemeral, files: [result.file] });
}

const inline = /\.(png|jpe?g|webp|gif|mp4|webm)$/i;
export interface FileResult {
  /** Name the result was uploaded under. */
  filename: string;
  size: number;
  file: AttachmentBuilder;
  ownerId: string;
  ephemeral: boolean;
  /** What was done, such as "Image to WebP". */
  detail?: string;
}
export function fileResult(result: FileResult): Reply {
  const small = [result.detail, formatBytes(result.size)].filter(Boolean).join(
    " · ",
  );
  return reply([
    container([
      // Images and videos play in place; everything else is a download card.
      inline.test(result.filename)
        ? gallery(result.filename)
        : attached(result.filename),
      text(`-# ${small}`),
      followUps(result.ownerId, result.ephemeral),
    ]),
  ], { ephemeral: result.ephemeral, files: [result.file] });
}
/**
 * A result card as it reads while its replacement is being made: the same
 * layout with its controls switched off and `note` as the small print.
 */
export function workingCard(components: unknown[], note: string): unknown[] {
  const copy = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      // Overflow menus cannot be switched off, so they wait out the render.
      return node.filter((item) =>
        (item as { type?: number })?.type !== ComponentType.OverflowMenu
      ).map(copy);
    }
    if (!node || typeof node !== "object") return node;
    const item = { ...node as Record<string, unknown> };
    if (
      item.type === ComponentType.Button && typeof item.custom_id === "string"
    ) item.disabled = true;
    if (
      item.type === ComponentType.TextDisplay &&
      typeof item.content === "string" && item.content.startsWith("-# ")
    ) item.content = `-# ${note}`;
    if ("components" in item) item.components = copy(item.components);
    return item;
  };
  return copy(components) as unknown[];
}
/** A short text result shown in the message itself, such as a checksum. */
export function textResult(
  title: string,
  body: string,
  ownerId: string,
  ephemeral: boolean,
): Reply {
  return reply([
    container([
      text(`**${title}**`),
      text(`\`\`\`\n${body.replace(/```/g, "ʼʼʼ").slice(0, 3500)}\n\`\`\``),
      row(button(ephemeral ? "Dismiss" : "Delete", cid("del", ownerId))),
    ]),
  ], { ephemeral });
}
/** Shown while a job runs. The button cancels the caller's own job only. */
export function progress(
  message: string,
  ownerId: string,
  ephemeral: boolean,
): Reply {
  return reply([
    container([
      text(`${message}\n-# This can take up to two minutes for large files.`),
      row(button("Cancel", cid("cancel", ownerId))),
    ]),
  ], { ephemeral });
}
