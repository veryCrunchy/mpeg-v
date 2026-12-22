import { AttachmentBuilder } from "seyfert";
import type { AudioVideoSettings } from "../../web/utils/core/audioVideo.ts";
import { flag } from "utils/flags.ts";
import { pictureLimit } from "utils/rateLimit.ts";
import { describeLook } from "utils/results.ts";
import { workerBytes } from "utils/worker.ts";

export interface LookPreview {
  file: AttachmentBuilder;
  filename: string;
  description: string;
}
/**
 * A moving picture plays in place in current clients. Set
 * DISCORD_ANIMATED_PREVIEW=false to send a still frame instead.
 */
export const animatedPreview = () =>
  flag("DISCORD_ANIMATED_PREVIEW", true);

/** A short name that changes with the look, so a client never shows an older picture. */
function previewName(look: AudioVideoSettings, format: string): string {
  let hash = 0x811c9dc5;
  for (const char of describeLook(look)) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  }
  return `look-${(hash >>> 0).toString(16).padStart(8, "0")}.${format}`;
}

/**
 * The look drawn over a built-in sound. Undefined when it cannot be shown:
 * the person is changing values faster than the limit, or the worker is busy.
 * The panel works the same without it.
 */
export async function lookPreview(
  userId: string,
  look: AudioVideoSettings,
): Promise<LookPreview | undefined> {
  if (!pictureLimit.take(userId)) return undefined;
  const format = animatedPreview() ? "gif" : "png";
  try {
    const { bytes } = await workerBytes(
      "/render/look",
      { look, format },
      6 * 1024 * 1024,
      8_000,
    );
    const filename = previewName(look, format);
    return {
      filename,
      file: new AttachmentBuilder({
        filename,
        resolvable: bytes,
        type: "buffer",
      }),
      description:
        `Preview of the ${look.visualization} look in ${look.color} on ${look.background}, ${look.size} size.`,
    };
  } catch {
    return undefined;
  }
}
