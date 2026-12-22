import { openPdf } from "../pdfOpen";
import { FONT, type Measure } from "./board";
import { imageType } from "./model";

/**
 * Browser-side helpers for getting files onto a shared board and work back
 * out of a room. Pictures are made small on the device before they are shared.
 */

export interface BoardImage {
  bytes: Uint8Array;
  width: number;
  height: number;
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

function paint(source: CanvasImageSource, width: number, height: number, white: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This picture could not be opened.");
  if (white) {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

/**
 * Makes a picture small enough to share: at most `maxEdge` on its longer side
 * and `limit` bytes, as WebP where the browser can write it and JPEG otherwise.
 * A file that already fits is kept as it is.
 */
export async function shrinkImage(
  source: Blob | HTMLCanvasElement,
  limit: number,
  maxEdge = 1600,
): Promise<BoardImage> {
  let drawable: ImageBitmap | HTMLCanvasElement;
  if (source instanceof Blob) {
    try {
      drawable = await createImageBitmap(source);
    } catch {
      throw new Error("This picture could not be opened.");
    }
    if (source.size <= limit && Math.max(drawable.width, drawable.height) <= maxEdge) {
      const bytes = new Uint8Array(await source.arrayBuffer());
      if (imageType(bytes)) {
        const kept = { bytes, width: drawable.width, height: drawable.height };
        drawable.close();
        return kept;
      }
    }
  } else drawable = source;
  try {
    const longest = Math.max(drawable.width, drawable.height);
    if (!longest) throw new Error("This picture could not be opened.");
    let edge = Math.min(maxEdge, longest);
    for (let round = 0; round < 6; round++, edge = Math.round(edge * 0.75)) {
      const scale = edge / longest;
      const width = Math.max(1, Math.round(drawable.width * scale));
      const height = Math.max(1, Math.round(drawable.height * scale));
      const canvas = paint(drawable, width, height, false);
      for (const quality of [0.86, 0.72, 0.58]) {
        let blob = await toBlob(canvas, "image/webp", quality);
        if (blob?.type !== "image/webp") {
          // This browser cannot write WebP; JPEG has no transparency, so it goes on white.
          blob = await toBlob(paint(drawable, width, height, true), "image/jpeg", quality);
        }
        if (blob && blob.size <= limit) {
          const bytes = new Uint8Array(await blob.arrayBuffer());
          if (imageType(bytes)) return { bytes, width, height };
        }
      }
    }
    throw new Error("This picture is too large to share.");
  } finally {
    if ("close" in drawable) drawable.close();
  }
}

/** The first pages of a PDF as pictures, rendered on the device. */
export async function pdfPages(
  file: Blob,
  limit: number,
  most = 8,
): Promise<{ pages: BoardImage[]; total: number }> {
  const task = await openPdf(new Uint8Array(await file.arrayBuffer()));
  try {
    const document = await task.promise;
    const pages: BoardImage[] = [];
    for (let number = 1; number <= Math.min(document.numPages, most); number++) {
      const page = await document.getPage(number);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({
        scale: Math.min(3, 1400 / Math.max(base.width, base.height, 1)),
      });
      const canvas = window.document.createElement("canvas");
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      await page.render({ canvas, viewport, background: "rgb(255,255,255)" }).promise;
      pages.push(await shrinkImage(canvas, limit, 1400));
      canvas.width = canvas.height = 0;
    }
    return { pages, total: document.numPages };
  } catch (error) {
    if (error instanceof Error && /too large|could not be opened/.test(error.message)) throw error;
    throw new Error("This PDF could not be opened.");
  } finally {
    void task.destroy().catch(() => {});
  }
}

export function dataUrl(bytes: Uint8Array, type: string) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return `data:${type};base64,${btoa(binary)}`;
}

/** Measures text as the board draws it. */
export function createMeasure(): Measure {
  const context = document.createElement("canvas").getContext("2d");
  const known = new Map<string, number>();
  return (text, size) => {
    if (!context) return text.length * size * 0.55;
    const key = `${size}:${text}`;
    let width = known.get(key);
    if (width === undefined) {
      context.font = `${size}px ${FONT}`;
      width = context.measureText(text).width;
      if (known.size > 4000) known.clear();
      known.set(key, width);
    }
    return width;
  };
}

/** Paints an SVG file onto a canvas and returns it as a PNG. */
export async function svgToPng(svg: string, width: number, height: number, scale: number) {
  const image = new Image();
  image.decoding = "async";
  // A data address, not a blob one: some browsers refuse to read back a canvas painted from a blob SVG.
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = paint(
    image,
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
    false,
  );
  const blob = await toBlob(canvas, "image/png", 1);
  if (!blob) throw new Error("The board could not be exported.");
  return blob;
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** A file name made from a title: letters, digits, spaces and dashes only. */
export function fileName(title: string, extension: string) {
  const stem = title.normalize("NFKC").replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim();
  return `${stem.slice(0, 60) || "untitled"}.${extension}`;
}

/** The socket address for a ticket's path, through Discord's proxy when inside an Activity. */
export function socketUrl(pathAndQuery: string, location: { protocol: string; host: string; hostname: string }) {
  const proxy = location.hostname.endsWith(".discordsays.com") ? "/.proxy" : "";
  return `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}${proxy}${pathAndQuery}`;
}
