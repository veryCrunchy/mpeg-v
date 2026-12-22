import type { AttachmentBuilder, TopLevelBuilders } from "seyfert";
import {
  type APIActionRowComponent,
  type APIButtonComponent,
  type APIChannelSelectComponent,
  type APIMessageActionRowComponent,
  type APIMessageComponentEmoji,
  type APISelectMenuOption,
  type APISeparatorComponent,
  type APIStringSelectComponent,
  type APITextDisplayComponent,
  type APIThumbnailComponent,
  ButtonStyle,
  type ChannelType,
  ComponentType,
  MessageFlags,
  type RESTAPIContainerComponent,
  type RESTAPIFileComponent,
  type RESTAPIMediaGalleryComponent,
  type RESTAPISectionComponent,
  SelectMenuDefaultValueType,
} from "seyfert/lib/types/index.js";
import { rememberSent } from "utils/resultFiles.ts";

/** Top-level message components, in the plain form seyfert passes through unchanged. */
export type TopLevel = ReturnType<TopLevelBuilders["toJSON"]>;
export type Row = APIActionRowComponent<APIMessageActionRowComponent>;
type Inside = RESTAPIContainerComponent["components"][number];

export const ACCENT = {
  brand: 0xff893a,
  error: 0xef4444,
  success: 0x80ed99,
} as const;

/** Text sent through here is ours; anything a person typed goes through `plain` first. */
export const text = (content: string): APITextDisplayComponent => ({
  type: ComponentType.TextDisplay,
  content: content.slice(0, 4000),
});
export const separator = (): APISeparatorComponent => ({
  type: ComponentType.Separator,
  divider: true,
});
export const row = (...components: APIMessageActionRowComponent[]): Row => ({
  type: ComponentType.ActionRow,
  components,
});
export function button(
  label: string,
  customId: string,
  style:
    | ButtonStyle.Primary
    | ButtonStyle.Secondary
    | ButtonStyle.Success
    | ButtonStyle.Danger = ButtonStyle.Secondary,
  disabled = false,
): APIButtonComponent {
  if (customId.length > 100) throw new Error("Component id is too long.");
  return {
    type: ComponentType.Button,
    style,
    label,
    custom_id: customId,
    disabled,
  };
}
export const link = (
  label: string,
  url: string,
  emoji?: APIMessageComponentEmoji,
): APIButtonComponent => ({
  type: ComponentType.Button,
  style: ButtonStyle.Link,
  label,
  url,
  ...(emoji ? { emoji } : {}),
});
export interface Choice {
  label: string;
  value: string;
  description?: string;
  emoji?: string;
}
export function select(
  customId: string,
  placeholder: string,
  choices: Choice[],
  disabled = false,
): APIStringSelectComponent {
  if (customId.length > 100) throw new Error("Component id is too long.");
  return {
    type: ComponentType.StringSelect,
    custom_id: customId,
    placeholder: placeholder.slice(0, 150),
    disabled,
    options: choices.slice(0, 25).map((choice): APISelectMenuOption => ({
      label: choice.label.slice(0, 100),
      value: choice.value,
      ...(choice.description
        ? { description: choice.description.slice(0, 100) }
        : {}),
      ...(choice.emoji
        ? { emoji: { name: choice.emoji } as APIMessageComponentEmoji }
        : {}),
    })),
  };
}
export function channelSelect(
  customId: string,
  placeholder: string,
  options: { selected?: string; types?: ChannelType[]; disabled?: boolean } =
    {},
): APIChannelSelectComponent {
  return {
    type: ComponentType.ChannelSelect,
    custom_id: customId,
    placeholder,
    disabled: options.disabled ?? false,
    channel_types: options.types,
    ...(options.selected
      ? {
        default_values: [{
          id: options.selected,
          type: SelectMenuDefaultValueType.Channel,
        }],
      }
      : {}),
  };
}
/** A small uploaded picture for the side of a section. The name must match the upload. */
export const thumbnail = (
  filename: string,
  description: string,
): APIThumbnailComponent => ({
  type: ComponentType.Thumbnail,
  media: { url: `attachment://${filename}` },
  description: description.slice(0, 1024),
});
/** Text with one control or a small picture beside it. */
export const section = (
  content: string,
  accessory: APIButtonComponent | APIThumbnailComponent,
): RESTAPISectionComponent => ({
  type: ComponentType.Section,
  components: [text(content)],
  accessory,
});
export const container = (
  components: (Inside | false | undefined | "")[],
  accent: number = ACCENT.brand,
): RESTAPIContainerComponent => ({
  type: ComponentType.Container,
  accent_color: accent,
  components: components.filter(Boolean) as Inside[],
});
/** Shows uploaded images and videos inline. Names must match the uploaded files. */
export const gallery = (...filenames: string[]): RESTAPIMediaGalleryComponent => ({
  type: ComponentType.MediaGallery,
  items: filenames.slice(0, 10).map((name) => ({
    media: { url: `attachment://${name}` },
  })),
});
/** One uploaded picture, with a description for people who cannot see it. */
export const picture = (
  filename: string,
  description: string,
): RESTAPIMediaGalleryComponent => ({
  type: ComponentType.MediaGallery,
  items: [{
    media: { url: `attachment://${filename}` },
    description: description.slice(0, 1024),
  }],
});
export const attached = (filename: string): RESTAPIFileComponent => ({
  type: ComponentType.File,
  file: { url: `attachment://${filename}` },
});

/**
 * Discord renames uploads that contain spaces or unusual characters, which
 * would break the attachment:// reference to them. This keeps a name it leaves alone.
 */
export function uploadName(name: string, fallback = "result"): string {
  const clean = (value: string) =>
    value.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\w.\-]+/g, "_");
  const extension = name.match(/\.([A-Za-z\d]{1,10})$/)?.[1];
  const stem = clean(extension ? name.slice(0, -extension.length - 1) : name)
    .replace(/^[._]+/, "").slice(-70);
  return `${/[A-Za-z\d]/.test(stem) ? stem : fallback}${
    extension ? `.${extension}` : ""
  }`;
}
/** Keeps names and other outside text from being read as formatting or mentions. */
export function plain(value: string, limit = 120): string {
  const clipped = value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
  return clipped.replace(/[\r\n\t]+/g, " ").replace(/([\\`*_~|<>@#\[\]()])/g, "\\$1");
}
/** Hex colour as Discord's accent number, or the brand colour when invalid. */
export const accentOf = (hex: string | undefined): number =>
  hex && /^#[a-f\d]{6}$/i.test(hex) ? parseInt(hex.slice(1), 16) : ACCENT.brand;

export interface Reply {
  components: TopLevel[];
  flags: number;
  allowed_mentions: { parse: never[]; replied_user?: boolean };
  files?: AttachmentBuilder[];
  /** Only ever empty: an edit that should drop the files the message had. */
  attachments?: [];
}
/** Every reply uses Components V2 and never pings anyone. */
export function reply(
  components: (TopLevel | false | undefined)[],
  options: { ephemeral?: boolean; files?: AttachmentBuilder[] } = {},
): Reply {
  return {
    components: components.filter(Boolean) as TopLevel[],
    flags: MessageFlags.IsComponentsV2 |
      (options.ephemeral ? MessageFlags.Ephemeral : 0),
    allowed_mentions: { parse: [] },
    ...(options.files?.length ? { files: options.files } : {}),
  };
}
/** Visibility is fixed by the first response; later edits may only carry the layout flag. */
export const edited = (body: Reply): Reply => ({
  ...body,
  flags: body.flags & ~MessageFlags.Ephemeral,
});
/**
 * An edit that redraws a message whole. Files the message had are dropped
 * unless the new layout brings its own, so nothing stale stays attached.
 */
export const replaced = (body: Reply): Reply =>
  body.files?.length ? edited(body) : { ...edited(body), attachments: [] };
interface Sendable {
  interaction?: { replied?: boolean };
  editOrReply(body: Reply): unknown;
}
/** Answers the interaction, or edits the answer when one was already sent or deferred. */
export async function send(ctx: Sendable, body: Reply) {
  const sent = await ctx.editOrReply(
    ctx.interaction?.replied ? edited(body) : body,
  );
  remember(sent, body);
  return sent;
}
/** Results can be reopened in the workspace, so what was sent is noted for a while. */
export function remember(sent: unknown, body: Reply) {
  if (body.files?.length && customIds(body.components).includes("mv:open")) {
    rememberSent(sent, body.files);
  }
}
export interface NoticeOptions {
  title?: string;
  hint?: string;
  tone?: keyof typeof ACCENT;
  buttons?: APIMessageActionRowComponent[];
  ephemeral?: boolean;
}
/** A short card: optional title, one message, optional small print and buttons. */
export function notice(message: string, options: NoticeOptions = {}): Reply {
  return reply([
    container([
      text(
        [
          options.title ? `### ${options.title}` : "",
          message,
          options.hint ? `-# ${options.hint}` : "",
        ].filter(Boolean).join("\n"),
      ),
      options.buttons?.length ? row(...options.buttons) : undefined,
    ], ACCENT[options.tone ?? "brand"]),
  ], { ephemeral: options.ephemeral ?? true });
}
/**
 * The message a person should see for a failure. Transport errors are replaced
 * with `fallback` so internal addresses and stack details never reach chat.
 */
export function failureText(
  error: unknown,
  fallback: string,
  internal = /fetch|http|network|abort|timeout|stream|econn|socket/i,
): string {
  return error instanceof Error && error.message && !internal.test(error.message)
    ? error.message.slice(0, 500)
    : fallback;
}

/** Where components hold other components, across layouts, menus and modals. */
const nested = ["components", "accessory", "component", "items", "groups"];
/** All visible words in a reply, in reading order. Used by tests and by restyle. */
export function plainText(value: unknown): string {
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (typeof item.content === "string") parts.push(item.content);
    if (typeof item.label === "string") parts.push(item.label);
    if (typeof item.placeholder === "string") parts.push(item.placeholder);
    for (const key of [...nested, "options"]) visit(item[key]);
  };
  visit(value);
  return parts.join("\n");
}
/** Every custom id in a reply, for checking limits and wiring in tests. */
export function customIds(value: unknown): string[] {
  const ids: string[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (typeof item.custom_id === "string") ids.push(item.custom_id);
    for (const key of nested) visit(item[key]);
  };
  visit(value);
  return ids;
}
/** Discord counts nested components towards its limit of 40 per message. */
export function componentCount(value: unknown): number {
  let count = 0;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (typeof item.type === "number") count++;
    for (const key of nested) visit(item[key]);
  };
  visit(value);
  return count;
}
