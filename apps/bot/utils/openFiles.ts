import { openablePage } from "../../web/utils/core/openPage.ts";
import { discordAttachmentUrl } from "../../mpeg-v/types/pendingOpen.ts";
import { activityEnabled, launchActivity, siteUrl } from "utils/activity.ts";
import { parseCid } from "utils/customId.ts";
import { type HandoffContext, openInActivity } from "utils/handoff.ts";
import {
  type FoundFile,
  type MessageLike,
  messageFiles,
  ownCard,
  rawComponents,
  recentResults,
  resultSourceArgs,
  withSizes,
} from "utils/resultFiles.ts";
import { sourceFromArgs } from "utils/results.ts";
import { openRoom, roomOf } from "utils/rooms.ts";
import { resolveSource, type SourceContext } from "utils/sources.ts";
import { customIds, notice } from "utils/ui.ts";

/** Discord allows three seconds to launch, and the handoff itself needs most of them. */
const LOOKUP_MS = 900;
async function within<T>(work: Promise<T>, milliseconds: number) {
  let timer: number | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(resolve, milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The files "Open in MPEG-V" should carry for a message. Under a waveform
 * video that is the audio it was made from, because every tool in the workspace
 * starts from the audio and the video can be made again there. The video
 * itself is used once the audio can no longer be found.
 */
export async function filesToOpen(
  ctx: SourceContext,
  message: MessageLike,
  request: typeof fetch = fetch,
): Promise<(FoundFile & { size: number })[]> {
  const started = Date.now();
  const left = () => Math.max(0, LOOKUP_MS - (Date.now() - started));
  const args = resultSourceArgs(message);
  const ref = args && sourceFromArgs(args);
  if (ref) {
    const audio = await within(
      resolveSource(ctx, ref).catch(() => undefined),
      left(),
    );
    if (audio) {
      const found = await withSizes([audio], left(), request);
      if (found.length) return found;
    }
  }
  const held = (message.id && recentResults.recall(message.id)) ||
    messageFiles(message);
  const own = await withSizes(held, left(), request);
  if (own.length) return own;
  // Nothing of its own: a forwarded message carries the files of the message
  // it passes on, and a reply is usually about the files of the one it answers.
  for (const other of related(message)) {
    const found = await withSizes(messageFiles(other), left(), request);
    if (found.length) return found;
  }
  // No upload anywhere, but the words may point at one: a pasted file link.
  return withSizes(linkedFiles(words(message)), left(), request);
}

/** What a message says: its own words, or those of the message it passes on. */
function words(message: MessageLike): string {
  const own = (message as Loose).content;
  if (typeof own === "string" && own.trim()) return own;
  for (const other of forwarded(message)) {
    const passed = (other as Loose).content;
    if (typeof passed === "string" && passed.trim()) return passed;
  }
  return "";
}
/** Discord file links written in a message, in the order they appear. */
export function linkedFiles(content: string): FoundFile[] {
  const found = new Map<string, FoundFile>();
  for (const [address] of content.matchAll(/https:\/\/[^\s<>()\[\]"']+/g)) {
    const url = discordAttachmentUrl(address);
    if (!url || found.has(url.pathname)) continue;
    let filename = url.pathname.split("/").at(-1) ?? "";
    try {
      filename = decodeURIComponent(filename);
    } catch { /* The name as written is good enough. */ }
    if (filename) found.set(url.pathname, { url: address, filename });
    if (found.size >= 10) break;
  }
  return [...found.values()];
}

/** File endings for the languages people name on a code block. */
const endings: Record<string, string> = {
  js: "js", javascript: "js", ts: "ts", typescript: "ts", json: "json",
  py: "py", python: "py", html: "html", css: "css", md: "md", markdown: "md",
  sh: "sh", bash: "sh", yaml: "yaml", yml: "yaml", xml: "xml", sql: "sql",
  csv: "csv", svg: "svg", toml: "toml", ini: "ini", diff: "diff",
};
/**
 * A message with nothing but words opens as a text file. One code block on
 * its own opens as that code, named after its language, without the fences.
 */
export function textToOpen(
  message: MessageLike,
): { name: string; content: string } | undefined {
  const said = words(message).trim().slice(0, 8000);
  if (!said) return undefined;
  const block = said.match(/^```([\w+#-]*)\n([\s\S]*?)\n?```$/);
  if (block && block[2]!.trim() && !block[2]!.includes("```")) {
    const ending = endings[block[1]!.toLowerCase()] ?? "txt";
    return { name: `snippet.${ending}`, content: block[2]! };
  }
  return { name: "message.txt", content: said };
}

type Loose = Record<string, unknown>;
/** The messages this one passes on or answers, as far as Discord sent them along. */
function related(message: MessageLike): MessageLike[] {
  const held = message as Loose;
  const answered = held.referencedMessage ?? held.referenced_message;
  return [...forwarded(message), answered as MessageLike | undefined].filter(
    (item): item is MessageLike => Boolean(item) && typeof item === "object",
  );
}
/** The messages a forwarded message passes on. */
function forwarded(message: MessageLike): MessageLike[] {
  const held = message as Loose;
  const passed = (held.messageSnapshots ?? held.message_snapshots) as
    | { message?: MessageLike }[]
    | undefined;
  return (Array.isArray(passed) ? passed.map((item) => item?.message) : [])
    .filter((item): item is MessageLike => Boolean(item) && typeof item === "object");
}

/** True for a card that showed a file made by MPEG-V, whether or not it is still there. */
const heldResult = (message: MessageLike) =>
  ownCard(message) &&
  customIds(rawComponents(message)).some((id) => /^mv:(open|restyle)\b/.test(id));

const LINK = 5;
/**
 * The page one of MPEG-V's own messages is about: the first of its link
 * buttons that leads to an openable page of this site. A file request leads
 * to its upload page, a shared file to its download page.
 */
export function pageToOpen(
  message: MessageLike,
  applicationId: string | undefined,
  site = siteUrl("/"),
): string | undefined {
  // Only our own messages: a link in anyone else's message is never followed.
  if (
    !site || !applicationId ||
    message.author?.id !== applicationId &&
      message.applicationId !== applicationId
  ) return undefined;
  const origin = new URL(site).origin;
  let page: string | undefined;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Loose;
    if (item.style === LINK && typeof item.url === "string") {
      page ??= openablePage(item.url, origin);
    }
    for (const key of ["components", "accessory"]) visit(item[key]);
  };
  visit(rawComponents(message));
  // A stats card has no link of its own when it is posted for everyone.
  return page ?? statsPage(message);
}
/** The stats page for the numbers a stats card shows. */
function statsPage(message: MessageLike): string | undefined {
  for (const id of customIds(rawComponents(message))) {
    const parsed = parseCid(id);
    if (parsed?.route !== "statsv") continue;
    const [scope, owner] = parsed.args;
    return openablePage(
      scope === "guild" && /^\d{1,20}$/.test(owner ?? "")
        ? `/stats?guild=${owner}`
        : "/stats",
    );
  }
  return undefined;
}
const ours = (message: MessageLike, applicationId: string | undefined) =>
  Boolean(applicationId) &&
  (message.author?.id === applicationId ||
    message.applicationId === applicationId);

/** Opens what a message holds in the workspace, as the first response. */
export async function openMessage(
  ctx: HandoffContext & SourceContext & {
    interaction: { applicationId?: string };
  },
  message: MessageLike,
  request: typeof fetch = fetch,
): Promise<boolean> {
  // Says why the workspace is unavailable before anything is looked up.
  if (!activityEnabled()) return openInActivity(ctx, [], message.id);
  // A board or document card opens its room, not the files of its last save.
  const room = roomOf(message, ctx.interaction.applicationId);
  if (room) return openRoom(ctx, message, room);
  const files = await filesToOpen(ctx, message, request);
  const page = files.length
    ? undefined
    : pageToOpen(message, ctx.interaction.applicationId);
  // A result card whose file is gone, rather than a message with nothing in it.
  if (!files.length && !page && heldResult(message)) {
    await ctx.write(notice(
      "This result is too old to reopen. Run the conversion again, then open the new result.",
    ));
    return false;
  }
  if (files.length || page) return openInActivity(ctx, files, message.id, page);
  // One of MPEG-V's own messages that leads nowhere in particular, such as
  // an invite or the help card: the workspace itself is what it is about.
  if (ours(message, ctx.interaction.applicationId)) return launchActivity(ctx);
  // Anyone else's message with only words opens as text.
  return openInActivity(ctx, [], message.id, undefined, textToOpen(message));
}
