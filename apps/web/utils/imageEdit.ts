/**
 * The edits the image editor can make, and the geometry behind them.
 *
 * Two coordinate spaces are used. "Source" is the picture as loaded. "Frame"
 * is the picture as the editor shows it: turned, flipped and straightened, but
 * not yet cropped. A crop is a box in the frame.
 */

/** x' = a·x + c·y + e and y' = b·x + d·y + f, the order a canvas takes them in. */
export type Matrix = [number, number, number, number, number, number];
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Size {
  width: number;
  height: number;
}
interface Drawn {
  colour: string;
  /**
   * Line width, letter height for text, block size for pixelating or reach
   * for blurring, in the units of the frame it was drawn in.
   */
  width: number;
  /** Frame-to-source placement when it was drawn, so later turns carry it along. */
  from: Matrix;
}
export type Shape =
  | (Drawn & { kind: "pen"; points: number[] })
  | (Drawn & {
    kind: "line" | "arrow" | "box" | "ellipse" | "pixels" | "blur" | "cover";
    start: [number, number];
    end: [number, number];
  })
  | (Drawn & { kind: "text"; at: [number, number]; text: string });
export type ShapeKind = Shape["kind"];
/** Where a drawing can be taken hold of to reshape it: an end of a line, or a corner. */
export type Grip = "start" | "end" | "nw" | "ne" | "se" | "sw";
/** The width of one line of text at a letter height. */
export type Measure = (text: string, size: number) => number;

export interface ImageEdit {
  /** Quarter turns and flips as a 2×2 matrix with entries -1, 0 and 1. */
  turn: [number, number, number, number];
  /** Straightening, in degrees clockwise, from -45 to 45. */
  angle: number;
  /**
   * The kept part of the frame; null keeps all of it. It may reach past the
   * frame, which adds empty space around the picture.
   */
  crop: Box | null;
  /** The colour behind the picture and in added space; null leaves it see-through. */
  fill: string | null;
  /** Each from -100 to 100, with 0 leaving the picture as it is. */
  brightness: number;
  contrast: number;
  saturation: number;
  shapes: Shape[];
}
export type Handle = "move" | "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

export const blankEdit = (): ImageEdit => ({
  turn: [1, 0, 0, 1],
  angle: 0,
  crop: null,
  fill: null,
  brightness: 0,
  contrast: 0,
  saturation: 0,
  shapes: [],
});
export const isBlank = (edit: ImageEdit) =>
  edit.turn.join() === "1,0,0,1" && !edit.angle && !edit.crop && !edit.fill &&
  !edit.brightness && !edit.contrast && !edit.saturation && !edit.shapes.length;

export const multiply = (left: Matrix, right: Matrix): Matrix => [
  left[0] * right[0] + left[2] * right[1],
  left[1] * right[0] + left[3] * right[1],
  left[0] * right[2] + left[2] * right[3],
  left[1] * right[2] + left[3] * right[3],
  left[0] * right[4] + left[2] * right[5] + left[4],
  left[1] * right[4] + left[3] * right[5] + left[5],
];
export function invert(matrix: Matrix): Matrix {
  const [a, b, c, d, e, f] = matrix, determinant = a * d - b * c;
  if (!determinant) throw new Error("This placement cannot be undone.");
  return [
    d / determinant,
    -b / determinant,
    -c / determinant,
    a / determinant,
    (c * f - d * e) / determinant,
    (b * e - a * f) / determinant,
  ];
}
export const place = (matrix: Matrix, x: number, y: number): [number, number] => [
  matrix[0] * x + matrix[2] * y + matrix[4],
  matrix[1] * x + matrix[3] * y + matrix[5],
];

/** How much longer a length becomes when a placement is applied. */
export const stretchOf = (matrix: Matrix) =>
  Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));

/** The frame's size: the source's, with the sides swapped after a quarter turn. */
export const frameSize = (source: Size, edit: ImageEdit): Size =>
  edit.turn[0] === 0
    ? { width: source.height, height: source.width }
    : { width: source.width, height: source.height };

/** How much a straightened picture is enlarged so that it still fills its frame. */
export function fillScale(frame: Size, angle: number) {
  const radians = Math.abs(angle) * Math.PI / 180;
  return Math.cos(radians) +
    Math.max(frame.width / frame.height, frame.height / frame.width) * Math.sin(radians);
}

/** Where each source point lands in the frame. */
export function toFrame(source: Size, edit: ImageEdit): Matrix {
  const frame = frameSize(source, edit), scale = fillScale(frame, edit.angle);
  const radians = edit.angle * Math.PI / 180;
  const cos = Math.cos(radians) * scale, sin = Math.sin(radians) * scale;
  const [a, b, c, d] = edit.turn;
  const linear = [cos * a - sin * b, sin * a + cos * b, cos * c - sin * d, sin * c + cos * d] as const;
  return [
    ...linear,
    frame.width / 2 - (linear[0] * source.width / 2 + linear[2] * source.height / 2),
    frame.height / 2 - (linear[1] * source.width / 2 + linear[3] * source.height / 2),
  ];
}

/** The size the edited picture comes out at, before any resizing. */
export function outputSize(source: Size, edit: ImageEdit): Size {
  const kept = edit.crop ?? frameSize(source, edit);
  return {
    width: Math.max(1, Math.round(kept.width)),
    height: Math.max(1, Math.round(kept.height)),
  };
}

/** A quarter turn, clockwise for 1 and anticlockwise for -1. The crop turns with the picture. */
export function turned(edit: ImageEdit, source: Size, direction: 1 | -1): ImageEdit {
  const frame = frameSize(source, edit), [a, b, c, d] = edit.turn;
  const crop = edit.crop;
  return {
    ...edit,
    turn: direction === 1 ? [-b, a, -d, c] : [b, -a, d, -c],
    crop: crop && (direction === 1
      ? { x: frame.height - crop.y - crop.height, y: crop.x, width: crop.height, height: crop.width }
      : { x: crop.y, y: frame.width - crop.x - crop.width, width: crop.height, height: crop.width }),
  };
}
/** Mirrors what is on screen, left to right or top to bottom. */
export function flipped(edit: ImageEdit, source: Size, axis: "horizontal" | "vertical"): ImageEdit {
  const frame = frameSize(source, edit), [a, b, c, d] = edit.turn;
  const crop = edit.crop;
  return {
    ...edit,
    turn: axis === "horizontal" ? [-a, b, -c, d] : [a, -b, c, -d],
    // A mirror image leans the other way.
    angle: -edit.angle || 0,
    crop: crop && (axis === "horizontal"
      ? { ...crop, x: frame.width - crop.x - crop.width }
      : { ...crop, y: frame.height - crop.y - crop.height }),
  };
}

/** The largest box of a given shape (width ÷ height) that fits the frame, centred on a point. */
export function shapedCrop(frame: Size, ratio: number, around?: Box): Box {
  let width = frame.width, height = width / ratio;
  if (height > frame.height) {
    height = frame.height;
    width = height * ratio;
  }
  if (around) {
    // Keep roughly the area already chosen instead of jumping back to full size.
    const area = Math.min(width * height, around.width * around.height);
    const fitted = Math.sqrt(area * ratio);
    if (fitted < width) {
      width = fitted;
      height = width / ratio;
    }
  }
  const centreX = around ? around.x + around.width / 2 : frame.width / 2;
  const centreY = around ? around.y + around.height / 2 : frame.height / 2;
  return {
    x: Math.min(frame.width - width, Math.max(0, centreX - width / 2)),
    y: Math.min(frame.height - height, Math.max(0, centreY - height / 2)),
    width,
    height,
  };
}

/** The smallest box of a given shape that holds the whole frame, centred on it. */
export function paddedCrop(frame: Size, ratio: number): Box {
  let width = frame.width, height = width / ratio;
  if (height < frame.height) {
    height = frame.height;
    width = height * ratio;
  }
  return { x: (frame.width - width) / 2, y: (frame.height - height) / 2, width, height };
}
/** How far the crop box may reach past the frame, keeping the result under `most` pixels. */
export function growLimit(frame: Size, most = Math.max(30e6, frame.width * frame.height * 3)): Box {
  let margin = Math.max(frame.width, frame.height);
  while (margin >= 1 && (frame.width + 2 * margin) * (frame.height + 2 * margin) > most) {
    margin /= 2;
  }
  if (margin < 1) margin = 0;
  return {
    x: -margin,
    y: -margin,
    width: frame.width + 2 * margin,
    height: frame.height + 2 * margin,
  };
}
/** The part of a box that lies inside another, or null when they do not meet. */
export function overlap(box: Box, limit: Box): Box | null {
  const left = Math.max(box.x, limit.x), top = Math.max(box.y, limit.y);
  const right = Math.min(box.x + box.width, limit.x + limit.width);
  const bottom = Math.min(box.y + box.height, limit.y + limit.height);
  return right > left && bottom > top
    ? { x: left, y: top, width: right - left, height: bottom - top }
    : null;
}
/** Whether a crop box reaches past the frame on any side. */
export const reachesPast = (box: Box | null, frame: Size, slack = 0.01) =>
  Boolean(box) &&
  (box!.x < -slack || box!.y < -slack || box!.x + box!.width > frame.width + slack ||
    box!.y + box!.height > frame.height + slack);

/**
 * Moves the crop box or one of its edges by a pointer movement, keeping it
 * inside `limit`, no smaller than `least`, and in shape when a ratio is set.
 * The limit is the frame for cropping, or a larger box when space may be added.
 */
export function draggedCrop(
  box: Box,
  handle: Handle,
  dx: number,
  dy: number,
  limit: Box,
  ratio = 0,
  least = 16,
): Box {
  const edgeLeft = limit.x, edgeTop = limit.y;
  const edgeRight = limit.x + limit.width, edgeBottom = limit.y + limit.height;
  if (handle === "move") {
    return {
      ...box,
      x: Math.min(edgeRight - box.width, Math.max(edgeLeft, box.x + dx)),
      y: Math.min(edgeBottom - box.height, Math.max(edgeTop, box.y + dy)),
    };
  }
  least = Math.min(least, limit.width, limit.height);
  let left = box.x, top = box.y, right = box.x + box.width, bottom = box.y + box.height;
  if (handle.includes("w")) left = Math.min(right - least, Math.max(edgeLeft, left + dx));
  if (handle.includes("e")) right = Math.max(left + least, Math.min(edgeRight, right + dx));
  if (handle.includes("n")) top = Math.min(bottom - least, Math.max(edgeTop, top + dy));
  if (handle.includes("s")) bottom = Math.max(top + least, Math.min(edgeBottom, bottom + dy));
  if (!ratio) return { x: left, y: top, width: right - left, height: bottom - top };

  // With a fixed shape the dragged edge decides one side and the other follows,
  // anchored at the opposite corner or, for a single edge, at the middle.
  const sideways = handle === "e" || handle === "w";
  const anchorX = handle.includes("w") ? right : handle.includes("e") ? left : (left + right) / 2;
  const anchorY = handle.includes("n") ? bottom : handle.includes("s") ? top : (top + bottom) / 2;
  const roomX = handle.includes("w")
    ? anchorX - edgeLeft
    : handle.includes("e")
    ? edgeRight - anchorX
    : 2 * Math.min(anchorX - edgeLeft, edgeRight - anchorX);
  const roomY = handle.includes("n")
    ? anchorY - edgeTop
    : handle.includes("s")
    ? edgeBottom - anchorY
    : 2 * Math.min(anchorY - edgeTop, edgeBottom - anchorY);
  let width = sideways || handle.length === 2 && (right - left) / ratio >= bottom - top
    ? right - left
    : (bottom - top) * ratio;
  width = Math.max(least * Math.max(1, ratio), Math.min(width, roomX, roomY * ratio));
  width = Math.min(width, roomX, roomY * ratio);
  const height = width / ratio;
  return {
    x: handle.includes("w") ? anchorX - width : handle.includes("e") ? anchorX : anchorX - width / 2,
    y: handle.includes("n") ? anchorY - height : handle.includes("s") ? anchorY : anchorY - height / 2,
    width,
    height,
  };
}

const boxed = (shape: Shape) =>
  shape.kind !== "pen" && shape.kind !== "text" && shape.kind !== "line" && shape.kind !== "arrow";
/** The smallest upright box around a drawing, in the units it was drawn in. */
export function shapeBounds(shape: Shape, measure: Measure): Box {
  if (shape.kind === "text") {
    const lines = shape.text.split("\n");
    return {
      x: shape.at[0],
      y: shape.at[1],
      width: Math.max(shape.width * 0.5, ...lines.map((line) => measure(line, shape.width))),
      height: lines.length * shape.width * 1.2,
    };
  }
  const points = shape.kind === "pen" ? shape.points : [...shape.start, ...shape.end];
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let index = 0; index < points.length; index += 2) {
    left = Math.min(left, points[index]!);
    right = Math.max(right, points[index]!);
    top = Math.min(top, points[index + 1]!);
    bottom = Math.max(bottom, points[index + 1]!);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
/** The points a drawing can be reshaped by. A line has its two ends, anything else its corners. */
export function shapeGrips(shape: Shape, measure: Measure): [Grip, number, number][] {
  if (shape.kind === "line" || shape.kind === "arrow") {
    return [["start", ...shape.start], ["end", ...shape.end]];
  }
  const { x, y, width, height } = shapeBounds(shape, measure);
  return [["nw", x, y], ["ne", x + width, y], ["se", x + width, y + height], ["sw", x, y + height]];
}
function reach(x: number, y: number, x1: number, y1: number, x2: number, y2: number) {
  const dx = x2 - x1, dy = y2 - y1, length = dx * dx + dy * dy;
  const along = length ? Math.min(1, Math.max(0, ((x - x1) * dx + (y - y1) * dy) / length)) : 0;
  return Math.hypot(x - x1 - along * dx, y - y1 - along * dy);
}
/** Whether a point touches a drawing, give or take `slack`. */
export function hitShape(shape: Shape, x: number, y: number, slack: number, measure: Measure) {
  if (shape.kind === "pen") {
    const points = shape.points, near = shape.width / 2 + slack;
    if (points.length === 2) return Math.hypot(x - points[0]!, y - points[1]!) <= near;
    for (let index = 2; index < points.length; index += 2) {
      if (reach(x, y, points[index - 2]!, points[index - 1]!, points[index]!, points[index + 1]!) <= near) {
        return true;
      }
    }
    return false;
  }
  if (shape.kind === "line" || shape.kind === "arrow") {
    return reach(x, y, ...shape.start, ...shape.end) <= shape.width / 2 + slack;
  }
  const box = shapeBounds(shape, measure);
  const edge = slack + (shape.kind === "box" || shape.kind === "ellipse" ? shape.width / 2 : 0);
  return x >= box.x - edge && x <= box.x + box.width + edge &&
    y >= box.y - edge && y <= box.y + box.height + edge;
}
export function movedShape(shape: Shape, dx: number, dy: number): Shape {
  if (shape.kind === "pen") {
    return { ...shape, points: shape.points.map((value, index) => value + (index % 2 ? dy : dx)) };
  }
  if (shape.kind === "text") return { ...shape, at: [shape.at[0] + dx, shape.at[1] + dy] };
  return {
    ...shape,
    start: [shape.start[0] + dx, shape.start[1] + dy],
    end: [shape.end[0] + dx, shape.end[1] + dy],
  };
}
/**
 * A drawing with one grip dragged to a point. The opposite corner stays where
 * it is. Text keeps its proportions and changes letter height instead, never
 * below `least`.
 */
export function resizedShape(
  shape: Shape,
  grip: Grip,
  x: number,
  y: number,
  measure: Measure,
  least = 1,
): Shape {
  if (shape.kind === "line" || shape.kind === "arrow") {
    return grip === "start" ? { ...shape, start: [x, y] } : grip === "end" ? { ...shape, end: [x, y] } : shape;
  }
  if (grip === "start" || grip === "end") return shape;
  const box = shapeBounds(shape, measure);
  const anchorX = grip.includes("w") ? box.x + box.width : box.x;
  const anchorY = grip.includes("n") ? box.y + box.height : box.y;
  if (boxed(shape)) return { ...shape, start: [anchorX, anchorY], end: [x, y] } as Shape;
  if (shape.kind === "text") {
    const wanted = Math.max(
      Math.abs(x - anchorX) / (box.width || 1),
      Math.abs(y - anchorY) / (box.height || 1),
    );
    const factor = Math.max(wanted, least / shape.width);
    return {
      ...shape,
      width: shape.width * factor,
      at: [
        grip.includes("w") ? anchorX - box.width * factor : anchorX,
        grip.includes("n") ? anchorY - box.height * factor : anchorY,
      ],
    };
  }
  if (shape.kind !== "pen") return shape;
  // A stroke is stretched between the fixed corner and the dragged one.
  const fromX = grip.includes("w") ? box.x : box.x + box.width;
  const fromY = grip.includes("n") ? box.y : box.y + box.height;
  const scaleX = box.width > 1e-6 ? (x - anchorX) / (fromX - anchorX) : 1;
  const scaleY = box.height > 1e-6 ? (y - anchorY) / (fromY - anchorY) : 1;
  return {
    ...shape,
    points: shape.points.map((value, index) =>
      index % 2 ? anchorY + (value - anchorY) * scaleY : anchorX + (value - anchorX) * scaleX
    ),
  };
}

/** Applies brightness, contrast and saturation to RGBA pixels in place. */
export function adjustPixels(
  pixels: Uint8ClampedArray,
  brightness: number,
  contrast: number,
  saturation: number,
) {
  if (!brightness && !contrast && !saturation) return;
  const gain = 1 + brightness / 100, slope = 1 + contrast / 100, colour = 1 + saturation / 100;
  const table = new Uint8ClampedArray(256);
  for (let value = 0; value < 256; value++) {
    table[value] = (value * gain - 128) * slope + 128;
  }
  for (let index = 0; index < pixels.length; index += 4) {
    const red = table[pixels[index]!]!, green = table[pixels[index + 1]!]!, blue = table[pixels[index + 2]!]!;
    if (saturation) {
      const grey = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      pixels[index] = grey + (red - grey) * colour;
      pixels[index + 1] = grey + (green - grey) * colour;
      pixels[index + 2] = grey + (blue - grey) * colour;
    } else {
      pixels[index] = red;
      pixels[index + 1] = green;
      pixels[index + 2] = blue;
    }
  }
}

const number = (value: unknown, low: number, high: number) =>
  typeof value === "number" && Number.isFinite(value) && value >= low && value <= high;
/** Whether a value is an edit this module produced, for anything read back from storage or history. */
export function validEdit(value: unknown): value is ImageEdit {
  const edit = value as ImageEdit;
  return Boolean(edit) && typeof edit === "object" &&
    Array.isArray(edit.turn) && edit.turn.length === 4 &&
    edit.turn.every((entry) => [-1, 0, 1].includes(entry)) &&
    Math.abs(edit.turn[0] * edit.turn[3] - edit.turn[1] * edit.turn[2]) === 1 &&
    number(edit.angle, -45, 45) &&
    [edit.brightness, edit.contrast, edit.saturation].every((entry) => number(entry, -100, 100)) &&
    (edit.crop === null ||
      [edit.crop?.x, edit.crop?.y].every((entry) => number(entry, -1e5, 1e5)) &&
        [edit.crop?.width, edit.crop?.height].every((entry) => number(entry, 1, 1e5))) &&
    (edit.fill === null || typeof edit.fill === "string" && /^#[0-9a-f]{6}$/i.test(edit.fill)) &&
    Array.isArray(edit.shapes);
}
