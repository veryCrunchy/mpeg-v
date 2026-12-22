import * as Y from "yjs";
import {
  imageType,
  POINT_COUNT,
  readShapes,
  shapeTypes,
  TITLE_LENGTH,
  writeShape,
  type Shape,
  type ShapeInput,
  type ShapeType,
} from "./model";

/**
 * A board as a file, so it can leave a room and be worked on again later.
 * It is JSON, to stay readable by other programs:
 *
 *   { "format": "mpeg-v-board", "version": 1, "title": "Board",
 *     "shapes": [{ "type": "rect", "x": 0, "y": 0, "w": 120, "h": 80, ... }] }
 *
 * Shapes are listed back to front. A pen stroke has `points` (x and y in
 * turn, relative to its start) and a picture has `image` (Base64). Who drew
 * what is left out. A file may come from anywhere, so reading one keeps only
 * what the board itself would accept.
 *
 * A board too large for where it is going is written as several files. Each
 * is a board file in its own right, holding a run of the shapes, and says
 * which part it is: "part": { "set": "k3f9…", "index": 2, "of": 3 }. Parts
 * of one set go back together in any order.
 */

export const BOARD_FORMAT = "mpeg-v-board";
export const BOARD_VERSION = 1;
export const BOARD_EXTENSION = "mvboard";
export const BOARD_TYPE = "application/json";
/** A full room is 16 MiB, and Base64 makes pictures a third larger. */
export const BOARD_FILE_BYTES = 24 * 1024 * 1024;

const round = (value: number) => Math.round(value * 100) / 100;

function toBase64(bytes: Uint8Array) {
  let text = "";
  for (let from = 0; from < bytes.length; from += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(from, from + 0x8000));
  }
  return btoa(text);
}
function fromBase64(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4) return;
  try {
    const decoded = atob(text);
    const bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index);
    return bytes;
  } catch {
    return;
  }
}

const shapeText = (shape: Shape) =>
  JSON.stringify({
    type: shape.type,
    x: round(shape.x),
    y: round(shape.y),
    w: round(shape.w),
    h: round(shape.h),
    color: shape.color,
    size: shape.size,
    ...(shape.fill ? { fill: true } : {}),
    ...(shape.text ? { text: shape.text } : {}),
    ...(shape.type === "pen" ? { points: shape.points.map((value) => Math.round(value * 10) / 10) } : {}),
    ...(shape.image ? { image: toBase64(shape.image) } : {}),
  });
const fileText = (title: string, shapes: string[], part?: BoardPart) =>
  `{"format":${JSON.stringify(BOARD_FORMAT)},"version":${BOARD_VERSION},"title":${JSON.stringify(title)},${
    part ? `"part":${JSON.stringify(part)},` : ""
  }"shapes":[${shapes.join(",")}]}`;
const encoder = new TextEncoder();
/** Room for everything in a file that is not a shape. */
const HEAD_BYTES = 512;

/** Which piece of a board a file holds, when the board was written as several. */
export interface BoardPart {
  /** The same for every part of one board as it was written. */
  set: string;
  /** Counted from 1. */
  index: number;
  of: number;
}

/** Writes a board's shapes, given back to front, as the text of a board file. */
export function writeBoardFile(title: string, shapes: Shape[]): string {
  return fileText(title, shapes.map(shapeText));
}

/**
 * Writes a board as one file, or as several when it does not fit: the first
 * may be up to `first` bytes and each one after it up to `rest`. A shape
 * larger than a whole file still gets a file to itself.
 */
export function writeBoardFiles(
  title: string,
  shapes: Shape[],
  room: { first: number; rest: number },
  set: string,
): string[] {
  const groups: string[][] = [[]];
  let used = HEAD_BYTES;
  for (const shape of shapes) {
    const text = shapeText(shape), size = encoder.encode(text).length + 1;
    const most = groups.length === 1 ? room.first : room.rest;
    if (used + size > most && groups.at(-1)!.length) {
      groups.push([]);
      used = HEAD_BYTES;
    }
    groups.at(-1)!.push(text);
    used += size;
  }
  return groups.length === 1
    ? [fileText(title, groups[0]!)]
    : groups.map((group, index) => fileText(title, group, { set, index: index + 1, of: groups.length }));
}

export interface BoardFileLimits {
  /** How many shapes one board holds. */
  shapes: number;
  /** The largest picture a board takes. */
  imageBytes: number;
}
export interface OpenedBoard {
  title: string;
  /** Back to front, ready to be added to a board. */
  shapes: ShapeInput[];
  /** How many entries of the file were left out. */
  skipped: number;
  /** The size of all pictures together. */
  imageBytes: number;
  /** Set when the file holds one part of a board. */
  part?: BoardPart;
}
/** The most parts a board is ever written as, and so the most that are read. */
export const MOST_PARTS = 64;

/**
 * Reads a board file. Throws a message fit to show when it is not one;
 * single shapes that are broken, too large or one too many are left out.
 */
export function readBoardFile(source: string, limits: BoardFileLimits): OpenedBoard {
  let file: any;
  try {
    file = JSON.parse(source);
  } catch {
    throw new Error("This is not a board file.");
  }
  if (!file || file.format !== BOARD_FORMAT || !Array.isArray(file.shapes)) {
    throw new Error("This is not a board file.");
  }
  if (!Number.isInteger(file.version) || file.version < 1) throw new Error("This is not a board file.");
  if (file.version > BOARD_VERSION) {
    throw new Error("This board was saved by a newer MPEG-V and cannot be opened here.");
  }
  // The shapes pass through the room's own stored form, so everything the
  // board does to values it cannot trust is done to these too.
  const scratch = new Y.Doc();
  const stored = scratch.getMap<Y.Map<unknown>>("shapes");
  let skipped = 0, imageBytes = 0, kept = 0;
  scratch.transact(() => {
    for (const raw of file.shapes as unknown[]) {
      const entry = raw && typeof raw === "object" ? raw as Record<string, unknown> : undefined;
      if (!entry || !shapeTypes.includes(entry.type as ShapeType) || kept >= limits.shapes) {
        skipped++;
        continue;
      }
      const type = entry.type as ShapeType;
      const input: Record<string, unknown> = {
        type,
        x: entry.x,
        y: entry.y,
        w: entry.w,
        h: entry.h,
        z: kept,
        color: entry.color,
        fill: entry.fill,
        size: entry.size,
        text: entry.text,
      };
      if (type === "pen") {
        const points = Array.isArray(entry.points)
          ? entry.points.slice(0, POINT_COUNT).filter((value) =>
            typeof value === "number" && Number.isFinite(value)
          )
          : [];
        if (points.length < 2) {
          skipped++;
          continue;
        }
        input.points = points;
      }
      if (type === "image") {
        const bytes = typeof entry.image === "string" && entry.image.length <= limits.imageBytes * 1.4
          ? fromBase64(entry.image)
          : undefined;
        if (!bytes?.length || bytes.length > limits.imageBytes || !imageType(bytes)) {
          skipped++;
          continue;
        }
        input.image = bytes;
        imageBytes += bytes.length;
      }
      writeShape(stored, String(kept).padStart(6, "0"), input as unknown as ShapeInput);
      kept++;
    }
  });
  const shapes = readShapes(stored).map((shape): ShapeInput => ({
    type: shape.type,
    x: shape.x,
    y: shape.y,
    w: shape.w,
    h: shape.h,
    color: shape.color,
    fill: shape.fill,
    size: shape.size,
    text: shape.text,
    points: shape.points,
    image: shape.image ?? undefined,
  }));
  scratch.destroy();
  const part = file.part && typeof file.part === "object" ? file.part : undefined;
  const whole = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 &&
    (value as number) <= MOST_PARTS;
  return {
    ...(part && typeof part.set === "string" && /^[a-z0-9]{6,40}$/.test(part.set) &&
        whole(part.index) && whole(part.of) && part.index <= part.of && part.of > 1
      ? { part: { set: part.set, index: part.index, of: part.of } }
      : {}),
    title: typeof file.title === "string" ? file.title.trim().slice(0, TITLE_LENGTH) : "",
    shapes,
    skipped: skipped + (kept - shapes.length),
    imageBytes,
  };
}
