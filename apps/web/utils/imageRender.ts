import {
  adjustPixels,
  frameSize,
  invert,
  outputSize,
  place,
  reachesPast,
  stretchOf,
  toFrame,
  type Box,
  type ImageEdit,
  type Matrix,
  type Measure,
  type Shape,
  type Size,
} from "./imageEdit";

/** A picture decoded once and shared by the editor and its size estimate. */
let held: { file: File; bitmap: Promise<ImageBitmap> } | undefined;
export function heldBitmap(file: File) {
  if (held?.file !== file) {
    releaseBitmap();
    const bitmap = createImageBitmap(file);
    bitmap.catch(() => {
      if (held?.bitmap === bitmap) held = undefined;
    });
    held = { file, bitmap };
  }
  return held.bitmap;
}
export function releaseBitmap(file?: File) {
  if (!held || (file && held.file !== file)) return;
  void held.bitmap.then((bitmap) => bitmap.close()).catch(() => {});
  held = undefined;
}

function context(canvas: HTMLCanvasElement, readsPixels = false) {
  const made = canvas.getContext("2d", { willReadFrequently: readsPixels });
  if (!made) throw new Error("Image tools are unavailable in this browser.");
  return made;
}
export function sheet(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/**
 * Whether this browser can really make a picture of this size. Past their
 * limit some browsers hand back a blank one instead of failing, so a dot is
 * drawn in the far corner and read back.
 */
export function canvasHolds(width: number, height: number) {
  try {
    const canvas = sheet(width, height), paint = canvas.getContext("2d");
    if (!paint) return false;
    paint.fillRect(canvas.width - 1, canvas.height - 1, 1, 1);
    const held = paint.getImageData(canvas.width - 1, canvas.height - 1, 1, 1).data[3] !== 0;
    canvas.width = canvas.height = 0;
    return held;
  } catch {
    return false;
  }
}
/** A canvas for a finished picture. Sizes every browser manages are not tried out first. */
function largeSheet(width: number, height: number, problem: string) {
  if (width * height > 16e6 && !canvasHolds(width, height)) throw new Error(problem);
  return sheet(width, height);
}
const tooLarge = "This browser cannot make a picture this large. Choose a smaller size.";

/** The source picture at `scale`, with brightness, contrast and saturation applied. */
export function adjustedBase(
  picture: CanvasImageSource,
  source: Size,
  scale: number,
  edit: Pick<ImageEdit, "brightness" | "contrast" | "saturation">,
  into = sheet(source.width * scale, source.height * scale),
) {
  const adjusts = Boolean(edit.brightness || edit.contrast || edit.saturation);
  const paint = context(into, adjusts);
  paint.setTransform(1, 0, 0, 1, 0, 0);
  paint.clearRect(0, 0, into.width, into.height);
  paint.drawImage(picture, 0, 0, into.width, into.height);
  if (adjusts) {
    const pixels = paint.getImageData(0, 0, into.width, into.height);
    adjustPixels(pixels.data, edit.brightness, edit.contrast, edit.saturation);
    paint.putImageData(pixels, 0, 0);
  }
  return into;
}

/** The typeface text is drawn in, on the picture and while it is typed. */
export const inkFont = "Inter Variable, Inter, system-ui, sans-serif";
let ruler: CanvasRenderingContext2D | undefined;
/** The width of a line of text at a letter height, as it will be drawn. */
export const measureText: Measure = (text, size) => {
  ruler ??= context(sheet(1, 1));
  // Measured at one size and scaled, so tiny and huge letters agree.
  ruler.font = `700 100px ${inkFont}`;
  return ruler.measureText(text).width * size / 100;
};

/**
 * The part of the source's plane a working copy has to cover: the picture, and
 * any space the crop adds around it. Whole source units.
 */
export function layerArea(source: Size, edit: ImageEdit): Box {
  if (!reachesPast(edit.crop, frameSize(source, edit))) return { x: 0, y: 0, ...source };
  const back = invert(toFrame(source, edit)), crop = edit.crop!;
  let left = 0, top = 0, right = source.width, bottom = source.height;
  for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
    const [sx, sy] = place(back, crop.x + x * crop.width, crop.y + y * crop.height);
    left = Math.min(left, sx);
    right = Math.max(right, sx);
    top = Math.min(top, sy);
    bottom = Math.max(bottom, sy);
  }
  left = Math.floor(left);
  top = Math.floor(top);
  return { x: left, y: top, width: Math.ceil(right) - left, height: Math.ceil(bottom) - top };
}

const canFilter = typeof CanvasRenderingContext2D !== "undefined" &&
  "filter" in CanvasRenderingContext2D.prototype;

/**
 * Draws the shapes onto a working copy that holds `area` of the source's plane
 * at `scale`. Each shape is drawn in the placement it was made in, so it sits
 * where it was put however the picture is turned afterwards.
 */
export function paintShapes(
  canvas: HTMLCanvasElement,
  scale: number,
  shapes: readonly Shape[],
  area: Pick<Box, "x" | "y"> = { x: 0, y: 0 },
) {
  const paint = context(canvas);
  for (const shape of shapes) {
    const [a, b, c, d, e, f] = shape.from;
    const matrix: Matrix = [
      a * scale,
      b * scale,
      c * scale,
      d * scale,
      (e - area.x) * scale,
      (f - area.y) * scale,
    ];
    // Lengths in the shape's own units, as canvas pixels.
    const unit = stretchOf(matrix);
    paint.save();
    paint.setTransform(...matrix);
    paint.lineCap = paint.lineJoin = "round";
    paint.strokeStyle = paint.fillStyle = shape.colour;
    paint.lineWidth = shape.width;
    if (shape.kind === "pen") {
      paint.beginPath();
      paint.moveTo(shape.points[0]!, shape.points[1]!);
      for (let index = 2; index < shape.points.length; index += 2) {
        paint.lineTo(shape.points[index]!, shape.points[index + 1]!);
      }
      // A single tap still leaves a dot.
      if (shape.points.length === 2) paint.lineTo(shape.points[0]! + 0.01, shape.points[1]!);
      paint.stroke();
    } else if (shape.kind === "text") {
      paint.font = `700 ${shape.width}px ${inkFont}`;
      paint.textBaseline = "top";
      for (const [row, line] of shape.text.split("\n").entries()) {
        paint.fillText(line, shape.at[0], shape.at[1] + row * shape.width * 1.2);
      }
    } else {
      const [x1, y1] = shape.start, [x2, y2] = shape.end;
      const left = Math.min(x1, x2), top = Math.min(y1, y2);
      const width = Math.abs(x2 - x1), height = Math.abs(y2 - y1);
      if (shape.kind === "box") {
        paint.lineJoin = "miter";
        paint.strokeRect(left, top, width, height);
      } else if (shape.kind === "ellipse") {
        paint.beginPath();
        paint.ellipse(left + width / 2, top + height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        paint.stroke();
      } else if (shape.kind === "cover") {
        paint.fillRect(left, top, width, height);
      } else if (shape.kind === "pixels" || shape.kind === "blur") {
        // Replaces the area with a coarse or smeared copy of what is already
        // there, so what was under it cannot be read in the saved file.
        paint.beginPath();
        paint.rect(left, top, width, height);
        paint.clip();
        const corners = [[left, top], [left + width, top], [left, top + height], [left + width, top + height]]
          .map(([x, y]) => place(matrix, x!, y!));
        const size = Math.max(shape.kind === "pixels" ? 2 : 1, shape.width * unit);
        // Work on the covered part only, with a margin for the blur to draw from.
        const margin = shape.kind === "blur" ? Math.ceil(size * 3) : 0;
        const x = Math.max(0, Math.floor(Math.min(...corners.map((corner) => corner[0]))) - margin);
        const y = Math.max(0, Math.floor(Math.min(...corners.map((corner) => corner[1]))) - margin);
        const right = Math.min(canvas.width, Math.ceil(Math.max(...corners.map((corner) => corner[0]))) + margin);
        const bottom = Math.min(canvas.height, Math.ceil(Math.max(...corners.map((corner) => corner[1]))) + margin);
        if (right > x && bottom > y) {
          paint.setTransform(1, 0, 0, 1, 0, 0);
          // The copy replaces what is there instead of being laid over it,
          // so see-through pictures do not show the original through the cover.
          paint.globalCompositeOperation = "copy";
          const copy = sheet(right - x, bottom - y), held = context(copy);
          if (shape.kind === "pixels") {
            const small = sheet(Math.ceil(copy.width / size), Math.ceil(copy.height / size));
            const reduced = context(small);
            reduced.imageSmoothingQuality = "high";
            reduced.drawImage(canvas, x, y, small.width * size, small.height * size, 0, 0, small.width, small.height);
            paint.imageSmoothingEnabled = false;
            paint.drawImage(small, x, y, small.width * size, small.height * size);
            small.width = small.height = 0;
          } else if (canFilter) {
            held.filter = `blur(${size}px)`;
            held.drawImage(canvas, x, y, copy.width, copy.height, 0, 0, copy.width, copy.height);
            paint.drawImage(copy, x, y);
          } else {
            // Without canvas filters, shrinking and enlarging smoothly smears as well.
            const factor = Math.max(2, size);
            const small = sheet(Math.ceil(copy.width / factor), Math.ceil(copy.height / factor));
            const reduced = context(small);
            reduced.imageSmoothingQuality = "high";
            reduced.drawImage(canvas, x, y, copy.width, copy.height, 0, 0, small.width, small.height);
            held.imageSmoothingQuality = "high";
            held.drawImage(small, 0, 0, copy.width, copy.height);
            paint.drawImage(copy, x, y);
            small.width = small.height = 0;
          }
          copy.width = copy.height = 0;
        }
      } else {
        const head = shape.kind === "arrow" ? Math.max(shape.width * 3.2, 10) : 0;
        const length = Math.hypot(x2 - x1, y2 - y1) || 1;
        const ux = (x2 - x1) / length, uy = (y2 - y1) / length;
        paint.beginPath();
        paint.moveTo(x1, y1);
        // The line stops inside the head so the tip stays sharp.
        paint.lineTo(x2 - ux * head * 0.7, y2 - uy * head * 0.7);
        paint.stroke();
        if (head) {
          paint.beginPath();
          paint.moveTo(x2, y2);
          paint.lineTo(x2 - ux * head - uy * head * 0.5, y2 - uy * head + ux * head * 0.5);
          paint.lineTo(x2 - ux * head + uy * head * 0.5, y2 - uy * head - ux * head * 0.5);
          paint.closePath();
          paint.fill();
        }
      }
    }
    paint.restore();
  }
}

/**
 * Fills a working copy: the background colour, the picture, nothing but
 * background outside the frame, then the shapes. `base` is the picture at
 * `scale`, and the copy covers `area` of the source's plane.
 */
export function paintLayer(
  layer: HTMLCanvasElement,
  base: CanvasImageSource,
  source: Size,
  scale: number,
  edit: ImageEdit,
  area: Box,
  shapes: readonly Shape[] = edit.shapes,
) {
  const paint = context(layer);
  paint.setTransform(1, 0, 0, 1, 0, 0);
  paint.globalCompositeOperation = "source-over";
  paint.clearRect(0, 0, layer.width, layer.height);
  if (edit.fill) {
    paint.fillStyle = edit.fill;
    paint.fillRect(0, 0, layer.width, layer.height);
  }
  paint.imageSmoothingQuality = "high";
  paint.drawImage(base, -area.x * scale, -area.y * scale, source.width * scale, source.height * scale);
  if (edit.angle && (area.width > source.width || area.height > source.height)) {
    // A straightened picture is enlarged past its frame. Where space was
    // added, that overhang must not show.
    const back = invert(toFrame(source, edit)), frame = frameSize(source, edit);
    paint.save();
    paint.setTransform(scale, 0, 0, scale, -area.x * scale, -area.y * scale);
    paint.beginPath();
    paint.rect(area.x, area.y, area.width, area.height);
    const corners = [[0, 0], [frame.width, 0], [frame.width, frame.height], [0, frame.height]]
      .map(([x, y]) => place(back, x!, y!));
    paint.moveTo(...corners[0]!);
    for (const corner of corners.slice(1)) paint.lineTo(...corner);
    paint.closePath();
    if (edit.fill) paint.fillStyle = edit.fill;
    else paint.globalCompositeOperation = "destination-out";
    paint.fill("evenodd");
    paint.restore();
  }
  paintShapes(layer, scale, shapes, area);
}

/**
 * Draws a working copy through the edit's turn, straightening and crop.
 * `view` places frame units on the target canvas.
 */
export function paintFrame(
  paint: CanvasRenderingContext2D,
  layer: CanvasImageSource,
  source: Size,
  scale: number,
  edit: ImageEdit,
  view: Matrix,
  area: Pick<Box, "x" | "y"> = { x: 0, y: 0 },
) {
  const placement = toFrame(source, edit);
  paint.save();
  paint.setTransform(...view);
  paint.transform(...placement);
  paint.scale(1 / scale, 1 / scale);
  paint.imageSmoothingQuality = "high";
  paint.drawImage(layer, area.x * scale, area.y * scale);
  paint.restore();
}

/** The whole edit at full size, resized so its longest edge is at most `maxEdge` (0 keeps the size). */
export function renderEdit(
  bitmap: ImageBitmap,
  edit: ImageEdit,
  maxEdge: number,
  background?: string,
) {
  const source = { width: bitmap.width, height: bitmap.height };
  const frame = frameSize(source, edit);
  const kept = edit.crop ?? { x: 0, y: 0, ...frame };
  const full = outputSize(source, edit);
  const fit = maxEdge ? Math.min(1, maxEdge / Math.max(full.width, full.height)) : 1;
  const canvas = largeSheet(full.width * fit, full.height * fit, tooLarge);
  const paint = context(canvas);
  if (background) {
    paint.fillStyle = background;
    paint.fillRect(0, 0, canvas.width, canvas.height);
  }
  const view: Matrix = [
    canvas.width / kept.width,
    0,
    0,
    canvas.height / kept.height,
    -kept.x * canvas.width / kept.width,
    -kept.y * canvas.height / kept.height,
  ];
  const adjusts = Boolean(edit.brightness || edit.contrast || edit.saturation);
  if (!edit.shapes.length && !adjusts) {
    // Nothing is drawn on the picture, so it needs no working copy.
    if (edit.fill) {
      paint.fillStyle = edit.fill;
      paint.fillRect(0, 0, canvas.width, canvas.height);
    }
    paint.save();
    paint.setTransform(...view);
    paint.beginPath();
    paint.rect(0, 0, frame.width, frame.height);
    paint.clip();
    paintFrame(paint, bitmap, source, 1, edit, view);
    paint.restore();
    return canvas;
  }
  const area = layerArea(source, edit);
  const base = adjusts ? adjustedBase(bitmap, source, 1, edit) : undefined;
  const layer = largeSheet(
    area.width,
    area.height,
    edit.crop && reachesPast(edit.crop, frame)
      ? "This browser cannot hold that much added space. Grow the picture less."
      : tooLarge,
  );
  try {
    paintLayer(layer, base ?? bitmap, source, 1, edit, area);
    paintFrame(paint, layer, source, 1, edit, view, area);
  } finally {
    layer.width = layer.height = 0;
    if (base) base.width = base.height = 0;
  }
  return canvas;
}
