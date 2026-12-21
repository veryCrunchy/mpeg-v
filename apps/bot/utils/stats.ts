import {
  formatBytes,
  formatDuration,
  type MetricCount,
  type MetricOptions,
  type MetricScope,
  type MetricSummary,
  type MetricView,
} from "../../web/utils/core/metrics.ts";
import { validDiscordId } from "../../web/utils/core/audioVideo.ts";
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
export function statsMessage(title: string, summary: MetricSummary): string {
  if (!summary.total) {
    return `**${title}**\nNothing has been recorded yet.`;
  }
  const recent = summary.days.reduce((sum, item) => sum + item.count, 0);
  return [
    `**${title}**`,
    `Jobs: **${summary.total.toLocaleString("en-US")}** · first ${
      day(summary.first)
    } · latest ${day(summary.last)}`,
    summary.members !== undefined
      ? `People who used it: ${summary.members.toLocaleString("en-US")}`
      : "",
    `Audio and video handled: ${formatDuration(summary.mediaMs)} · ${
      formatBytes(summary.inputBytes)
    } in, ${formatBytes(summary.outputBytes)} out`,
    `Tools: ${list(summary.tools)}`,
    `Started by: ${list(summary.sources)}`,
    `Formats: ${list(summary.formats)}`,
    summary.channels?.length
      ? `Busiest channels: ${list(summary.channels, (id) => `<#${id}>`)}`
      : "",
    `In the 30 days up to the latest job: ${recent.toLocaleString("en-US")}`,
  ].filter(Boolean).join("\n");
}
