import {
  formatBytes,
  formatDuration,
  type MetricCount,
  type MetricScope,
  type MetricSummary,
  sourceLabel,
  toolLabel,
} from "../web/utils/core/metrics.ts";

export const statsViews = [
  "days",
  "months",
  "all",
  "tools",
  "formats",
  "sources",
] as const;
export type StatsView = typeof statsViews[number];
export interface StatsImage {
  title: string;
  scope: MetricScope;
  view: StatsView;
  summary: MetricSummary;
  /** Jobs per UTC month (such as 2025-04), oldest first. Used by the month views. */
  months: MetricCount[];
}

const ink = "#171919", panel = "#202222", line = "#303333", axis = "#4b4f4f";
const cream = "#f0f0e9", muted = "#a7aaa5", ember = "#ff7810";
const width = 600, height = 352, left = 28, right = 572;
const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const whole = (value: number) => Math.round(value).toLocaleString("en-US");
/** Short enough for a headline tile; exact below ten thousand. */
function compact(value: number): string {
  if (value < 10_000) return whole(value);
  const [divisor, unit] = value < 1_000_000 ? [1_000, "k"] : [1_000_000, "M"];
  const scaled = value / divisor;
  return `${scaled < 100 ? scaled.toFixed(1) : Math.round(scaled)}${unit}`;
}
const escape = (value: string) =>
  value.replace(/[\x00-\x1f\x7f]/g, " ").replace(
    /[&<>"']/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

interface TextStyle {
  size: number;
  fill?: string;
  weight?: 400 | 600;
  anchor?: "start" | "middle" | "end";
  /** Headline figures use the display face. */
  display?: boolean;
}
function label(x: number, y: number, value: string, style: TextStyle): string {
  const family = style.display
    ? `font-family="Unbounded" font-weight="700"`
    : `font-family="Inter" font-weight="${style.weight ?? 400}"`;
  return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" ${family} font-size="${style.size}" fill="${
    style.fill ?? cream
  }" text-anchor="${style.anchor ?? "start"}">${escape(value)}</text>`;
}

/** The smallest round number at or above `value` whose half is also whole. */
export function niceCeiling(value: number): number {
  if (value <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 3, 4, 5, 6, 8, 10]) {
    if (step * magnitude >= value && (step * magnitude) % 2 === 0) {
      return step * magnitude;
    }
  }
  return 10 * magnitude;
}

interface Series {
  heading: string;
  note: string;
  /** `label` names the point in full, for the description. */
  points: { key: string; count: number; label: string }[];
  /** The few points named under the axis, oldest first. */
  ticks: { index: number; label: string }[];
}
const dayLabel = (key: string, year = false) => {
  const [y, m, d] = key.split("-").map(Number);
  return `${d} ${monthNames[(m ?? 1) - 1]}${year ? ` ${y}` : ""}`;
};
const monthLabel = (key: string, year = true) => {
  const [y, m] = key.split("-").map(Number);
  return `${monthNames[(m ?? 1) - 1]}${year ? ` ${y}` : ""}`;
};
/** Every `step`-th index counted back from the newest point, oldest first. */
const back = (count: number, step: number) => {
  const picked: number[] = [];
  for (let index = count - 1; index >= 0; index -= step) picked.unshift(index);
  return picked;
};
/** Month ticks name the year once: on the first tick and where it changes. */
const monthTicks = (keys: string[], step: number) =>
  back(keys.length, step).map((index, order, all) => ({
    index,
    label: monthLabel(
      keys[index]!,
      order === 0 ||
        keys[index]!.slice(0, 4) !== keys[all[order - 1]!]!.slice(0, 4),
    ),
  }));

/** The bars of a time view, with every value as stored. */
export function timeSeries(input: StatsImage): Series {
  const { summary, months, view } = input;
  if (view === "days") {
    const points = summary.days.map((item) => ({
      ...item,
      label: dayLabel(item.key),
    }));
    return {
      heading: "Jobs per day",
      note: points.length
        ? `30 days to ${dayLabel(points.at(-1)!.key, true)}`
        : "",
      points,
      ticks: back(points.length, 7).map((index) => ({
        index,
        label: points[index]!.label,
      })),
    };
  }
  if (view === "months") {
    const points = months.slice(-12).map((item) => ({
      ...item,
      label: monthLabel(item.key),
    }));
    return {
      heading: "Jobs per month",
      note: points.length ? `12 months to ${monthLabel(points.at(-1)!.key)}` : "",
      points,
      ticks: monthTicks(points.map((point) => point.key), 2),
    };
  }
  // Too many months to read as bars: one bar per year instead.
  if (months.length > 36) {
    const years = new Map<string, number>();
    for (const item of months) {
      const year = item.key.slice(0, 4);
      years.set(year, (years.get(year) ?? 0) + item.count);
    }
    const points = [...years].map(([key, count]) => ({ key, count, label: key }));
    return {
      heading: "Jobs per year",
      note: `since ${monthLabel(months[0]!.key)}`,
      points,
      ticks: back(points.length, Math.ceil(points.length / 8)).map((index) => ({
        index,
        label: points[index]!.label,
      })),
    };
  }
  const points = months.map((item) => ({
    ...item,
    label: monthLabel(item.key),
  }));
  return {
    heading: "Jobs per month",
    note: points.length ? `since ${monthLabel(points[0]!.key)}` : "",
    points,
    ticks: monthTicks(
      points.map((point) => point.key),
      Math.max(1, Math.ceil(points.length / 6)),
    ),
  };
}

interface Ranking {
  heading: string;
  rows: { name: string; count: number }[];
}
/** The rows of a breakdown view, largest first, with the tail folded into one row. */
export function ranking(input: StatsImage): Ranking {
  const { summary, view } = input;
  const [heading, items, name] = view === "tools"
    ? ["Jobs by tool", summary.tools, toolLabel]
    : view === "formats"
    ? [
      "Jobs by input format",
      summary.formats,
      (key: string) => key === "unknown" ? "Unknown" : key.toUpperCase(),
    ]
    : ["Jobs by how they started", summary.sources, sourceLabel];
  const sorted = [...(items as MetricCount[])].sort((a, b) => b.count - a.count);
  const rows = sorted.slice(0, 6).map((item) => ({
    name: clip((name as (key: string) => string)(item.key), 18),
    count: item.count,
  }));
  if (sorted.length > 6) {
    const rest = sorted.slice(5).reduce((sum, item) => sum + item.count, 0);
    rows[5] = { name: `Other (${sorted.length - 5})`, count: rest };
  }
  return { heading: heading as string, rows };
}

function tiles(input: StatsImage): string {
  const { summary, scope } = input;
  const items: [string, string][] = [
    ["Jobs", compact(summary.total)],
    scope === "guild"
      ? ["People", compact(summary.members ?? 0)]
      : ["Data in", formatBytes(summary.inputBytes)],
    ["Audio and video", formatDuration(summary.mediaMs)],
    // Only where someone has been in a shared room.
    ...(summary.roomMs > 0
      ? [["Shared rooms", formatDuration(summary.roomMs)] as [string, string]]
      : []),
    ...(summary.translateMs > 0
      ? [
        ["Voice translation", formatDuration(summary.translateMs)] as [
          string,
          string,
        ],
      ]
      : []),
  ];
  const gap = 12, narrow = items.length > 3;
  const size = (right - left - gap * (items.length - 1)) / items.length;
  // The display face is wide; long figures step down to stay in the tile.
  const steps = narrow ? [22, 18, 15] : [30, 24, 19];
  return items.map(([name, value], index) => {
    const x = left + index * (size + gap);
    return `<rect x="${x.toFixed(1)}" y="64" width="${
      size.toFixed(1)
    }" height="80" rx="10" fill="${panel}"/>${
      label(x + 14, 88, name, { size: narrow ? 13 : 14, fill: muted })
    }${
      label(x + 14, 127, value, {
        size: steps[value.length <= 6 ? 0 : value.length <= 8 ? 1 : 2]!,
        display: true,
      })
    }`;
  }).join("");
}

const plotTop = 200, baseline = 312, plotLeft = 66;
/** A column with a rounded top and a square foot on the baseline. */
function column(x: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h), top = baseline - h;
  return `<path d="M${x.toFixed(2)} ${baseline}V${(top + r).toFixed(2)}q0 ${-r} ${r} ${-r}h${
    (w - 2 * r).toFixed(2)
  }q${r} 0 ${r} ${r}V${baseline}z" fill="${ember}"/>`;
}
function timeChart(series: Series): string {
  const { points } = series;
  const peak = Math.max(0, ...points.map((point) => point.count));
  if (!peak) return empty();
  const top = niceCeiling(peak), span = baseline - plotTop;
  const slot = (right - plotLeft) / points.length;
  const bar = Math.min(24, Math.max(2, slot - Math.max(2, slot * 0.25)));
  const centre = (index: number) => plotLeft + slot * (index + 0.5);
  const grid = (top > 1 ? [top / 2, top] : [top]).map((value) => {
    const y = baseline - span * value / top;
    return `<path d="M${plotLeft} ${y.toFixed(1)}H${right}" stroke="${line}" stroke-width="1"/>${
      label(plotLeft - 8, y + 4.5, compact(value), {
        size: 13,
        fill: muted,
        anchor: "end",
      })
    }`;
  }).join("");
  const bars = points.map((point, index) =>
    point.count > 0
      ? column(centre(index) - bar / 2, bar, span * point.count / top)
      : ""
  ).join("");
  const peakIndex = points.findIndex((point) => point.count === peak);
  // The one direct label: the busiest bar. Kept inside the plot's width.
  const peakX = Math.min(right - 14, Math.max(plotLeft + 14, centre(peakIndex)));
  const ticks = series.ticks.map((tick) => {
    // Centred under its bar, nudged inwards where the text would leave the plot.
    const half = tick.label.length * 3.7;
    return label(
      Math.min(right - half, Math.max(plotLeft + half, centre(tick.index))),
      baseline + 22,
      tick.label,
      { size: 13, fill: muted, anchor: "middle" },
    );
  }).join("");
  return `${grid}${bars}<path d="M${plotLeft} ${baseline}H${right}" stroke="${axis}" stroke-width="1"/>${
    label(peakX, baseline - span * peak / top - 6, whole(peak), {
      size: 13,
      weight: 600,
      anchor: "middle",
    })
  }${label(plotLeft - 8, baseline + 4.5, "0", { size: 13, fill: muted, anchor: "end" })}${ticks}`;
}
function rankChart(rows: Ranking["rows"]): string {
  const peak = Math.max(0, ...rows.map((row) => row.count));
  if (!peak) return empty();
  const start = 176, room = right - start - 70, step = 23.5;
  return rows.map((row, index) => {
    const y = plotTop - 2 + index * step, w = Math.max(2, room * row.count / peak);
    const r = Math.min(4, w / 2);
    return `${label(left, y + 11, row.name, { size: 15 })}<path d="M${start} ${y}h${
      (w - r).toFixed(2)
    }q${r} 0 ${r} ${r}v${12 - 2 * r}q0 ${r} ${-r} ${r}H${start}z" fill="${ember}"/>${
      label(start + w + 8, y + 11, whole(row.count), { size: 14, weight: 600 })
    }`;
  }).join("");
}
const empty = () =>
  label(width / 2, 266, "Nothing recorded yet", {
    size: 16,
    fill: muted,
    anchor: "middle",
  });

const isTime = (view: StatsView) =>
  view === "days" || view === "months" || view === "all";

/** The whole card as SVG, 600 units wide. Text is escaped; numbers are as stored. */
export function statsSvg(input: StatsImage): string {
  const time = isTime(input.view);
  const series = time ? timeSeries(input) : undefined;
  const ranked = time ? undefined : ranking(input);
  const inRange = series?.points.reduce((sum, point) => sum + point.count, 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<defs><linearGradient id="brand" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#ff7810"/><stop offset="0.55" stop-color="#ff66e0"/><stop offset="1" stop-color="#7a7dff"/></linearGradient></defs>` +
    `<rect width="${width}" height="${height}" fill="${ink}"/><rect width="${width}" height="4" fill="url(#brand)"/>` +
    label(left, 44, clip(input.title, 48), { size: 20, weight: 600 }) +
    tiles(input) +
    label(left, 178, series?.heading ?? ranked!.heading, { size: 16, weight: 600 }) +
    label(
      right,
      178,
      series
        ? [series.note, inRange ? `${whole(inRange)} jobs` : ""].filter(Boolean)
          .join(" · ")
        : "all time",
      { size: 13, fill: muted, anchor: "end" },
    ) +
    (series ? timeChart(series) : rankChart(ranked!.rows)) +
    `</svg>`;
}

/** The same picture in words, for screen readers and as the image's description. */
export function statsAlt(input: StatsImage): string {
  const { summary } = input;
  const head = `${input.title}: ${whole(summary.total)} jobs, ${
    formatDuration(summary.mediaMs)
  } of audio and video, ${formatBytes(summary.inputBytes)} in${
    summary.roomMs > 0
      ? `, ${formatDuration(summary.roomMs)} in shared rooms`
      : ""
  }${
    summary.translateMs > 0
      ? `, ${formatDuration(summary.translateMs)} of voice translation`
      : ""
  }.`;
  if (!summary.total) return `${input.title}: nothing recorded yet.`;
  if (isTime(input.view)) {
    const series = timeSeries(input);
    const total = series.points.reduce((sum, point) => sum + point.count, 0);
    const peak = series.points.reduce(
      (best, point) => point.count > best.count ? point : best,
      { key: "", count: 0, label: "" },
    );
    return `${head} ${series.heading}, ${series.note}: ${whole(total)} in total${
      peak.count ? `, most ${whole(peak.count)} (${peak.label})` : ""
    }.`.slice(0, 1000);
  }
  const ranked = ranking(input);
  return `${head} ${ranked.heading}: ${
    ranked.rows.map((row) => `${row.name} ${whole(row.count)}`).join(", ")
  }.`.slice(0, 1000);
}
