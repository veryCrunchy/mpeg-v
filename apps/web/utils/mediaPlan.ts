export * from "./core/mediaPlan.ts";
import {
  type MediaInfo,
  type MediaLimits,
  type MediaOptions,
  mediaPlan,
} from "./core/mediaPlan.ts";

const GIB = 1024 ** 3;
/**
 * What the converter can do inside a browser tab. There is no bound on length:
 * a long clip takes long and is stopped by its size, not by a clock.
 */
export const deviceMediaLimits: MediaLimits = {
  audioSeconds: Infinity,
  videoSeconds: Infinity,
  gifSeconds: Infinity,
  // 8K. Larger frames need more memory than the converter can address.
  framePixels: 7680 * 4320,
  // The converter keeps its result in one block of memory, which ends just under 2 GiB.
  outputBytes: 2 * GIB - 1024 * 1024,
};
/**
 * Making a GIF holds every frame, uncompressed at four bytes a pixel, while
 * the palette is chosen. The converter can address 2 GiB in all; half is kept
 * free for decoding and for the result.
 */
export const GIF_FRAME_BYTES = GIB;
export const GIF_EDGE = 480, GIF_FPS = 10;

/** The plan for a conversion in this browser, refused only where it cannot work here. */
export function devicePlan(options: MediaOptions, info: MediaInfo) {
  const { width, height } = info;
  if (width && height && width * height > deviceMediaLimits.framePixels) {
    throw new Error(
      "This video's frames are too large to decode in this browser.",
    );
  }
  const plan = mediaPlan(options, info, deviceMediaLimits);
  if (options.kind === "video" && options.videoFormat === "gif") {
    // An unknown frame is taken at its largest.
    const scale = width && height
      ? Math.min(1, GIF_EDGE / Math.max(width, height))
      : 0;
    const pixels = scale
      ? width! * scale * height! * scale
      : GIF_EDGE * GIF_EDGE;
    if (plan.length * GIF_FPS * pixels * 4 > GIF_FRAME_BYTES) {
      throw new Error(
        "This stretch is too long to turn into a GIF in this browser. Choose a shorter one with Start and Length.",
      );
    }
  }
  return plan;
}
