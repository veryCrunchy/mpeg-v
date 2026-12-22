import { discordAttachmentUrl } from "../../mpeg-v/types/pendingOpen.ts";
import { parseCid } from "utils/customId.ts";

/** A file a message shows, with whatever Discord said about it. */
export interface FoundFile {
  url: string;
  filename: string;
  /** Missing for media shown in a gallery: Discord does not report its size there. */
  size?: number;
  contentType?: string | null;
}
export interface MessageLike {
  id?: string;
  attachments?: readonly unknown[] | null;
  components?: readonly unknown[] | null;
  author?: { id?: string } | null;
  applicationId?: string | null;
}

/** The message's components as Discord sent them, without the library's wrappers. */
export function rawComponents(message: MessageLike | undefined): unknown[] {
  return (message?.components ?? []).map((component) =>
    component && typeof component === "object" && "data" in component
      ? component.data
      : component
  );
}
/** Where components hold other components or media items. */
const nested = ["components", "accessory", "component", "items", "groups"];
function walk(node: unknown, visit: (item: Record<string, unknown>) => void) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (!node || typeof node !== "object") return;
  const item = node as Record<string, unknown>;
  visit(item);
  for (const key of nested) walk(item[key], visit);
}
const FILE = 13;
const text = (value: unknown) =>
  typeof value === "string" && value ? value : undefined;
const whole = (value: unknown) =>
  Number.isSafeInteger(value) && (value as number) > 0
    ? value as number
    : undefined;
/** The name Discord stored the upload under, taken from its address. */
function nameOf(url: URL): string {
  const last = url.pathname.split("/").at(-1) ?? "";
  try {
    return decodeURIComponent(last) || "file";
  } catch {
    return last || "file";
  }
}

/**
 * Every file a message carries: its attachment list, and the files shown by a
 * media gallery or file component. Cards the bot sends keep their files in the
 * components only, so the attachment list alone would miss them.
 */
export function messageFiles(message: MessageLike | undefined): FoundFile[] {
  // Keyed by the address without its signature, so one upload is listed once.
  const found = new Map<string, FoundFile>();
  const byName = new Map<string, FoundFile>();
  const add = (file: FoundFile) => {
    const key = discordAttachmentUrl(file.url)?.pathname ?? file.url;
    const known = found.get(key);
    if (!known) {
      found.set(key, file);
      byName.set(file.filename, file);
      return;
    }
    known.size ??= file.size;
    known.contentType ??= file.contentType;
  };
  for (const entry of message?.attachments ?? []) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const url = text(item.url), parsed = discordAttachmentUrl(url);
    const filename = text(item.filename) ?? (parsed && nameOf(parsed));
    // Kept even when the address is not Discord's, so the handoff can count
    // it among the files it left out.
    if (!url || !filename) continue;
    add({
      url,
      filename,
      size: whole(item.size),
      contentType: text(item.contentType) ?? text(item.content_type),
    });
  }
  walk(rawComponents(message), (item) => {
    // Gallery items have no type of their own; thumbnails do and are decoration.
    const media = item.type === FILE
      ? item.file
      : item.type === undefined
      ? item.media
      : undefined;
    if (!media || typeof media !== "object") return;
    const unfurled = media as Record<string, unknown>;
    const address = text(unfurled.url);
    if (!address) return;
    if (address.startsWith("attachment://")) {
      // Already listed above when the message came with its attachments.
      const listed = byName.get(address.slice("attachment://".length));
      if (listed) listed.size ??= whole(item.size);
      return;
    }
    const url = discordAttachmentUrl(address);
    if (!url) return;
    add({
      url: address,
      filename: text(item.name) ?? nameOf(url),
      size: whole(item.size),
      contentType: text(unfurled.content_type),
    });
  });
  return [...found.values()];
}

/** The audio a waveform video was made from, as named by its "Change look" button. */
export function resultSourceArgs(
  message: MessageLike | undefined,
): string[] | undefined {
  let args: string[] | undefined;
  walk(rawComponents(message), (item) => {
    const parsed = typeof item.custom_id === "string"
      ? parseCid(item.custom_id)
      : undefined;
    // The first argument is the owner; the rest locate the audio.
    if (parsed?.route === "restyle") args ??= parsed.args.slice(1);
  });
  return args;
}
/** True for cards this bot sent, which keep their files in components. */
export function ownCard(message: MessageLike | undefined): boolean {
  let own = false;
  walk(rawComponents(message), (item) => {
    if (typeof item.custom_id === "string" && parseCid(item.custom_id)) {
      own = true;
    }
  });
  return own;
}

/**
 * What recent result messages contain, by message id. Same short life as the
 * worker's result cache: a few minutes, a fixed number of entries, memory only.
 */
export class RecentResults {
  private items = new Map<string, { files: FoundFile[]; expires: number }>();
  constructor(private ttl = 10 * 60_000, private capacity = 500) {}
  remember(messageId: string, files: FoundFile[], now = Date.now()) {
    if (!files.length) return;
    this.items.delete(messageId);
    for (const [id, item] of this.items) {
      if (item.expires > now && this.items.size < this.capacity) break;
      this.items.delete(id);
    }
    this.items.set(messageId, { files, expires: now + this.ttl });
  }
  recall(messageId: string, now = Date.now()): FoundFile[] | undefined {
    const item = this.items.get(messageId);
    if (!item) return undefined;
    if (item.expires > now) return item.files;
    this.items.delete(messageId);
    return undefined;
  }
  forget(messageId: string) {
    this.items.delete(messageId);
  }
  get size() {
    return this.items.size;
  }
}
export const recentResults = new RecentResults();

/** Sizes of uploads the bot is about to send, for files Discord lists without one. */
const uploadSizes = new WeakMap<object, number>();
export function sized<T extends object>(upload: T, bytes: number): T {
  if (Number.isSafeInteger(bytes) && bytes > 0) uploadSizes.set(upload, bytes);
  return upload;
}
interface Upload {
  data?: { filename?: string };
}
/**
 * Notes what a result message holds once Discord has stored it. The response
 * to sending carries the addresses of its files.
 */
export function rememberSent(
  sent: unknown,
  uploads: readonly object[] = [],
  results = recentResults,
) {
  if (!sent || typeof sent !== "object") return;
  const message = sent as MessageLike;
  if (typeof message.id !== "string") return;
  const files = messageFiles(message);
  for (const file of files) {
    if (file.size) continue;
    const upload = uploads.find((item) =>
      (item as Upload).data?.filename === file.filename
    );
    file.size = upload && uploadSizes.get(upload);
  }
  // An edit can replace the files, so the newest answer wins.
  results.forget(message.id);
  results.remember(message.id, files);
}

/**
 * Asks Discord how large a file is when the message did not say. Files whose
 * size cannot be learned in time are left out.
 */
export async function withSizes(
  files: FoundFile[],
  timeout = 900,
  request: typeof fetch = fetch,
): Promise<(FoundFile & { size: number })[]> {
  let asked = 0;
  const sizes = await Promise.all(files.map(async (file) => {
    if (file.size) return file.size;
    // A message can show a hundred pictures; the handoff takes ten files.
    if (!discordAttachmentUrl(file.url) || ++asked > 10) return undefined;
    try {
      const response = await request(file.url, {
        method: "HEAD",
        redirect: "error",
        signal: AbortSignal.timeout(timeout),
      });
      await response.body?.cancel();
      const length = Number(response.headers.get("Content-Length"));
      return response.ok ? whole(length) : undefined;
    } catch {
      return undefined;
    }
  }));
  return files.flatMap((file, index) =>
    sizes[index] ? [{ ...file, size: sizes[index]! }] : []
  );
}

const unfurled = (media: unknown, attachments: boolean) => {
  const address = text((media as Record<string, unknown> | undefined)?.url);
  const url = address && discordAttachmentUrl(address);
  return {
    url: url && attachments ? `attachment://${nameOf(url)}` : address ?? "",
  };
};
/**
 * Components received from Discord, in a form that can be sent back to show
 * the same card again. Media Discord already holds is referred to by name, or
 * by its address when `attachments` is false.
 */
export function resendable(components: unknown[], attachments = true): unknown[] {
  const copy = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(copy);
    if (!node || typeof node !== "object") return node;
    const item = { ...node as Record<string, unknown> };
    if (item.type === FILE) {
      // File components only accept a reference to an attachment.
      return { type: FILE, file: unfurled(item.file, true), spoiler: item.spoiler };
    }
    if (item.media && typeof item.media === "object") {
      item.media = unfurled(item.media, attachments);
    }
    for (const key of nested) if (key in item) item[key] = copy(item[key]);
    return item;
  };
  return components.map(copy);
}
