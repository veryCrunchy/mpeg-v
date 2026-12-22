import {
  noteTextSizes,
  strokeWidths,
  textSizes,
  type Shape,
} from "./model";

/**
 * Geometry and drawing for the shared board. Nothing here touches the page:
 * the same code places shapes on screen, decides what a click hits and writes
 * the exported SVG, so what people see is what they get out.
 */

export interface Point {
  x: number;
  y: number;
}
export interface Box extends Point {
  w: number;
  h: number;
}
/** The board position at the top-left of the screen, and the scale. */
export interface View extends Point {
  zoom: number;
}

export const MIN_ZOOM = 0.1, MAX_ZOOM = 8;
export const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
export const NOTE_PADDING = 12;
export const NOTE_INK = "#171919";
export const BOARD_BACKGROUND = "#171919";
const LINE_HEIGHT = 1.3;

export const toBoard = (view: View, screen: Point): Point => ({
  x: view.x + screen.x / view.zoom,
  y: view.y + screen.y / view.zoom,
});
export const toScreen = (view: View, board: Point): Point => ({
  x: (board.x - view.x) * view.zoom,
  y: (board.y - view.y) * view.zoom,
});
export const clampZoom = (zoom: number) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(zoom) ? zoom : 1));

/** Changes the zoom while the board point under `screen` stays where it is. */
export function zoomAt(view: View, screen: Point, zoom: number): View {
  const next = clampZoom(zoom), anchor = toBoard(view, screen);
  return { zoom: next, x: anchor.x - screen.x / next, y: anchor.y - screen.y / next };
}

/** The view that shows all of `box` in a screen of this size. */
export function fitView(box: Box | undefined, screen: { w: number; h: number }, padding = 48): View {
  if (!box || !(screen.w > 0) || !(screen.h > 0)) return { x: 0, y: 0, zoom: 1 };
  const zoom = clampZoom(
    Math.min(
      1,
      (screen.w - padding * 2) / Math.max(box.w, 1),
      (screen.h - padding * 2) / Math.max(box.h, 1),
    ),
  );
  return {
    zoom,
    x: box.x + box.w / 2 - screen.w / zoom / 2,
    y: box.y + box.h / 2 - screen.h / zoom / 2,
  };
}

export const strokeOf = (shape: Shape) => strokeWidths[shape.size - 1]!;
export const fontOf = (shape: Shape) =>
  (shape.type === "note" ? noteTextSizes : textSizes)[shape.size - 1]!;
const isLine = (shape: Shape) => shape.type === "line" || shape.type === "arrow";
/** A stroke that has not been given a size yet is still being drawn. */
const isLive = (shape: Shape) => shape.w === 0 && shape.h === 0;

/** A pen stroke's points where they are on the board, x and y in turn. */
export function penPoints(shape: Shape): number[] {
  const live = isLive(shape);
  const sx = live || !shape.nw ? 1 : shape.w / shape.nw;
  const sy = live || !shape.nh ? 1 : shape.h / shape.nh;
  const out: number[] = [];
  for (let index = 0; index < shape.points.length; index += 2) {
    const px = shape.points[index]!, py = shape.points[index + 1]!;
    out.push(
      live ? shape.x + px : shape.x + (px - shape.ox) * sx,
      live ? shape.y + py : shape.y + (py - shape.oy) * sy,
    );
  }
  return out;
}

export function boundsOf(shape: Shape): Box {
  if (shape.type === "pen") {
    return isLive(shape)
      ? { x: shape.x + shape.ox, y: shape.y + shape.oy, w: shape.nw, h: shape.nh }
      : { x: shape.x, y: shape.y, w: shape.nw ? shape.w : 0, h: shape.nh ? shape.h : 0 };
  }
  if (isLine(shape)) {
    return {
      x: Math.min(shape.x, shape.x + shape.w),
      y: Math.min(shape.y, shape.y + shape.h),
      w: Math.abs(shape.w),
      h: Math.abs(shape.h),
    };
  }
  return { x: shape.x, y: shape.y, w: shape.w, h: shape.h };
}

export function unionOf(boxes: Box[]): Box | undefined {
  if (!boxes.length) return;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.w);
    bottom = Math.max(bottom, box.y + box.h);
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}
export const boxFrom = (a: Point, b: Point): Box => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});
export const overlaps = (a: Box, b: Box) =>
  a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;

function segmentDistance(p: Point, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / length)) : 0;
  return Math.hypot(p.x - (ax + t * dx), p.y - (ay + t * dy));
}

/** Whether a point touches a shape, within `tolerance` board units. */
export function hits(shape: Shape, point: Point, tolerance = 0): boolean {
  const reach = tolerance + strokeOf(shape) / 2;
  if (shape.type === "pen") {
    const points = penPoints(shape);
    if (points.length === 2) {
      return Math.hypot(point.x - points[0]!, point.y - points[1]!) <= reach;
    }
    for (let index = 0; index + 3 < points.length; index += 2) {
      if (
        segmentDistance(point, points[index]!, points[index + 1]!, points[index + 2]!, points[index + 3]!) <=
          reach
      ) return true;
    }
    return false;
  }
  if (isLine(shape)) {
    return segmentDistance(point, shape.x, shape.y, shape.x + shape.w, shape.y + shape.h) <= reach;
  }
  const { x, y, w, h } = shape;
  const inside = (grow: number) =>
    point.x >= x - grow && point.x <= x + w + grow && point.y >= y - grow && point.y <= y + h + grow;
  if (shape.type === "ellipse") {
    const cx = x + w / 2, cy = y + h / 2;
    const within = (grow: number) => {
      const rx = w / 2 + grow, ry = h / 2 + grow;
      if (rx <= 0 || ry <= 0) return false;
      return ((point.x - cx) / rx) ** 2 + ((point.y - cy) / ry) ** 2 <= 1;
    };
    return shape.fill ? within(reach) : within(reach) && !within(-reach);
  }
  if (shape.type === "rect" && !shape.fill) {
    // An empty frame is picked by its edge, so what sits inside stays reachable.
    return inside(reach) && !(w > reach * 2 && h > reach * 2 && inside(-reach));
  }
  return inside(tolerance);
}

/** The front-most shape under a point. `shapes` is back to front. */
export function pick(shapes: Shape[], point: Point, tolerance = 0): Shape | undefined {
  for (let index = shapes.length - 1; index >= 0; index--) {
    if (hits(shapes[index]!, point, tolerance)) return shapes[index];
  }
}

export const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Handle = (typeof handles)[number];

/** A box after one of its handles was dragged. It never flips; it stops at `min`. */
export function resizeBox(
  start: Box,
  handle: Handle,
  dx: number,
  dy: number,
  options: { keepRatio?: boolean; min?: number } = {},
): Box {
  const min = options.min ?? 4;
  let left = start.x, top = start.y, right = start.x + start.w, bottom = start.y + start.h;
  if (handle.includes("w")) left = Math.min(left + dx, right - min);
  if (handle.includes("e")) right = Math.max(right + dx, left + min);
  if (handle.includes("n")) top = Math.min(top + dy, bottom - min);
  if (handle.includes("s")) bottom = Math.max(bottom + dy, top + min);
  if (options.keepRatio && handle.length === 2 && start.w > 0 && start.h > 0) {
    const scale = Math.max((right - left) / start.w, (bottom - top) / start.h);
    const w = start.w * scale, h = start.h * scale;
    if (handle.includes("w")) left = right - w;
    else right = left + w;
    if (handle.includes("n")) top = bottom - h;
    else bottom = top + h;
  }
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Where a shape goes when the box around a selection changes from `from` to `to`. */
export function remap(shape: Shape, from: Box, to: Box): Pick<Shape, "x" | "y" | "w" | "h"> {
  const sx = from.w ? to.w / from.w : 1, sy = from.h ? to.h / from.h : 1;
  const mapX = (value: number) => to.x + (value - from.x) * sx;
  const mapY = (value: number) => to.y + (value - from.y) * sy;
  if (isLine(shape)) {
    return { x: mapX(shape.x), y: mapY(shape.y), w: shape.w * sx, h: shape.h * sy };
  }
  const box = boundsOf(shape);
  const next = { x: mapX(box.x), y: mapY(box.y), w: box.w * sx, h: box.h * sy };
  if (shape.type === "pen") {
    // A flat stroke keeps a nominal size on its flat side, so it stays "finished".
    return { ...next, w: shape.nw ? Math.max(next.w, 0.5) : 1, h: shape.nh ? Math.max(next.h, 0.5) : 1 };
  }
  return { ...next, w: Math.max(next.w, 1), h: Math.max(next.h, 1) };
}

/** Snaps a direction to the nearest eighth of a turn, keeping its length. */
export function snapAngle(dx: number, dy: number): Point {
  const length = Math.hypot(dx, dy);
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: Math.cos(angle) * length, y: Math.sin(angle) * length };
}

/** Splits text into lines no wider than `width`, by words, then by letters. */
export function wrapText(
  text: string,
  width: number,
  measure: (text: string) => number,
  most = 200,
): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.match(/\S+\s*|\s+/g) ?? []) {
      if (measure((line + word).trimEnd()) <= width) {
        line += word;
        continue;
      }
      if (line) lines.push(line.trimEnd());
      line = "";
      if (measure(word.trimEnd()) <= width) {
        line = word;
        continue;
      }
      // A word wider than the box is cut where it runs out of room.
      for (const letter of word) {
        if (line && measure(line + letter) > width) {
          lines.push(line);
          line = "";
        }
        line += letter;
      }
    }
    lines.push(line.trimEnd());
    if (lines.length >= most) return lines.slice(0, most);
  }
  return lines;
}

export type Measure = (text: string, fontSize: number) => number;

/** The lines a text or note shows, and the height they need. */
export function textLayout(shape: Shape, measure: Measure) {
  const size = fontOf(shape), padding = shape.type === "note" ? NOTE_PADDING : 0;
  const lines = wrapText(
    shape.text,
    Math.max(shape.w - padding * 2, size),
    (text) => measure(text, size),
  );
  return {
    lines,
    size,
    lineHeight: size * LINE_HEIGHT,
    height: lines.length * size * LINE_HEIGHT + padding * 2,
  };
}

const round = (value: number) => Math.round(value * 10) / 10;

/** A smooth path through a stroke's points. */
export function penPath(points: number[]): string {
  const count = points.length / 2;
  if (count < 1) return "";
  const at = (index: number) => `${round(points[index * 2]!)} ${round(points[index * 2 + 1]!)}`;
  if (count === 1) return `M${at(0)}l0.01 0`;
  if (count === 2) return `M${at(0)}L${at(1)}`;
  let path = `M${at(0)}`;
  for (let index = 1; index < count - 1; index++) {
    const mx = (points[index * 2]! + points[index * 2 + 2]!) / 2;
    const my = (points[index * 2 + 1]! + points[index * 2 + 3]!) / 2;
    path += `Q${at(index)} ${round(mx)} ${round(my)}`;
  }
  return `${path}L${at(count - 1)}`;
}

/** The two short strokes of an arrow's head. */
export function arrowHead(shape: Shape): string {
  const length = Math.hypot(shape.w, shape.h);
  if (!length) return "";
  const size = Math.min(strokeOf(shape) * 4 + 6, length * 0.6);
  const angle = Math.atan2(shape.h, shape.w), spread = Math.PI / 7;
  const tipX = shape.x + shape.w, tipY = shape.y + shape.h;
  const wing = (side: number) =>
    `${round(tipX - Math.cos(angle + side * spread) * size)} ${
      round(tipY - Math.sin(angle + side * spread) * size)
    }`;
  return `M${wing(1)}L${round(tipX)} ${round(tipY)}L${wing(-1)}`;
}

/** One SVG element, as data: drawn by the page and written out by the export. */
export interface Mark {
  tag: string;
  attrs: Record<string, string | number>;
  children?: Mark[];
  text?: string;
}
export interface DrawContext {
  measure: Measure;
  /** The address of an image shape's picture. */
  href: (shape: Shape) => string;
}

/** The SVG that draws one shape. */
export function drawShape(shape: Shape, context: DrawContext): Mark[] {
  const stroke = {
    fill: "none",
    stroke: shape.color,
    "stroke-width": strokeOf(shape),
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  };
  const tint: Record<string, string | number> = shape.fill ? { fill: shape.color, "fill-opacity": 0.2 } : {};
  switch (shape.type) {
    case "pen":
      return [{ tag: "path", attrs: { d: penPath(penPoints(shape)), ...stroke } }];
    case "rect":
      return [{
        tag: "rect",
        attrs: { x: round(shape.x), y: round(shape.y), width: round(shape.w), height: round(shape.h), rx: 3, ...stroke, ...tint },
      }];
    case "ellipse":
      return [{
        tag: "ellipse",
        attrs: {
          cx: round(shape.x + shape.w / 2),
          cy: round(shape.y + shape.h / 2),
          rx: round(shape.w / 2),
          ry: round(shape.h / 2),
          ...stroke,
          ...tint,
        },
      }];
    case "line":
    case "arrow": {
      const line = `M${round(shape.x)} ${round(shape.y)}L${round(shape.x + shape.w)} ${round(shape.y + shape.h)}`;
      return [{
        tag: "path",
        attrs: { d: shape.type === "arrow" ? line + arrowHead(shape) : line, ...stroke },
      }];
    }
    case "image":
      return [{
        tag: "image",
        attrs: {
          href: context.href(shape),
          x: round(shape.x),
          y: round(shape.y),
          width: round(shape.w),
          height: round(shape.h),
          preserveAspectRatio: "none",
        },
      }];
    case "text":
    case "note": {
      const note = shape.type === "note", padding = note ? NOTE_PADDING : 0;
      const layout = textLayout(shape, context.measure);
      const marks: Mark[] = note
        ? [{
          tag: "rect",
          attrs: { x: round(shape.x), y: round(shape.y), width: round(shape.w), height: round(shape.h), rx: 2, fill: shape.color },
        }]
        : [];
      if (shape.text) {
        marks.push({
          tag: "text",
          attrs: {
            "font-size": layout.size,
            fill: note ? NOTE_INK : shape.color,
            // Both spellings: the first for a saved file, the second for the page.
            "xml:space": "preserve",
            style: "white-space:pre",
          },
          children: layout.lines.map((line, index) => ({
            tag: "tspan",
            attrs: {
              x: round(shape.x + padding),
              y: round(shape.y + padding + layout.lineHeight * index + layout.size * 0.98),
            },
            text: line,
          })),
        });
      }
      return marks;
    }
  }
}

const escape = (value: string) =>
  value.replace(/[&<>"]/g, (letter) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[letter]!)
    // Characters XML does not allow at all.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");

export function markup(mark: Mark): string {
  const attrs = Object.entries(mark.attrs)
    .map(([name, value]) => ` ${name}="${escape(String(value))}"`)
    .join("");
  const inner = mark.children ? mark.children.map(markup).join("") : escape(mark.text ?? "");
  return `<${mark.tag}${attrs}>${inner}</${mark.tag}>`;
}

/** A whole board as a standalone SVG file, cropped to its shapes. */
export function boardSvg(
  shapes: Shape[],
  context: DrawContext,
  options: { padding?: number; background?: string | null; most?: number } = {},
): { svg: string; width: number; height: number } {
  const padding = options.padding ?? 32, most = options.most ?? 8192;
  const box = unionOf(shapes.map(boundsOf)) ?? { x: 0, y: 0, w: 640, h: 360 };
  const x = Math.floor(box.x - padding), y = Math.floor(box.y - padding);
  const w = Math.ceil(box.w + padding * 2), h = Math.ceil(box.h + padding * 2);
  // Very large boards are scaled down to a size every browser can paint.
  const scale = Math.min(1, most / w, most / h);
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const background = options.background === undefined ? BOARD_BACKGROUND : options.background;
  const body = shapes.flatMap((shape) => drawShape(shape, context)).map(markup).join("");
  return {
    width,
    height,
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${w} ${h}" font-family="${
        escape(FONT)
      }">` +
      (background
        ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${escape(background)}"/>`
        : "") +
      `${body}</svg>`,
  };
}
