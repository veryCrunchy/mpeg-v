/**
 * Usage statistics for jobs the bot runs. Records are kept in the CMS; browser
 * and Activity conversions are never recorded.
 */
export const metricTools = [
  "audio-to-video",
  "image",
  "audio",
  "video",
  "pdf",
  "archive",
  "text",
  "checksum",
  "info",
] as const;
export type MetricTool = typeof metricTools[number];
export const metricSources = ["auto", "slash", "menu", "button"] as const;
export type MetricScope = "user" | "guild";
export type MetricTarget = MetricScope | "global";

export interface MetricOptions {
  /** Anyone with the link may view the totals. */
  public: boolean;
  /** When off, jobs by this account or in this server are not recorded. */
  recording: boolean;
}
export const defaultMetricOptions: Readonly<MetricOptions> = Object.freeze({
  public: false,
  recording: true,
});
export interface MetricCount {
  key: string;
  count: number;
}
export interface MetricSummary {
  total: number;
  inputBytes: number;
  outputBytes: number;
  /** Combined length of the converted audio. */
  mediaMs: number;
  processingMs: number;
  first: string | null;
  last: string | null;
  tools: MetricCount[];
  /** How jobs started: auto, menu, slash or button. */
  sources: MetricCount[];
  formats: MetricCount[];
  /** UTC days, oldest first, covering the 30 days up to the latest record. */
  days: MetricCount[];
  /** Server and global views: distinct accounts that ran a job. */
  members?: number;
  /** Server view only: the ten busiest channels, by channel ID. */
  channels?: MetricCount[];
  /** Global view only. */
  servers?: number;
}
export interface MetricView {
  summary: MetricSummary;
  options: MetricOptions;
}

export function validateMetricOptions(value: unknown): Partial<MetricOptions> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid stats options.");
  }
  const result: Partial<MetricOptions> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaultMetricOptions, key)) {
      throw new Error("Unknown stats option.");
    }
    if (typeof item !== "boolean") {
      throw new Error(`Choose on or off for ${key}.`);
    }
    result[key as keyof MetricOptions] = item;
  }
  return result;
}
const units = ["B", "KiB", "MiB", "GiB", "TiB"];
export function formatBytes(bytes: number): string {
  let value = Math.max(0, bytes), unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${unit && value < 100 ? value.toFixed(1) : Math.round(value)} ${
    units[unit]
  }`;
}
export function formatDuration(milliseconds: number): string {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  const hours = minutes / 60;
  return hours < 48
    ? `${hours.toFixed(1)} h`
    : `${Math.round(hours / 24).toLocaleString("en-US")} days`;
}
