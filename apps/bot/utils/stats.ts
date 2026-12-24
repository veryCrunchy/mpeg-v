import {
  formatBytes,
  formatDuration,
  type MetricCount,
  type MetricOptions,
  type MetricScope,
  type MetricSummary,
  type MetricView,
  sourceLabel,
  toolLabel,
} from "../../web/utils/core/metrics.ts";
import { validDiscordId } from "../../web/utils/core/audioVideo.ts";
import { cid } from "utils/customId.ts";
import {
  button,
  container,
  link,
  type Reply,
  reply,
  row,
  separator,
  text,
} from "utils/ui.ts";
import { workerJson } from "utils/worker.ts";

const unavailable = "Usage stats are unavailable. Try again later.";
export function statsRequest(scope: MetricScope, id: string) {
  if (!validDiscordId(id)) throw new Error("Invalid stats owner.");
  return workerJson<MetricView>(`/metrics/${scope}/${id}`, "GET", undefined, unavailable);
}
export async function statsOptions(
  scope: MetricScope,
  id: string,
  options?: Partial<MetricOptions>,
): Promise<MetricOptions> {
  if (!validDiscordId(id)) throw new Error("Invalid stats owner.");
  return (await workerJson<{ options: MetricOptions }>(
    `/metrics/${scope}/${id}${options ? "" : "?options=1"}`,
    options ? "PATCH" : "GET",
    options && { options },
    unavailable,
  )).options;
}
const list = (items: MetricCount[], label = (key: string) => key) =>
  items.slice(0, 6).map((item) =>
    `${label(item.key)} ${item.count.toLocaleString("en-US")}`
  ).join(" · ");
const day = (value: string | null) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? `<t:${Math.floor(time / 1000)}:D>` : "–";
};
/** The figures of a summary, one line each. Empty when nothing was recorded. */
export function statsLines(summary: MetricSummary): string[] {
  if (!summary.total) return [];
  const recent = summary.days.reduce((sum, item) => sum + item.count, 0);
  return [
    `Jobs: **${summary.total.toLocaleString("en-US")}** · first ${
      day(summary.first)
    } · latest ${day(summary.last)}`,
    summary.members !== undefined
      ? `People who used it: ${summary.members.toLocaleString("en-US")}`
      : "",
    `Audio and video handled: ${formatDuration(summary.mediaMs)} · ${
      formatBytes(summary.inputBytes)
    } in, ${formatBytes(summary.outputBytes)} out`,
    summary.roomMs > 0
      ? `Time in shared rooms: ${formatDuration(summary.roomMs)}`
      : "",
    summary.translateMs > 0
      ? `Voice translation: ${formatDuration(summary.translateMs)}`
      : "",
    `Tools: ${list(summary.tools, toolLabel)}`,
    `Started by: ${list(summary.sources, sourceLabel)}`,
    `Formats: ${list(summary.formats)}`,
    summary.channels?.length
      ? `Busiest channels: ${list(summary.channels, (id) => `<#${id}>`)}`
      : "",
    `In the 30 days up to the latest job: ${recent.toLocaleString("en-US")}`,
  ].filter(Boolean);
}

export interface StatsCard {
  title: string;
  view: MetricView;
  /** Whose numbers these are, which decides how visibility is worded. */
  owner: "me" | "server" | "other";
  /** Link to the same numbers on the website. */
  page?: string;
  /** Set for a card everyone in the channel sees: who may delete it. */
  removableBy?: string;
}
export function statsCard(card: StatsCard): Reply {
  const { options, summary } = card.view;
  const [headline, ...rest] = statsLines(summary);
  const visibility = options.public
    ? "Anyone with the link can see these totals."
    : card.owner === "server"
    ? "Only people who can manage this server can see these."
    : "Only you can see these.";
  return reply([
    container([
      text(
        `### ${card.title}\n${headline ?? "Nothing has been recorded yet."}`,
      ),
      rest.length > 0 && separator(),
      rest.length > 0 && text(rest.join("\n")),
      // Someone else's totals are only shown once they chose to share them.
      card.owner !== "other" && (!card.removableBy || options.public) &&
      text(`-# ${visibility}`),
      row(
        ...(card.page ? [link("Open the stats page", card.page)] : []),
        ...(card.owner === "other" || card.removableBy
          ? []
          : [button("Options", cid("set", "open", "stats"))]),
        card.removableBy
          ? button("Delete", cid("del", card.removableBy))
          : button("Dismiss", cid("close")),
      ),
    ]),
  ], { ephemeral: !card.removableBy });
}
