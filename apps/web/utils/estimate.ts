/**
 * How long a job will probably take on this device, and how long a running one
 * has left. Everything up to the last section is arithmetic on the numbers
 * handed in; reading the device and the saved record is kept to a few thin
 * functions at the end.
 */
import type { ArchiveMode, PdfMode, ToolId } from "./core/tools.ts";
import type { MediaOptions } from "./core/mediaPlan.ts";

const MIB = 1024 * 1024;

/** What the browser says about the device. Either can be missing. */
export interface Device {
  /** Logical processors, from `navigator.hardwareConcurrency`. */
  cores?: number;
  /** Memory in GiB, from `navigator.deviceMemory`. Browsers report at most 8. */
  memory?: number;
}
/** A kind of work and how much of it there is, in that kind's own unit. */
export interface Job {
  kind: string;
  units: number;
}
/** How fast this device has been at one kind of work. */
export interface Speed {
  /** Seconds of work for one unit, smoothed over the last few runs. */
  rate: number;
  runs: number;
}
export type Speeds = Record<string, Speed>;

/**
 * Seconds of work for one unit, used until this device has been measured.
 * They are meant to be on the slow side, so a first estimate is more likely to
 * be too long than too short.
 *
 * Sound, video, waveform, archive and PDF rewriting figures were timed with
 * the converter and libraries this site ships, on one thread of a fast desktop
 * processor (a 12th generation Core i7), and then tripled to stand for an
 * ordinary laptop or phone:
 *
 * - sound, per second of sound: MP3 0.011, Vorbis 0.013, AAC 0.024, FLAC
 *   0.004, WAV 0.003.
 * - video, per megapixel-second of picture (see `jobFor`): H.264 0.53, the
 *   same from 1080p to 720 as to 1080; VP8 0.77; GIF 0.41.
 * - waveform, per megapixel-second with a fixed part for the sound: 1.9.
 * - archives, per MiB read: zip 0.036, unzip 0.083, gzip 0.023, gunzip 0.008.
 * - PDF rewriting, per MiB: 0.012 to 0.014.
 *
 * Images and PDF pages are drawn by the browser itself and could not be timed
 * outside one. Their figures are estimates: a 12 megapixel photo of about
 * 4 MiB takes on the order of a second to decode and save again, longest as
 * PNG, and a page at 144 DPI is about two megapixels and a fraction of a
 * second. They are the first to be replaced by this device's own record.
 */
export const defaultRates: Readonly<Record<string, number>> = {
  "image:webp": 0.4,
  "image:jpeg": 0.2,
  "image:png": 0.6,
  "sound:mp3": 0.03,
  "sound:ogg": 0.04,
  "sound:m4a": 0.07,
  "sound:flac": 0.015,
  "sound:wav": 0.008,
  "video:mp4": 1.6,
  "video:webm": 2.3,
  "video:gif": 1.2,
  waveform: 6,
  "pdf-render:png": 0.35,
  "pdf-render:jpeg": 0.25,
  "pdf-text": 0.06,
  "pdf-edit": 0.05,
  "pdf-split": 0.05,
  "pdf-images": 1,
  zip: 0.11,
  unzip: 0.25,
  gzip: 0.07,
  gunzip: 0.03,
};
/** Evening out loudness works at a much higher sample rate; timed at 3.7 times the plain conversion. */
const LEVELLED = "+level";
export function defaultRate(kind: string): number | undefined {
  if (kind.endsWith(LEVELLED)) {
    const plain = defaultRates[kind.slice(0, -LEVELLED.length)];
    return plain && kind.startsWith("sound:") ? plain * 4 : undefined;
  }
  return Object.hasOwn(defaultRates, kind) ? defaultRates[kind] : undefined;
}

export interface JobInput {
  tool: ToolId;
  pdfMode: PdfMode;
  archiveMode: ArchiveMode;
  /** Sizes of the chosen files in bytes. */
  sizes: number[];
  imageFormat?: "image/png" | "image/jpeg" | "image/webp";
  media?: Pick<
    MediaOptions,
    "audioFormat" | "videoFormat" | "maxEdge" | "start" | "duration" | "normalize"
  >;
  /** What a look at the media file found: its length, and its frame for video. */
  clip?: { duration?: number; width?: number; height?: number };
  /** The frame and rate of the waveform video. */
  look?: { width: number; height: number; fps: number };
  pdf?: {
    /** The pages field as typed; empty means every page. */
    pages: string;
    /** Pages in the document, once known. */
    count?: number;
    /** Size of a page in points, once known. */
    width?: number;
    height?: number;
    dpi: number;
    format: "image/png" | "image/jpeg";
  };
}

/** The stretch that will be converted: `duration` 0 runs to the end. */
export function clipLength(total: number, start: number, duration: number) {
  if (![total, start, duration].every(Number.isFinite) || total <= 0) return 0;
  const rest = Math.max(0, total - Math.max(0, start));
  return duration > 0 ? Math.min(duration, rest) : rest;
}

/** How many pages a selection such as "1-3, 5" names. Text that does not parse counts as every page. */
export function pagesPicked(pages: string, count: number) {
  if (!pages.trim()) return count;
  let picked = 0;
  for (const token of pages.split(",")) {
    const match = token.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
    if (!match) return count;
    const first = Number(match[1]), last = Number(match[2] ?? match[1]);
    if (first < 1 || last < first || last > count) return count;
    picked += last - first + 1;
  }
  return picked;
}

/**
 * A length for media the browser could not open to measure, from its size and
 * the bit rates such files usually have. Lossless sound is far larger per second.
 */
export function guessSeconds(name: string, bytes: number) {
  const perSecond = /\.wav$/i.test(name)
    ? 176_400
    : /\.flac$/i.test(name)
      ? 90_000
      : /\.(mp3|aac|m4a|ogg|opus)$/i.test(name)
        ? 24_000
        : 625_000;
  return bytes / perSecond;
}

/** The frame a video comes out with: fitted inside the edge, never enlarged. */
function fitted(width: number, height: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height));
  return width * scale * height * scale;
}

/** The kind and amount of work in a job, or nothing when it is over in a moment or cannot be sized. */
export function jobFor(input: JobInput): Job | undefined {
  const megabytes = input.sizes.reduce((sum, size) => sum + size, 0) / MIB;
  const job = (kind: string, units: number): Job | undefined =>
    Number.isFinite(units) && units > 0 ? { kind, units } : undefined;
  const { tool, media, clip } = input;
  if (tool === "image") {
    return job(`image:${(input.imageFormat ?? "image/webp").split("/")[1]}`, megabytes);
  }
  if (tool === "audio" || tool === "audio-format" || tool === "video") {
    if (!media || !clip?.duration) return;
    const length = clipLength(clip.duration, media.start, media.duration);
    if (tool === "audio-format") {
      return job(`sound:${media.audioFormat}${media.normalize ? LEVELLED : ""}`, length);
    }
    if (tool === "audio") {
      // The picture is small, so reading and encoding the sound is a real share:
      // timed, it costs as much as 0.035 megapixels of picture at 30 frames a second.
      const look = input.look ?? { width: 500, height: 100, fps: 15 };
      return job("waveform", length * (look.width * look.height / 1e6 * look.fps / 30 + 0.035));
    }
    // A single frame needs one seek and one picture.
    if (media.videoFormat === "png" || media.videoFormat === "jpg") return;
    // Every frame is decoded at its own size and encoded at the new one. Decoding is the lighter half.
    const width = clip.width || 1920, height = clip.height || 1080;
    const edge = media.videoFormat === "gif" ? 480 : media.maxEdge;
    return job(
      `video:${media.videoFormat}`,
      length * (fitted(width, height, edge) + width * height / 2) / 1e6,
    );
  }
  if (tool === "pdf") {
    const { pdf, pdfMode } = input;
    if (pdfMode === "render" || pdfMode === "text") {
      if (!pdf?.count) return;
      const picked = pagesPicked(pdf.pages, pdf.count);
      if (pdfMode === "text") return job("pdf-text", picked);
      // A page of unknown size is taken to be US Letter, in points.
      const scale = pdf.dpi / 72;
      const megapixels = (pdf.width || 612) * scale * (pdf.height || 792) * scale / 1e6;
      return job(`pdf-render:${pdf.format.split("/")[1]}`, picked * megapixels);
    }
    return job(pdfMode === "images" ? "pdf-images" : pdfMode === "split" ? "pdf-split" : "pdf-edit", megabytes);
  }
  if (tool === "zip") {
    return job(
      { create: "zip", extract: "unzip", gzip: "gzip", gunzip: "gunzip" }[input.archiveMode],
      megabytes,
    );
  }
  // Text and checksums follow every change as it is made.
}

const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * How much slower or faster than the defaults this device is. Once any kind of
 * work has been measured, that says more than anything the browser reports.
 * Before that, few processors or little memory are the only signs of a slow
 * device: the converters run on one processor, so more of them do not help,
 * but phones and old laptops with two to four tend to have slower ones.
 */
export function devicePace(speeds: Speeds, device: Device) {
  let sum = 0, count = 0;
  for (const [kind, speed] of Object.entries(speeds)) {
    const usual = defaultRate(kind);
    if (!usual || !speed.runs || !(speed.rate > 0)) continue;
    sum += Math.log(speed.rate / usual);
    count++;
  }
  if (count) return between(Math.exp(sum / count), 0.25, 4);
  const cores = device.cores && device.cores > 0 ? device.cores : 8;
  const memory = device.memory && device.memory > 0 ? device.memory : 8;
  return (cores <= 2 ? 2 : cores <= 4 ? 1.4 : 1) * (memory <= 2 ? 1.5 : memory <= 4 ? 1.2 : 1);
}

/** Seconds a job will probably take, from this device's own record where there is one. */
export function estimateSeconds(job: Job, speeds: Speeds, device: Device) {
  const usual = defaultRate(job.kind);
  if (!usual) return;
  const known = Object.hasOwn(speeds, job.kind) ? speeds[job.kind] : undefined;
  const rate = known?.runs && known.rate > 0 ? known.rate : usual * devicePace(speeds, device);
  return job.units * rate;
}

/**
 * The record after a finished job that took `seconds`. Each kind keeps one
 * figure: the plain average of its first runs, and after that a running one in
 * which the newest run counts for a quarter, so about the last four runs decide it.
 * Runs under a second say more about start-up than about speed and are left out.
 */
export function learn(speeds: Speeds, job: Job, seconds: number): Speeds {
  const usual = defaultRate(job.kind);
  if (!usual || !(job.units > 0) || !Number.isFinite(seconds) || seconds < 1) return speeds;
  // One odd run, such as a tab left in the background, must not skew the record without bound.
  const sample = between(seconds / job.units, usual / 20, usual * 20);
  const before = Object.hasOwn(speeds, job.kind) ? speeds[job.kind] : undefined;
  const runs = before?.runs && before.rate > 0 ? before.runs : 0;
  const rate = runs ? before!.rate + (sample - before!.rate) * Math.max(0.25, 1 / (runs + 1)) : sample;
  return { ...speeds, [job.kind]: { rate, runs: Math.min(runs + 1, 99) } };
}

/** A length of time in words, rounded the way people say it. */
export function span(seconds: number) {
  const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
  if (seconds < 57.5) return plural(Math.max(5, Math.round(seconds / 5) * 5), "second");
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return plural(minutes, "minute");
  const tens = Math.round(minutes / 10) * 10, hours = Math.floor(tens / 60), rest = tens % 60;
  return rest ? `${plural(hours, "hour")} ${plural(rest, "minute")}` : plural(hours, "hour");
}

const DAY = 86_400;
/** Jobs under this many seconds are not worth a line. */
export const WORTH_SAYING = 5;
/** From here a job is long enough to say what it depends on. */
export const LONG = 60;
/** What to show beside the run button, or nothing for a quick job. */
export function forecast(seconds: number | undefined) {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < WORTH_SAYING) return;
  return {
    text: seconds > DAY ? "More than a day on this device" : `About ${span(seconds)} on this device`,
    long: seconds >= LONG,
  };
}

/**
 * Whether a job may be more than this device's memory can take. A job holds
 * about three copies of its data at once (the file as read, the copy the
 * converter works on, and the result); rewriting a PDF unpacks it into many
 * more objects, counted here as six. A tab can seldom use more than a part of
 * the device's memory, so the line is drawn at three eighths of it. Where the
 * browser does not say how much there is, 4 GiB is assumed. Frames larger than
 * 4K are flagged as well: a decoder keeps many of them at once.
 */
export function strained(bytes: number, tool: ToolId, device: Device, framePixels = 0) {
  const memory = (device.memory && device.memory > 0 ? device.memory : 4) * 1024 * MIB;
  return bytes * (tool === "pdf" ? 6 : 3) > memory * 0.375 || framePixels > 3840 * 2160;
}

/** Where a running job stands, for working out how long it has left. */
export interface Pace {
  /** When the first reading came, in milliseconds. */
  since: number;
  /** When the newest counted reading came. */
  at: number;
  /** How far the job was then, from 0 to 1. */
  fraction: number;
  /** Fractions of the job per second, smoothed. */
  rate: number;
  readings: number;
}
/**
 * Takes in a new reading of how far a job is. Readings closer than a quarter
 * of a second are folded into the next one, and each counted reading moves the
 * rate three tenths of the way, so one slow page or one burst does not swing it.
 * Progress that goes backwards starts a new count.
 */
export function advance(pace: Pace | undefined, fraction: number, now: number): Pace {
  const at = between(Number.isFinite(fraction) ? fraction : 0, 0, 1);
  if (!pace || at < pace.fraction || now < pace.at) {
    return { since: now, at: now, fraction: at, rate: 0, readings: 0 };
  }
  const seconds = (now - pace.at) / 1000;
  if (at === pace.fraction || seconds < 0.25) return pace;
  const latest = (at - pace.fraction) / seconds;
  return {
    since: pace.since,
    at: now,
    fraction: at,
    rate: pace.readings ? pace.rate + (latest - pace.rate) * 0.3 : latest,
    readings: pace.readings + 1,
  };
}
/**
 * Seconds left, or nothing when it cannot be told yet or any more: before two
 * seconds of readings, when the job is more than a quarter of a minute past
 * the moment it should have ended, or when the answer is over a day.
 */
export function remaining(pace: Pace | undefined, now: number) {
  if (!pace || !pace.readings || !(pace.rate > 0) || now - pace.since < 2000) return;
  // Between readings the clock keeps running, so the figure counts down rather than waiting.
  const left = (1 - pace.fraction) / pace.rate - (now - pace.at) / 1000;
  if (!Number.isFinite(left) || left < -15 || left > DAY) return;
  return Math.max(0, left);
}
/**
 * The figure to show, given the one on screen. It follows a falling estimate
 * freely but rises only for a real change, more than a quarter and at least
 * ten seconds, so it does not flicker between two values.
 */
export function steady(shown: number | undefined, next: number | undefined) {
  if (shown === undefined || next === undefined || next <= shown) return next;
  return next > shown * 1.25 && next - shown >= 10 ? next : shown;
}
export function leftText(seconds: number) {
  return seconds < 5 ? "A few seconds left" : `About ${span(seconds)} left`;
}
/** Minutes and seconds on a clock, for time spent so far. */
export function clock(seconds: number) {
  const whole = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole / 60) % 60;
  const tail = String(whole % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${tail}` : `${minutes}:${tail}`;
}

/** The seconds of output named on a line of the converter's log, such as `time=00:01:02.50`. */
export function logTime(line: string) {
  const match = /\btime=(\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(line);
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : undefined;
}

// Storage and device: the only parts that touch the browser.

/** Where the record is kept on this device. It holds timings by kind of work and nothing about any file. */
export const speedKey = "mpeg-v.speed.v1";

export function readSpeeds(storage: Pick<Storage, "getItem"> | undefined): Speeds {
  const speeds: Speeds = {};
  try {
    const saved: unknown = JSON.parse(storage?.getItem(speedKey) ?? "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return speeds;
    for (const [kind, value] of Object.entries(saved as Record<string, Partial<Speed> | null>)) {
      if (!defaultRate(kind) || !value) continue;
      const { rate, runs } = value;
      if (typeof rate === "number" && Number.isFinite(rate) && rate > 0 && Number.isInteger(runs) && runs! > 0) {
        speeds[kind] = { rate, runs: Math.min(runs!, 99) };
      }
    }
  } catch {
    // An unreadable record is the same as none.
  }
  return speeds;
}
export function writeSpeeds(storage: Pick<Storage, "setItem"> | undefined, speeds: Speeds) {
  try {
    storage?.setItem(
      speedKey,
      JSON.stringify(Object.fromEntries(
        Object.entries(speeds).map(([kind, { rate, runs }]) => [kind, { rate: Number(rate.toPrecision(4)), runs }]),
      )),
    );
  } catch {
    // Storage can be full or switched off; estimates then start from the defaults again.
  }
}
export function thisDevice(): Device {
  if (typeof navigator === "undefined") return {};
  return {
    cores: navigator.hardwareConcurrency,
    memory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
  };
}
