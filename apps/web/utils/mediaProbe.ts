export interface ClipFacts {
  /** Length in seconds. */
  duration?: number;
  /** Frame size, for video. */
  width?: number;
  height?: number;
}

/**
 * A quick look at a sound or video file with the browser's own player: only
 * the header is read. Formats the browser cannot play come back empty.
 */
export function probeMedia(file: File): Promise<ClipFacts> {
  if (typeof document === "undefined") return Promise.resolve({});
  return new Promise((resolve) => {
    const player = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = (facts: ClipFacts) => {
      clearTimeout(timer);
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(url);
      resolve(facts);
    };
    const timer = setTimeout(() => finish({}), 8000);
    player.preload = "metadata";
    player.muted = true;
    player.onloadedmetadata = () =>
      finish({
        // Some recordings carry no length in their header.
        duration: Number.isFinite(player.duration) && player.duration > 0 ? player.duration : undefined,
        width: player.videoWidth || undefined,
        height: player.videoHeight || undefined,
      });
    player.onerror = () => finish({});
    player.src = url;
  });
}
