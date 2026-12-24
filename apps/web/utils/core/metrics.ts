/**
 * Usage statistics. Records are kept in the CMS.
 *
 * Whatever the server does for someone is always recorded: jobs the bot runs,
 * files sent to chat or handed to the Activity, song lookups and time in a
 * shared room. Tools that run on a person's own device (the website toolbox
 * and the Activity) are recorded for signed-in accounts unless they switched
 * that off, and never for anyone who is not signed in.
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
  "recognise",
  /** A result posted to chat from the Activity. */
  "send",
  /** Message attachments handed to the Activity with "Open in MPEG-V". */
  "open",
  /** One visit to a shared room. Its length is kept as the processing time. */
  "together",
  /** A file uploaded to be handed over by link, with /share or to a request. */
  "share",
  /** A file asked for with /request. */
  "request",
  /** A board or document started in chat with /board or /document. */
  "room",
  /** One session of live voice translation. Its length is kept as the processing time. */
  "translate",
] as const;
/** Tools whose time is how long people used them, not work done on a file. */
export const sessionTools = ["together", "translate"] as const;
export type MetricTool = typeof metricTools[number];
export const metricSources = [
  "auto",
  "slash",
  "menu",
  "button",
  "web",
  "activity",
] as const;
export type MetricSource = typeof metricSources[number];
/** Where something outside the bot was started. */
export const metricOrigins = ["web", "activity"] as const;
export type MetricOrigin = typeof metricOrigins[number];

/** The names shown on the Stats page, in the bot's replies and on its card. */
export const toolLabels: Readonly<Record<MetricTool, string>> = {
  "audio-to-video": "Audio to video",
  image: "Image",
  audio: "Audio",
  video: "Video",
  pdf: "PDF",
  archive: "Archive",
  text: "Text",
  checksum: "Checksum",
  info: "File info",
  recognise: "Song lookup",
  send: "Send to chat",
  open: "Open in MPEG-V",
  together: "Shared room",
  share: "File share",
  request: "File request",
  room: "Board or document",
  translate: "Voice translation",
};
export const sourceLabels: Readonly<Record<MetricSource, string>> = {
  auto: "Automatic",
  slash: "Slash command",
  menu: "Message menu",
  button: "Button",
  web: "Website",
  activity: "Activity",
};
export const toolLabel = (key: string) =>
  Object.hasOwn(toolLabels, key) ? toolLabels[key as MetricTool] : key;
export const sourceLabel = (key: string) =>
  Object.hasOwn(sourceLabels, key) ? sourceLabels[key as MetricSource] : key;

/**
 * Whether tools that run on a person's own device are recorded for an account
 * that has not chosen. On: a signed-in person's runs are recorded until they
 * switch it off. A choice someone made stays as made whatever this says.
 * Change this one value to make it opt-in instead.
 */
export const recordDeviceToolsByDefault = true;

/** The toolbox's tools, by the name each is recorded under. */
export const deviceTools: Readonly<Record<string, MetricTool>> = {
  image: "image",
  audio: "audio-to-video",
  "audio-format": "audio",
  video: "video",
  pdf: "pdf",
  zip: "archive",
  text: "text",
  hash: "checksum",
};
/**
 * What the page reports about one finished run of a tool on the device. No
 * file name and no content: the kind of file, sizes and timings only.
 */
export interface DeviceRun {
  /** The toolbox's own name for the tool. */
  tool: string;
  /** Lower-case extension of the first input file, or "unknown". */
  format: string;
  origin: MetricOrigin;
  inputSize: number;
  outputSize: number;
  /** How long the run took. */
  milliseconds: number;
  /** Media length in seconds, where the page measured it. */
  duration?: number;
}
/** Lower-case extension of a file name, or "unknown". Never the name itself. */
export function fileFormat(name: unknown): string {
  return String(name).match(/\.([a-z\d]{1,8})$/i)?.[1]?.toLowerCase() ??
    "unknown";
}
const amount = (value: unknown, limit: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 &&
  value <= limit;
/** Checks a reported run field by field. Throws with a reason. */
export function validateDeviceRun(value: unknown): DeviceRun {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid usage report.");
  }
  const run = value as Record<string, unknown>;
  if (typeof run.tool !== "string" || !Object.hasOwn(deviceTools, run.tool)) {
    throw new Error("Unknown tool.");
  }
  if (typeof run.format !== "string" || !/^[a-z\d]{1,8}$/.test(run.format)) {
    throw new Error("Invalid format.");
  }
  if (!(metricOrigins as readonly unknown[]).includes(run.origin)) {
    throw new Error("Invalid origin.");
  }
  // Sizes up to 16 GiB, a day of work, a week of media: far above real runs.
  if (
    !amount(run.inputSize, 2 ** 34) || !amount(run.outputSize, 2 ** 34) ||
    !amount(run.milliseconds, 86_400_000) ||
    (run.duration !== undefined && !amount(run.duration, 604_800))
  ) throw new Error("Invalid figures.");
  return {
    tool: run.tool,
    format: run.format,
    origin: run.origin as MetricOrigin,
    inputSize: Math.round(run.inputSize as number),
    outputSize: Math.round(run.outputSize as number),
    milliseconds: Math.round(run.milliseconds as number),
    ...(run.duration === undefined
      ? {}
      : { duration: Math.round(run.duration as number) }),
  };
}
export type MetricScope = "user" | "guild";
export type MetricTarget = MetricScope | "global";

/**
 * What an account or server may choose about its statistics. Recording what
 * the server does is not a choice: it is always recorded, for misuse
 * detection and terms of service monitoring.
 */
export interface MetricOptions {
  /** Anyone with the link may view the totals. */
  public: boolean;
  /**
   * Accounts only: tools run on this person's own device are recorded too.
   * Always false for a server.
   */
  deviceTools: boolean;
}
export const defaultMetricOptions: Readonly<MetricOptions> = Object.freeze({
  public: false,
  deviceTools: recordDeviceToolsByDefault,
});
/** The options of an owner who has chosen nothing. */
export const defaultOptionsFor = (scope: MetricScope): MetricOptions => ({
  ...defaultMetricOptions,
  ...(scope === "guild" ? { deviceTools: false } : {}),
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
  /** Time spent working on jobs. Time in rooms and voice translation is not part of it. */
  processingMs: number;
  /** Time spent in shared rooms, all visits together. */
  roomMs: number;
  /** How long live voice translation ran, all sessions together. */
  translateMs: number;
  first: string | null;
  last: string | null;
  tools: MetricCount[];
  /** How jobs started: one of `metricSources`. */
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
  /** Global view only: jobs per UTC month (such as 2025-04), oldest first. */
  months?: MetricCount[];
  /** Global view only: install counts read from Discord. */
  installs?: { servers: number; users: number; on: string | null };
}
export interface MetricView {
  summary: MetricSummary;
  options: MetricOptions;
}

/** Checks a change of options. A server has no device-tools choice. */
export function validateMetricOptions(
  value: unknown,
  scope: MetricScope = "user",
): Partial<MetricOptions> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid stats options.");
  }
  const result: Partial<MetricOptions> = {};
  for (const [key, item] of Object.entries(value)) {
    if (
      !Object.hasOwn(defaultMetricOptions, key) ||
      (key === "deviceTools" && scope !== "user")
    ) {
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
