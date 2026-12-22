import * as Y from "yjs";
import type { TogetherPerson } from "./protocol";

/**
 * What a shared room holds, as one Yjs document:
 *
 *   items: Map<id, Map>        the boards and documents, each with
 *     kind, title, order
 *     shapes: Map<id, Map>     a board's shapes
 *     body: XmlFragment        a document's rich text
 *
 * Everything read from it may have been written by someone else's browser, so
 * the readers here check every value and fall back to something harmless.
 */

export type ItemKind = "board" | "doc";
export interface RoomItem {
  id: string;
  kind: ItemKind;
  title: string;
  order: number;
}
export const TITLE_LENGTH = 60;

export const itemsOf = (doc: Y.Doc) => doc.getMap<Y.Map<unknown>>("items");

const finite = (value: unknown, fallback = 0, limit = 1e7) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(-limit, Math.min(limit, value))
    : fallback;
const string = (value: unknown, length: number) =>
  typeof value === "string" ? value.slice(0, length) : "";

export const newId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  let id = "";
  for (const byte of bytes) id += byte.toString(36).padStart(2, "0");
  return id;
};

/** The room's boards and documents in their shown order. */
export function listItems(doc: Y.Doc): RoomItem[] {
  const list: RoomItem[] = [];
  itemsOf(doc).forEach((item, id) => {
    if (!(item instanceof Y.Map)) return;
    const kind = item.get("kind");
    if (kind !== "board" && kind !== "doc") return;
    if (kind === "board" && !(item.get("shapes") instanceof Y.Map)) return;
    if (kind === "doc" && !(item.get("body") instanceof Y.XmlFragment)) return;
    list.push({
      id,
      kind,
      title: string(item.get("title"), TITLE_LENGTH).trim() ||
        (kind === "board" ? "Board" : "Document"),
      order: finite(item.get("order")),
    });
  });
  return list.sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

function build(kind: ItemKind, title: string, order: number) {
  const item = new Y.Map<unknown>();
  item.set("kind", kind);
  item.set("title", title);
  item.set("order", order);
  if (kind === "board") item.set("shapes", new Y.Map());
  else item.set("body", new Y.XmlFragment());
  return item;
}

/** "Board", "Board 2", "Board 3": the first name of its kind not in use. */
export function nextTitle(items: RoomItem[], kind: ItemKind) {
  const base = kind === "board" ? "Board" : "Document";
  const taken = new Set(items.map((item) => item.title));
  for (let number = 1;; number++) {
    const title = number === 1 ? base : `${base} ${number}`;
    if (!taken.has(title)) return title;
  }
}

/** Adds a board or a document at the end. Returns its ID, or nothing when the room has enough. */
export function addItem(
  doc: Y.Doc,
  kind: ItemKind,
  options: { title?: string; most?: number; origin?: unknown } = {},
): string | undefined {
  const items = listItems(doc);
  if (items.length >= (options.most ?? Infinity)) return;
  const id = newId();
  const title = string(options.title, TITLE_LENGTH).trim() || nextTitle(items, kind);
  doc.transact(() => {
    itemsOf(doc).set(id, build(kind, title, (items.at(-1)?.order ?? 0) + 1));
  }, options.origin);
  return id;
}

export function renameItem(doc: Y.Doc, id: string, title: string, origin?: unknown) {
  const item = itemsOf(doc).get(id);
  const next = title.trim().slice(0, TITLE_LENGTH);
  if (item instanceof Y.Map && next && item.get("title") !== next) {
    doc.transact(() => item.set("title", next), origin);
  }
}

export function removeItem(doc: Y.Doc, id: string, origin?: unknown) {
  if (itemsOf(doc).has(id)) doc.transact(() => itemsOf(doc).delete(id), origin);
}

/**
 * Gives a new room its first board and document. The IDs are fixed, so two
 * people arriving at the same moment end up with one of each, not two.
 */
export function seedRoom(doc: Y.Doc, origin?: unknown) {
  if (itemsOf(doc).size) return;
  doc.transact(() => {
    itemsOf(doc).set("board-1", build("board", "Board", 1));
    itemsOf(doc).set("doc-1", build("doc", "Document", 2));
  }, origin);
}

export function shapesOf(doc: Y.Doc, id: string): Y.Map<Y.Map<unknown>> | undefined {
  const shapes = itemsOf(doc).get(id)?.get("shapes");
  return shapes instanceof Y.Map ? shapes as Y.Map<Y.Map<unknown>> : undefined;
}
export function bodyOf(doc: Y.Doc, id: string): Y.XmlFragment | undefined {
  const body = itemsOf(doc).get(id)?.get("body");
  return body instanceof Y.XmlFragment ? body : undefined;
}

// Shapes

export const shapeTypes = [
  "pen",
  "rect",
  "ellipse",
  "line",
  "arrow",
  "text",
  "note",
  "image",
] as const;
export type ShapeType = (typeof shapeTypes)[number];

/** Colours for strokes, text and notes. The first is the default ink. */
export const boardColours = [
  "#f0f0e9",
  "#ff7810",
  "#ff66e0",
  "#7a7dff",
  "#4cc2ff",
  "#3ecf8e",
  "#ffd166",
  "#ff6b6b",
] as const;
export const NOTE_COLOUR = "#ffd166";
/** Stroke widths and text sizes for the three sizes a shape can have. */
export const strokeWidths = [2, 4, 8] as const;
export const textSizes = [16, 24, 40] as const;
export const noteTextSizes = [14, 18, 24] as const;

export const TEXT_LENGTH = 4000;
export const POINT_COUNT = 20_000;

export interface Shape {
  id: string;
  type: ShapeType;
  /** Top-left corner; for a line or arrow, its start. */
  x: number;
  y: number;
  /** Size; for a line or arrow, the way to its end, which may be negative. */
  w: number;
  h: number;
  /** Stacking order; higher is in front. */
  z: number;
  color: string;
  /** Whether the inside is tinted (rectangles and ellipses). */
  fill: boolean;
  /** 1, 2 or 3: small, medium or large stroke or text. */
  size: 1 | 2 | 3;
  text: string;
  /** Pen only: x and y in turn, in tenths, relative to where the stroke began. */
  points: number[];
  /** Pen only: the top-left corner of the points as drawn, in board units. */
  ox: number;
  oy: number;
  /** Pen only: the size of the points as drawn; a stroke still being drawn has none. */
  nw: number;
  nh: number;
  /** Image only. */
  image: Uint8Array | null;
  /** Who made it. */
  by: string;
}

const colour = (value: unknown, fallback: string) =>
  typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback;

/** Reads one shape, or nothing when it is not a shape at all. */
export function readShape(id: string, map: unknown): Shape | undefined {
  if (!(map instanceof Y.Map)) return;
  const type = map.get("t");
  if (!shapeTypes.includes(type as ShapeType)) return;
  const size = map.get("s");
  const shape: Shape = {
    id,
    type: type as ShapeType,
    x: finite(map.get("x")),
    y: finite(map.get("y")),
    w: finite(map.get("w")),
    h: finite(map.get("h")),
    z: finite(map.get("z")),
    color: colour(map.get("c"), type === "note" ? NOTE_COLOUR : boardColours[0]),
    fill: map.get("f") === true,
    size: size === 1 || size === 3 ? size : 2,
    text: string(map.get("text"), TEXT_LENGTH),
    points: [],
    ox: 0,
    oy: 0,
    nw: 0,
    nh: 0,
    image: null,
    by: string(map.get("by"), 40),
  };
  if (shape.type === "pen") {
    const points = map.get("pts");
    if (points instanceof Y.Array) {
      const flat = points.toArray() as unknown[];
      const count = Math.min(flat.length - (flat.length % 2), POINT_COUNT);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let index = 0; index < count; index += 2) {
        const px = finite(flat[index]) / 10, py = finite(flat[index + 1]) / 10;
        shape.points.push(px, py);
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      if (count) {
        shape.ox = minX;
        shape.oy = minY;
        shape.nw = maxX - minX;
        shape.nh = maxY - minY;
      }
    }
  } else if (shape.type !== "line" && shape.type !== "arrow") {
    shape.w = Math.abs(shape.w);
    shape.h = Math.abs(shape.h);
  }
  if (shape.type === "image") {
    const bytes = map.get("img");
    if (!(bytes instanceof Uint8Array) || !imageType(bytes)) return;
    shape.image = bytes;
  }
  return shape;
}

/** A board's shapes, back to front. */
export function readShapes(shapes: Y.Map<Y.Map<unknown>>): Shape[] {
  const list: Shape[] = [];
  shapes.forEach((map, id) => {
    const shape = readShape(id, map);
    if (shape) list.push(shape);
  });
  return list.sort(byDepth);
}
export const byDepth = (a: Shape, b: Shape) => a.z - b.z || (a.id < b.id ? -1 : 1);

export type ShapeInput = Partial<Omit<Shape, "id" | "ox" | "oy" | "nw" | "nh">> & {
  type: ShapeType;
};
const fields: [keyof ShapeInput, string][] = [
  ["x", "x"],
  ["y", "y"],
  ["w", "w"],
  ["h", "h"],
  ["z", "z"],
  ["color", "c"],
  ["fill", "f"],
  ["size", "s"],
  ["text", "text"],
  ["by", "by"],
];

/** Builds the stored form of a new shape. Call inside a transaction. */
export function writeShape(shapes: Y.Map<Y.Map<unknown>>, id: string, input: ShapeInput) {
  const map = new Y.Map<unknown>();
  map.set("t", input.type);
  for (const [field, key] of fields) {
    if (input[field] !== undefined) map.set(key, input[field]);
  }
  if (input.type === "pen") {
    const points = new Y.Array<number>();
    if (input.points?.length) points.push(input.points.map((value) => Math.round(value * 10)));
    map.set("pts", points);
  }
  if (input.type === "image" && input.image) map.set("img", input.image);
  shapes.set(id, map);
  return map;
}

/** Changes some of a shape's stored values. Call inside a transaction. */
export function patchShape(
  shapes: Y.Map<Y.Map<unknown>>,
  id: string,
  patch: Partial<Pick<Shape, "x" | "y" | "w" | "h" | "z" | "color" | "fill" | "size" | "text">>,
) {
  const map = shapes.get(id);
  if (!(map instanceof Y.Map)) return;
  for (const [field, key] of fields) {
    const value = patch[field as keyof typeof patch];
    if (value !== undefined && map.get(key) !== value) map.set(key, value);
  }
}

/** Adds points to a stroke being drawn, in board units relative to its start. */
export function extendStroke(shapes: Y.Map<Y.Map<unknown>>, id: string, points: number[]) {
  const stored = shapes.get(id)?.get("pts");
  if (!(stored instanceof Y.Array) || stored.length + points.length > POINT_COUNT) return false;
  stored.push(points.map((value) => Math.round(value * 10)));
  return true;
}

/** The kind of picture these bytes are, when it is one a board accepts. */
export function imageType(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | undefined {
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
  ) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
}

// Presence

export interface Presence {
  clientId: number;
  user: TogetherPerson;
  /** The board or document they have open. */
  view: string;
  /** Where their pointer is on that board. */
  pointer: { x: number; y: number } | null;
  /** The shapes they have selected there. */
  picked: string[];
}

/** Reads one person's presence as relayed, or nothing when it is unusable. */
export function readPresence(clientId: number, state: unknown): Presence | undefined {
  if (!state || typeof state !== "object") return;
  const { user, view, pointer, picked } = state as Record<string, any>;
  if (!user || typeof user.id !== "string" || typeof user.name !== "string") return;
  return {
    clientId,
    user: {
      id: user.id.slice(0, 40),
      name: user.name.slice(0, 40) || "Someone",
      avatar: typeof user.avatar === "string" &&
          /^https:\/\/cdn\.discordapp\.com\/avatars\/\d+\/[\w]+\.webp\?size=\d+$/.test(user.avatar)
        ? user.avatar
        : null,
      color: colour(user.color, "#a7aaa5"),
    },
    view: string(view, 40),
    pointer: pointer && typeof pointer === "object" && Number.isFinite(pointer.x) &&
        Number.isFinite(pointer.y)
      ? { x: finite(pointer.x), y: finite(pointer.y) }
      : null,
    picked: Array.isArray(picked)
      ? picked.filter((id) => typeof id === "string").slice(0, 50).map((id) => id.slice(0, 40))
      : [],
  };
}

/** One entry per person, however many devices they have open. */
export function uniquePeople(presences: Presence[]): TogetherPerson[] {
  const seen = new Map<string, TogetherPerson>();
  for (const presence of presences) {
    if (!seen.has(presence.user.id)) seen.set(presence.user.id, presence.user);
  }
  return [...seen.values()];
}

export const initials = (name: string) =>
  name.split(/\s+/).map((word) => [...word][0] ?? "").join("").slice(0, 2).toUpperCase() || "?";
