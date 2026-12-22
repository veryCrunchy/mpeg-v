import {
  type AudioVideoSettings,
  visualizationFilter,
} from "../web/utils/core/audioVideo.ts";
import { BoundedCache, Slots } from "./boundedCache.ts";
import { runMedia } from "./converter.ts";
import { HttpError } from "./http.ts";

export type PreviewFormat = "gif" | "png";
export const PREVIEW_SECONDS = 2.4;
// The level follower needs a moment to settle, so the first frames are not shown.
const LEAD_SECONDS = 0.4;
const MAX_PREVIEW_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

/**
 * A short built-in phrase with bass, mids and highs that swell at different
 * speeds, so every look has something to show. Each swell completes a whole
 * number of cycles, which lets the animation loop without a jump.
 */
const swell = (cycles: number, phase: number) =>
  `(0.5+0.5*sin(2*PI*${cycles}*t/${PREVIEW_SECONDS}+${phase}))`;
const sound = "aevalsrc='" + [
  `0.42*sin(2*PI*110*t)*(0.55+0.45*sin(2*PI*t/${PREVIEW_SECONDS}))`,
  `0.3*sin(2*PI*220*t+1)*${swell(2, 1)}`,
  `0.2*sin(2*PI*330*t)*${swell(3, 2)}`,
  `0.14*sin(2*PI*880*t)*${swell(4, 0)}`,
  `0.1*sin(2*PI*2640*t)*${swell(5, 3)}`,
  `0.06*sin(2*PI*5280*t)*${swell(2, 4)}`,
  `0.2*(random(0)-0.5)*${swell(3, 5)}`,
].join("+") + `':s=44100:d=${PREVIEW_SECONDS + LEAD_SECONDS + 0.2}`;

/** Audio bitrate does not change the picture, so it is not part of the key. */
export function previewKey(look: AudioVideoSettings, format: PreviewFormat) {
  return [
    format,
    look.visualization,
    look.color,
    look.background,
    look.size,
    look.fps,
  ].join("|");
}

/** FFmpeg arguments for one preview. The look goes through the same filter as a real conversion. */
export function previewArgs(look: AudioVideoSettings, format: PreviewFormat) {
  const filter = visualizationFilter(look);
  const first = Math.round(look.fps * LEAD_SECONDS);
  const last = first + Math.round(look.fps * PREVIEW_SECONDS);
  const still = first + Math.round(look.fps * 0.9);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-nostdin",
    "-threads",
    "2",
    "-f",
    "lavfi",
    "-i",
    sound,
    "-filter_complex_threads",
    "1",
    "-filter_complex",
    format === "gif"
      // Two colours and the blend between them, three for the classic look:
      // a small fixed palette, no dither noise.
      ? `${filter};[v]trim=start_frame=${first}:end_frame=${last},setpts=PTS-STARTPTS,split[pa][pb];[pa]palettegen=max_colors=${
        look.visualization === "classic" ? 32 : 16
      }:stats_mode=full:reserve_transparent=0[pal];[pb][pal]paletteuse=dither=none[out]`
      : `${filter};[v]trim=start_frame=${still}:end_frame=${still + 1}[out]`,
    "-map",
    "[out]",
    ...(format === "gif"
      ? ["-loop", "0", "-f", "gif"]
      : ["-frames:v", "1", "-c:v", "png", "-f", "image2pipe"]),
    "pipe:1",
  ];
}

interface Rendered {
  bytes: Uint8Array;
}
// Output depends only on the look, so entries can stay for hours.
const cache = new BoundedCache<Rendered>({
  entries: 96,
  bytes: 48 * 1024 * 1024,
  ttl: 6 * 60 * 60_000,
  item: MAX_PREVIEW_BYTES,
});
const pending = new Map<string, Promise<Uint8Array>>();
const slots = new Slots(2);
type Runner = typeof runMedia;

/**
 * Renders a look over the built-in sound, or returns the copy made earlier.
 * Identical requests that arrive together share one render.
 */
export async function lookPreview(
  look: AudioVideoSettings,
  format: PreviewFormat,
  run: Runner = runMedia,
): Promise<{ bytes: Uint8Array; cached: boolean }> {
  const key = previewKey(look, format);
  const kept = cache.get(key);
  if (kept) return { bytes: kept.bytes, cached: true };
  let work = pending.get(key);
  if (!work) {
    work = slots.run(
      () =>
        run(
          "ffmpeg",
          previewArgs(look, format),
          MAX_PREVIEW_BYTES,
          AbortSignal.timeout(TIMEOUT_MS),
        ),
      () => new HttpError(429, "Previews are busy. Try again shortly."),
    ).then((bytes) => {
      if (!bytes.length) {
        throw new HttpError(500, "The preview could not be rendered.");
      }
      cache.set(key, { bytes });
      return bytes;
    }).finally(() => pending.delete(key));
    pending.set(key, work);
  }
  return { bytes: await work, cached: false };
}
/** For tests. */
export function clearPreviews() {
  cache.clear();
}
