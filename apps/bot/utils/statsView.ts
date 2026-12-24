import { AttachmentBuilder } from "seyfert";
import {
  formatBytes,
  formatDuration,
  type MetricScope,
  type MetricSummary,
} from "../../web/utils/core/metrics.ts";
import { siteUrl } from "utils/activity.ts";
import { cid } from "utils/customId.ts";
import { pictureLimit } from "utils/rateLimit.ts";
import { statsCard, statsRequest } from "utils/stats.ts";
import {
  button,
  container,
  link,
  picture,
  plain,
  type Reply,
  reply,
  row,
  select,
  text,
} from "utils/ui.ts";
import { workerBytes } from "utils/worker.ts";

/** What the picture can chart. The worker draws the same six. */
export const statsViews = [
  ["days", "Last 30 days", "Jobs per day"],
  ["months", "Last 12 months", "Jobs per month"],
  ["all", "All time", "Jobs per month since the first one"],
  ["tools", "By tool", "Which tools were used most"],
  ["formats", "By format", "Which kinds of file came in"],
  ["sources", "By how jobs started", "Commands, menus, buttons, automatic replies, the website and the Activity"],
] as const;
export type StatsView = typeof statsViews[number][0];
export const isStatsView = (value: unknown): value is StatsView =>
  statsViews.some(([view]) => view === value);

export type StatsOwner = "me" | "server" | "other";
export interface StatsRequest {
  scope: MetricScope;
  id: string;
  /** Plain words, as they should appear in the picture. */
  title: string;
  owner: StatsOwner;
  /** Who is looking, which is who the picture limit counts against. */
  viewerId: string;
  view?: StatsView;
  /** Set for a card everyone in the channel sees. Private when left out. */
  shared?: boolean;
}
export const statsTitle = (owner: StatsOwner, name?: string) =>
  owner === "me"
    ? "Your MPEG-V usage"
    : owner === "server"
    ? "This server's MPEG-V usage"
    : `MPEG-V usage of ${name ?? "this person"}`;
/** Reads the title back from a card, so a redraw keeps the name it was opened with. */
export function shownTitle(words: string): string | undefined {
  const bold = words.match(/^\*\*(.+?)\*\*$/m)?.[1];
  return bold?.replace(/\\(.)/g, "$1").slice(0, 100);
}

const count = (value: number) => value.toLocaleString("en-US");
const day = (value: string | null) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:D>` : "";
};
/** The headline numbers in words, for screen readers and for clients without images. */
export function keyNumbers(summary: MetricSummary): string {
  const first = day(summary.first), last = day(summary.last);
  return [
    [
      `**${count(summary.total)}** ${summary.total === 1 ? "job" : "jobs"}`,
      summary.members !== undefined && `${count(summary.members)} people`,
      `${formatDuration(summary.mediaMs)} of audio and video`,
      `${formatBytes(summary.inputBytes)} in`,
      summary.roomMs > 0 &&
      `${formatDuration(summary.roomMs)} in shared rooms`,
      summary.translateMs > 0 &&
      `${formatDuration(summary.translateMs)} of voice translation`,
    ].filter(Boolean).join(" · "),
    first && last ? `-# First job ${first} · latest ${last}` : "",
  ].filter(Boolean).join("\n");
}

interface Drawn {
  file: AttachmentBuilder;
  filename: string;
  description: string;
}
async function draw(request: StatsRequest, view: StatsView): Promise<Drawn> {
  const { bytes, headers } = await workerBytes("/render/stats", {
    scope: request.scope,
    id: request.id,
    view,
    title: request.title.slice(0, 100),
  }, 2 * 1024 * 1024);
  let description = "";
  try {
    description = decodeURIComponent(headers.get("X-Image-Description") ?? "");
  } catch { /* The numbers are in the text above the picture as well. */ }
  // A new name each time, so a client never shows the previous chart.
  const filename = `usage-${view}-${Date.now().toString(36)}.png`;
  return {
    filename,
    description: description || `${request.title}, drawn as a chart.`,
    file: new AttachmentBuilder({ filename, resolvable: bytes, type: "buffer" }),
  };
}

/**
 * The stats card: key numbers in words, a drawn chart, and a menu that
 * redraws it for another range or breakdown. Falls back to the numbers in
 * words when the picture cannot be made.
 */
export async function statsReply(
  request: StatsRequest,
  allowed = pictureLimit.take(request.viewerId),
): Promise<Reply> {
  const view = request.view ?? "days";
  const stats = await statsRequest(request.scope, request.id);
  const page = request.owner === "other"
    ? undefined
    : siteUrl("/stats", request.scope === "guild" ? { guild: request.id } : {});
  const words = () =>
    statsCard({
      title: plain(request.title),
      view: stats,
      owner: request.owner,
      page,
      removableBy: request.shared ? request.viewerId : undefined,
    });
  // An empty chart says nothing the words do not.
  if (!stats.summary.total || !allowed) return words();
  let drawn: Drawn;
  try {
    drawn = await draw(request, view);
  } catch {
    return words();
  }
  const visibility = stats.options.public
    ? "Anyone with the link can see these totals."
    : request.owner === "server"
    ? "Only people who can manage this server can see these."
    : "Only you can see these.";
  const shown = statsViews.find(([value]) => value === view)!;
  return reply([
    container([
      text(`**${plain(request.title)}**\n${keyNumbers(stats.summary)}`),
      picture(drawn.filename, drawn.description),
      row(select(
        // On a card everyone sees, only the person who asked changes the chart.
        cid(
          "statsv",
          request.scope,
          request.id,
          ...(request.shared ? [request.viewerId] : []),
        ),
        `Showing: ${shown[1]}`,
        statsViews.map(([value, label, description]) => ({
          label,
          value,
          description,
        })),
      )),
      // Someone else's totals are only shown once they chose to share them.
      // In a channel the note is only true where the totals are shared anyway.
      request.owner !== "other" && (!request.shared || stats.options.public) &&
      text(`-# ${visibility}`),
      row(
        ...(page ? [link("Open the stats page", page)] : []),
        ...(request.owner === "other" || request.shared
          ? []
          : [button("Options", cid("set", "open", "stats"))]),
        request.shared
          ? button("Delete", cid("del", request.viewerId))
          : button("Dismiss", cid("close")),
      ),
    ]),
  ], { ephemeral: !request.shared, files: [drawn.file] });
}
