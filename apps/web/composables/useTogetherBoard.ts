import type * as Y from "yjs";
import {
  byDepth,
  extendStroke,
  imageType,
  newId,
  patchShape,
  readShape,
  shapesOf,
  writeShape,
  type Shape,
  type ShapeInput,
} from "~/utils/together/model";
import type { TogetherRoomState } from "./useTogetherRoom";

export const MOST_SHAPES = 4000;
export type ShapePatch = Parameters<typeof patchShape>[2];

/** What a copy of a shape is made from. */
export const copyOf = (shape: Shape): ShapeInput => ({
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
});

/**
 * One board of a room: its shapes as they are right now, and the changes a
 * person can make to them. Every change goes through here, so it is marked as
 * this person's and can be undone by them alone.
 */
export function useTogetherBoard(room: TogetherRoomState, id: string) {
  const stored = shapesOf(room.doc, id);
  const history = room.historyOf(id);
  const known = new Map<string, Shape>();
  const shapes = shallowRef<Shape[]>([]);
  const canUndo = ref(false), canRedo = ref(false);

  function reread(ids?: Iterable<string>) {
    if (!stored) return;
    for (const key of ids ?? stored.keys()) {
      const shape = readShape(key, stored.get(key));
      if (shape) known.set(key, shape);
      else known.delete(key);
    }
    shapes.value = [...known.values()].sort(byDepth);
  }
  const observe = (events: Y.YEvent<any>[]) => {
    const changed = new Set<string>();
    for (const event of events) {
      if (event.target === stored) {
        for (const key of (event as Y.YMapEvent<unknown>).keysChanged) changed.add(key);
      } else changed.add(String(event.path[0]));
    }
    reread(changed);
  };
  const flags = () => {
    canUndo.value = Boolean(history?.canUndo());
    canRedo.value = Boolean(history?.canRedo());
  };
  stored?.observeDeep(observe);
  for (const name of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const) {
    history?.on(name, flags);
  }
  reread();
  flags();

  // One picture address per image shape, made once and released when the shape goes.
  const pictures = new Map<string, { bytes: Uint8Array; url: string }>();
  function hrefOf(shape: Shape): string {
    if (!shape.image) return "";
    const held = pictures.get(shape.id);
    if (held?.bytes === shape.image) return held.url;
    if (held) URL.revokeObjectURL(held.url);
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(shape.image)], { type: imageType(shape.image) }),
    );
    pictures.set(shape.id, { bytes: shape.image, url });
    return url;
  }
  watch(shapes, () => {
    for (const [key, held] of pictures) {
      if (!known.has(key)) {
        URL.revokeObjectURL(held.url);
        pictures.delete(key);
      }
    }
  });

  /** Marks the start of one thing a person does; everything until the next start undoes together. */
  const begin = () => history?.stopCapturing();
  const change = (work: (shapes: Y.Map<Y.Map<unknown>>) => void) => {
    if (stored) room.doc.transact(() => work(stored), room.origin);
  };
  const front = () => shapes.value.reduce((most, shape) => Math.max(most, shape.z), 0);
  const back = () => shapes.value.reduce((least, shape) => Math.min(least, shape.z), 0);

  /** Adds shapes in front of everything. Returns their IDs; none when the board is full. */
  function create(inputs: ShapeInput[]): string[] {
    if (!stored || known.size + inputs.length > MOST_SHAPES) return [];
    const ids = inputs.map(() => newId());
    const top = front();
    change((map) =>
      inputs.forEach((input, index) =>
        writeShape(map, ids[index]!, {
          ...input,
          z: top + 1 + index,
          by: room.me.value?.id ?? "",
        })
      )
    );
    return ids;
  }
  function patch(patches: Iterable<readonly [string, ShapePatch]>) {
    change((map) => {
      for (const [key, value] of patches) patchShape(map, key, value);
    });
  }
  function remove(ids: string[]) {
    change((map) => ids.forEach((key) => map.delete(key)));
  }
  function extend(key: string, points: number[]) {
    let grown = false;
    change((map) => (grown = extendStroke(map, key, points)));
    return grown;
  }
  function restack(ids: string[], where: "front" | "back") {
    const ordered = shapes.value.filter((shape) => ids.includes(shape.id));
    const base = where === "front" ? front() + 1 : back() - ordered.length;
    patch(ordered.map((shape, index) => [shape.id, { z: base + index }] as const));
  }

  onBeforeUnmount(() => {
    stored?.unobserveDeep(observe);
    for (const name of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const) {
      history?.off(name, flags);
    }
    for (const held of pictures.values()) URL.revokeObjectURL(held.url);
  });

  return {
    shapes,
    canUndo,
    canRedo,
    hrefOf,
    begin,
    create,
    patch,
    remove,
    extend,
    restack,
    undo: () => history?.undo(),
    redo: () => history?.redo(),
  };
}
