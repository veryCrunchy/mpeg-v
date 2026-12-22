<script lang="ts">
// Where each board was last looked at, kept while the page stays open.
const places = new Map<string, { x: number; y: number; zoom: number }>();
</script>

<script setup lang="ts">
import {
  BringToFront,
  Circle,
  CopyPlus,
  Hand,
  ImagePlus,
  Maximize,
  Minus,
  MousePointer2,
  MoveUpRight,
  PaintBucket,
  Pencil,
  Redo2,
  SendToBack,
  Square,
  StickyNote,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-vue-next";
import BoardShape from "./BoardShape";
import {
  boardSvg,
  boundsOf,
  boxFrom,
  clampZoom,
  fitView,
  FONT,
  fontOf,
  NOTE_INK,
  NOTE_PADDING,
  overlaps,
  pick,
  remap,
  resizeBox,
  snapAngle,
  textLayout,
  toBoard,
  toScreen,
  unionOf,
  zoomAt,
  type Box,
  type Handle,
  type Point,
  type View,
} from "~/utils/together/board";
import {
  createMeasure,
  dataUrl,
  pdfPages,
  shrinkImage,
  svgToPng,
  type BoardImage,
} from "~/utils/together/image";
import {
  boardColours,
  imageType,
  NOTE_COLOUR,
  TEXT_LENGTH,
  type Shape,
  type ShapeInput,
} from "~/utils/together/model";
import { copyOf, MOST_SHAPES, type ShapePatch } from "~/composables/useTogetherBoard";
import type { TogetherRoomState } from "~/composables/useTogetherRoom";

type Tool = "select" | "hand" | "pen" | "rect" | "ellipse" | "arrow" | "line" | "text" | "note";
type Gesture =
  & { pointer: number }
  & (
    | { kind: "pan"; from: Point; view: View }
    | { kind: "pinch"; distance: number; anchor: Point; zoom: number }
    | { kind: "draw"; shape: string; start: Point; last: Point }
    | { kind: "make"; type: Tool; shape: string; start: Point }
    | { kind: "place"; from: Point }
    | { kind: "move"; from: Point; originals: Map<string, Point>; moved: boolean; hit: string; held: boolean }
    | { kind: "resize"; from: Point; handle: Handle; box: Box; originals: Shape[] }
    | { kind: "end"; from: Point; which: "start" | "end"; original: Shape }
    | { kind: "marquee"; from: Point; base: string[] }
  );

const props = defineProps<{ room: TogetherRoomState; id: string }>();
/** Files dropped here that a board cannot show, for the room to open another way. */
const emit = defineEmits<{ files: [files: File[]] }>();

const board = useTogetherBoard(props.room, props.id);
const { shapes } = board;
const measure = createMeasure();

const tool = ref<Tool>("select");
const colour = ref<string>(boardColours[0]);
const size = ref<1 | 2 | 3>(2);
const fill = ref(false);
const selected = ref<string[]>([]);
const editing = ref("");
const marquee = ref<Box | null>(null);
const note = ref("");
const busy = ref(false);
const grabbing = ref(false);
const coarse = ref(false);
const surface = ref<HTMLElement>();
const editor = ref<HTMLTextAreaElement>();
const picker = ref<HTMLInputElement>();
const screen = reactive({ w: 0, h: 0 });
const view = reactive<View>({ x: 0, y: 0, zoom: 1 });
const keysId = useId();

const toolOptions: [Tool, string][] = [
  ["select", "Select (V)"],
  ["hand", "Move the board (H)"],
  ["pen", "Pen (P)"],
  ["rect", "Rectangle (R)"],
  ["ellipse", "Ellipse (O)"],
  ["arrow", "Arrow (A)"],
  ["line", "Line (L)"],
  ["text", "Text (T)"],
  ["note", "Sticky note (N)"],
];
const toolIcons = {
  select: MousePointer2,
  hand: Hand,
  pen: Pencil,
  rect: Square,
  ellipse: Circle,
  arrow: MoveUpRight,
  line: Minus,
  text: Type,
  note: StickyNote,
};
const toolKeys: Record<string, Tool> = {
  v: "select",
  h: "hand",
  p: "pen",
  r: "rect",
  o: "ellipse",
  a: "arrow",
  l: "line",
  t: "text",
  n: "note",
};
const colourNames = ["Cream", "Orange", "Pink", "Violet", "Blue", "Green", "Yellow", "Red"];
const sizes: [1 | 2 | 3, string][] = [[1, "S"], [2, "M"], [3, "L"]];

const byId = computed(() => new Map(shapes.value.map((shape) => [shape.id, shape])));
const picked = computed(() =>
  selected.value.map((id) => byId.value.get(id)).filter((shape): shape is Shape => Boolean(shape))
);
const edited = computed(() => byId.value.get(editing.value));
// The shape being typed into shows its text in the editor laid over it instead.
const drawn = computed(() =>
  editing.value
    ? shapes.value.map((shape) => shape.id === editing.value ? { ...shape, text: "" } : shape)
    : shapes.value
);
watch(shapes, () => {
  if (selected.value.some((id) => !byId.value.has(id))) {
    selected.value = selected.value.filter((id) => byId.value.has(id));
  }
  if (editing.value && !byId.value.has(editing.value)) editing.value = "";
});

// Presence: where this person points and what they hold, and the same for the others here.
let announced = 0;
function announce(point: Point | null) {
  const now = performance.now();
  if (point && now - announced < 40) return;
  announced = now;
  props.room.awareness.setLocalStateField(
    "pointer",
    point && { x: Math.round(point.x), y: Math.round(point.y) },
  );
}
watch(selected, (ids) => props.room.awareness.setLocalStateField("picked", ids.slice(0, 50)));
const visitors = computed(() => props.room.others.value.filter((other) => other.view === props.id));
const cursors = computed(() =>
  visitors.value.flatMap((visitor) => {
    if (!visitor.pointer) return [];
    const at = toScreen(view, visitor.pointer);
    return at.x < -40 || at.y < -40 || at.x > screen.w + 40 || at.y > screen.h + 40
      ? []
      : [{ id: visitor.clientId, user: visitor.user, at }];
  })
);
const toScreenBox = (box: Box): Box => ({
  ...toScreen(view, box),
  w: box.w * view.zoom,
  h: box.h * view.zoom,
});
const theirs = computed(() =>
  visitors.value.flatMap((visitor) =>
    visitor.picked.flatMap((id) => {
      const shape = byId.value.get(id);
      return shape
        ? [{ key: `${visitor.clientId}:${id}`, color: visitor.user.color, box: toScreenBox(boundsOf(shape)) }]
        : [];
    })
  )
);

// Selection frame and handles, in screen units so they stay the same size at any zoom.
const frameBox = computed(() => unionOf(picked.value.map(boundsOf)));
const lone = computed(() => picked.value.length === 1 ? picked.value[0]! : undefined);
const ends = computed(() => {
  const shape = lone.value;
  if (!shape || (shape.type !== "line" && shape.type !== "arrow") || editing.value) return;
  return [
    { which: "start", ...toScreen(view, shape) },
    { which: "end", ...toScreen(view, { x: shape.x + shape.w, y: shape.y + shape.h }) },
  ];
});
const frame = computed(() => frameBox.value && !ends.value ? toScreenBox(frameBox.value) : undefined);
const grip = computed(() => coarse.value ? 18 : 9);
const resizeCursor: Record<Handle, string> = {
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
};
const grips = computed(() => {
  const box = frame.value;
  if (!box || editing.value) return [];
  const roomy = (length: number) => length > grip.value * 3.5;
  const list: Handle[] = ["nw", "ne", "se", "sw"];
  if (roomy(box.w)) list.push("n", "s");
  if (roomy(box.h)) list.push("e", "w");
  return list.map((handle) => ({
    handle,
    cursor: resizeCursor[handle],
    x: box.x + (handle.includes("w") ? 0 : handle.includes("e") ? box.w : box.w / 2) - grip.value / 2,
    y: box.y + (handle.includes("n") ? 0 : handle.includes("s") ? box.h : box.h / 2) - grip.value / 2,
  }));
});

const gridStyle = computed(() => {
  let step = 24 * view.zoom;
  while (step < 14) step *= 4;
  return {
    backgroundSize: `${step}px ${step}px`,
    backgroundPosition: `${-view.x * view.zoom}px ${-view.y * view.zoom}px`,
  };
});
const pointerStyle = computed(() =>
  grabbing.value
    ? "grabbing"
    : tool.value === "hand"
    ? "grab"
    : tool.value === "select"
    ? "default"
    : tool.value === "text"
    ? "text"
    : "crosshair"
);

// View

const centre = (): Point => toBoard(view, { x: screen.w / 2, y: screen.h / 2 });
function setView(next: View) {
  view.x = next.x;
  view.y = next.y;
  view.zoom = next.zoom;
}
const zoomBy = (factor: number) =>
  setView(zoomAt(view, { x: screen.w / 2, y: screen.h / 2 }, view.zoom * factor));
const fit = () => setView(fitView(unionOf(shapes.value.map(boundsOf)), screen));
function reveal(shape: Shape) {
  const box = toScreenBox(boundsOf(shape));
  if (box.x < 0 || box.y < 0 || box.x + box.w > screen.w || box.y + box.h > screen.h) {
    const bounds = boundsOf(shape);
    view.x = bounds.x + bounds.w / 2 - screen.w / view.zoom / 2;
    view.y = bounds.y + bounds.h / 2 - screen.h / view.zoom / 2;
  }
}

// Changes

function act(patches: Iterable<readonly [string, ShapePatch]>) {
  board.begin();
  board.patch(patches);
}
function refit(ids: string[]) {
  const patches: [string, ShapePatch][] = [];
  for (const id of ids) {
    const shape = byId.value.get(id);
    if (!shape || (shape.type !== "text" && shape.type !== "note")) continue;
    const height = textLayout(shape, measure).height;
    if (shape.type === "text" ? Math.abs(shape.h - height) > 0.5 : shape.h < height) {
      patches.push([id, { h: height }]);
    }
  }
  if (patches.length) board.patch(patches);
}
function add(inputs: ShapeInput[]) {
  board.begin();
  const ids = board.create(inputs);
  if (!ids.length) note.value = `A board holds up to ${MOST_SHAPES.toLocaleString()} shapes.`;
  return ids;
}
const styled = (type: Shape["type"]): Partial<ShapeInput> => ({
  color: type === "note"
    ? colour.value === boardColours[0] ? NOTE_COLOUR : colour.value
    : colour.value,
  size: size.value,
  fill: fill.value,
});
function setColour(value: string) {
  colour.value = value;
  if (picked.value.length) act(picked.value.map((shape) => [shape.id, { color: value }] as const));
}
const sizeModel = computed({
  get: () => lone.value?.size ?? size.value,
  set(value) {
    size.value = value;
    if (!picked.value.length) return;
    act(picked.value.map((shape) => [shape.id, { size: value }] as const));
    void nextTick(() => refit(selected.value));
  },
});
function toggleFill() {
  fill.value = !(lone.value?.fill ?? fill.value);
  if (picked.value.length) act(picked.value.map((shape) => [shape.id, { fill: fill.value }] as const));
}
function removeSelected() {
  if (!selected.value.length) return;
  board.begin();
  board.remove(selected.value);
  selected.value = [];
}
function duplicate() {
  if (!picked.value.length) return;
  const ids = add(picked.value.map((shape) => ({ ...copyOf(shape), x: shape.x + 16, y: shape.y + 16 })));
  if (ids.length) selected.value = ids;
}
function restack(where: "front" | "back") {
  if (!selected.value.length) return;
  board.begin();
  board.restack(selected.value, where);
}
/** A new shape of the current tool's kind at its usual size, centred on a point. */
function place(type: Tool, at: Point) {
  const base = { ...styled(type as Shape["type"]) };
  const sizes: Partial<Record<Tool, [number, number]>> = {
    rect: [160, 100],
    ellipse: [120, 120],
    note: [180, 180],
    text: [240, 0],
  };
  let input: ShapeInput;
  if (type === "line" || type === "arrow") {
    input = { ...base, type, x: at.x, y: at.y, w: 160, h: 0 };
  } else if (type === "rect" || type === "ellipse" || type === "note" || type === "text") {
    const [w, h] = sizes[type]!;
    input = { ...base, type, x: at.x - w / 2, y: at.y - h / 2, w, h, text: "" };
    if (type === "text") {
      input.x = at.x;
      input.h = textLayout({ ...(input as Shape), text: "" }, measure).height;
      input.y = at.y - input.h / 2;
    }
  } else return;
  const [id] = add([input]);
  if (!id) return;
  selected.value = [id];
  tool.value = "select";
  if (type === "text" || type === "note") startEdit(id, false);
}

// Text

function startEdit(id: string, fresh = true) {
  if (fresh) board.begin();
  editing.value = id;
  selected.value = [id];
  void nextTick(() => {
    editor.value?.focus({ preventScroll: true });
    editor.value?.setSelectionRange(editor.value.value.length, editor.value.value.length);
  });
}
function typed(event: Event) {
  const shape = edited.value;
  if (!shape) return;
  const text = (event.target as HTMLTextAreaElement).value.slice(0, TEXT_LENGTH);
  const height = textLayout({ ...shape, text }, measure).height;
  board.patch([[shape.id, { text, h: shape.type === "text" ? height : Math.max(shape.h, height) }]]);
}
function endEdit() {
  const shape = edited.value;
  editing.value = "";
  if (shape?.type === "text" && !shape.text.trim()) {
    board.remove([shape.id]);
    selected.value = [];
  }
}
function editKey(event: KeyboardEvent) {
  if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
    event.preventDefault();
    endEdit();
    surface.value?.focus({ preventScroll: true });
  }
}
const editStyle = computed(() => {
  const shape = edited.value;
  if (!shape) return {};
  const padding = shape.type === "note" ? NOTE_PADDING : 0;
  const at = toScreen(view, { x: shape.x + padding, y: shape.y + padding });
  const layout = textLayout(shape, measure);
  return {
    left: `${at.x}px`,
    top: `${at.y}px`,
    width: `${Math.max(shape.w - padding * 2, layout.size) * view.zoom}px`,
    height: `${Math.max(layout.height, shape.type === "note" ? shape.h : 0) * view.zoom - padding * 2 * view.zoom}px`,
    fontSize: `${layout.size * view.zoom}px`,
    color: shape.type === "note" ? NOTE_INK : shape.color,
  };
});

// Pointer

let gesture: Gesture | null = null;
let spaceHeld = false;
const touches = new Map<number, Point>();
function local(event: { clientX: number; clientY: number }): Point {
  const box = surface.value!.getBoundingClientRect();
  return { x: event.clientX - box.left, y: event.clientY - box.top };
}
const reach = (event: PointerEvent) => (event.pointerType === "touch" ? 16 : 6) / view.zoom;

/** Gives up what is in progress, taking back a shape that was only half made. */
function abort() {
  const current = gesture;
  gesture = null;
  marquee.value = null;
  grabbing.value = false;
  if ((current?.kind === "draw" || current?.kind === "make") && current.shape) board.remove([current.shape]);
  if (current?.kind === "move" && current.moved) {
    board.patch([...current.originals].map(([id, at]) => [id, at] as const));
  }
}

function down(event: PointerEvent) {
  if (event.button === 2 || !surface.value) return;
  surface.value.focus({ preventScroll: true });
  if (editing.value) endEdit();
  note.value = "";
  const at = local(event);
  if (event.pointerType === "touch") {
    // The first finger down starts a clean count, whatever an earlier touch left behind.
    if (event.isPrimary) touches.clear();
    touches.set(event.pointerId, at);
    if (touches.size === 2) {
      // A second finger turns whatever was starting into moving and zooming the board.
      abort();
      const [a, b] = [...touches.values()] as [Point, Point];
      gesture = {
        kind: "pinch",
        pointer: -1,
        distance: Math.hypot(a.x - b.x, a.y - b.y) || 1,
        anchor: toBoard(view, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
        zoom: view.zoom,
      };
      return;
    }
    if (touches.size > 2) return;
  }
  event.preventDefault();
  surface.value.setPointerCapture(event.pointerId);
  const pointer = event.pointerId, point = toBoard(view, at);
  if (tool.value === "hand" || event.button === 1 || spaceHeld) {
    gesture = { kind: "pan", pointer, from: at, view: { ...view } };
    grabbing.value = true;
    return;
  }
  if (event.button !== 0) return;
  // A stroke or shape is only made once the pointer moves, so a second finger
  // arriving to zoom leaves nothing behind.
  if (tool.value === "pen") {
    gesture = { kind: "draw", pointer, shape: "", start: point, last: point };
    selected.value = [];
    return;
  }
  if (tool.value === "text" || tool.value === "note") {
    gesture = { kind: "place", pointer, from: at };
    return;
  }
  if (tool.value !== "select") {
    gesture = { kind: "make", pointer, type: tool.value, shape: "", start: point };
    selected.value = [];
    return;
  }
  const handle = (event.target as Element | null)?.getAttribute?.("data-handle");
  if ((handle === "start" || handle === "end") && lone.value) {
    board.begin();
    gesture = { kind: "end", pointer, from: point, which: handle, original: lone.value };
    return;
  }
  if (handle && frameBox.value) {
    board.begin();
    gesture = {
      kind: "resize",
      pointer,
      from: point,
      handle: handle as Handle,
      box: frameBox.value,
      originals: picked.value,
    };
    return;
  }
  const hit = pick(shapes.value, point, reach(event));
  if (hit && event.shiftKey) {
    selected.value = selected.value.includes(hit.id)
      ? selected.value.filter((id) => id !== hit.id)
      : [...selected.value, hit.id];
    return;
  }
  // Dragging inside the frame of several shapes moves them all, wherever it starts.
  const inside = !hit && selected.value.length > 1 && frameBox.value &&
    overlaps(frameBox.value, { ...point, w: 0, h: 0 });
  if (hit || inside) {
    const held = Boolean(hit) && selected.value.length === 1 && selected.value[0] === hit!.id;
    if (hit && !selected.value.includes(hit.id)) selected.value = [hit.id];
    const moving = selected.value.map((id) => byId.value.get(id)).filter((shape) => shape) as Shape[];
    gesture = {
      kind: "move",
      pointer,
      from: point,
      originals: new Map(moving.map((shape) => [shape.id, { x: shape.x, y: shape.y }])),
      moved: false,
      hit: hit?.id ?? "",
      held,
    };
    return;
  }
  if (!event.shiftKey) selected.value = [];
  gesture = { kind: "marquee", pointer, from: point, base: [...selected.value] };
}

function move(event: PointerEvent) {
  const at = local(event);
  if (touches.has(event.pointerId)) touches.set(event.pointerId, at);
  if (event.pointerType !== "touch" || gesture) announce(toBoard(view, at));
  const current = gesture;
  if (!current) return;
  if (current.kind === "pinch") {
    const [a, b] = [...touches.values()];
    if (!a || !b) return;
    const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const zoom = clampZoom(current.zoom * Math.hypot(a.x - b.x, a.y - b.y) / current.distance);
    setView({ zoom, x: current.anchor.x - middle.x / zoom, y: current.anchor.y - middle.y / zoom });
    return;
  }
  if (current.pointer !== event.pointerId) return;
  const point = toBoard(view, at);
  switch (current.kind) {
    case "pan":
      view.x = current.view.x - (at.x - current.from.x) / view.zoom;
      view.y = current.view.y - (at.y - current.from.y) / view.zoom;
      break;
    case "draw": {
      const events = event.getCoalescedEvents?.() ?? [];
      const added: number[] = [];
      for (const step of events.length ? events : [event]) {
        const next = toBoard(view, local(step));
        if (Math.hypot(next.x - current.last.x, next.y - current.last.y) * view.zoom < 1.5) continue;
        added.push(next.x - current.start.x, next.y - current.start.y);
        current.last = next;
      }
      if (!added.length) break;
      if (!current.shape) {
        const [id] = add([{
          ...styled("pen"),
          type: "pen",
          x: current.start.x,
          y: current.start.y,
          points: [0, 0, ...added],
        }]);
        if (id) current.shape = id;
        else gesture = null;
      } else if (!board.extend(current.shape, added)) up(event);
      break;
    }
    case "make": {
      let dx = point.x - current.start.x, dy = point.y - current.start.y;
      if (!current.shape) {
        if (Math.hypot(dx, dy) * view.zoom < 4) break;
        const type = current.type as Shape["type"];
        const [id] = add([{ ...styled(type), type, x: current.start.x, y: current.start.y, w: 0, h: 0 }]);
        if (!id) {
          gesture = null;
          break;
        }
        current.shape = id;
      }
      if (current.type === "line" || current.type === "arrow") {
        if (event.shiftKey) ({ x: dx, y: dy } = snapAngle(dx, dy));
        board.patch([[current.shape, { w: dx, h: dy }]]);
      } else {
        if (event.shiftKey) {
          const side = Math.max(Math.abs(dx), Math.abs(dy));
          dx = Math.sign(dx || 1) * side;
          dy = Math.sign(dy || 1) * side;
        }
        board.patch([[
          current.shape,
          boxFrom(current.start, { x: current.start.x + dx, y: current.start.y + dy }),
        ]]);
      }
      break;
    }
    case "move": {
      let dx = point.x - current.from.x, dy = point.y - current.from.y;
      if (!current.moved) {
        if (Math.hypot(dx, dy) * view.zoom < 3) break;
        current.moved = true;
        board.begin();
      }
      if (event.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
      board.patch(
        [...current.originals].map(([id, from]) => [id, { x: from.x + dx, y: from.y + dy }] as const),
      );
      break;
    }
    case "resize": {
      const picture = current.originals.some((shape) => shape.type === "image");
      const next = resizeBox(current.box, current.handle, point.x - current.from.x, point.y - current.from.y, {
        keepRatio: event.shiftKey !== picture,
        min: 8 / view.zoom,
      });
      board.patch(current.originals.map((shape) => [shape.id, remap(shape, current.box, next)] as const));
      break;
    }
    case "end": {
      const { original } = current;
      const dx = point.x - current.from.x, dy = point.y - current.from.y;
      // The end that is not held stays where it is.
      const fixed = current.which === "start"
        ? { x: original.x + original.w, y: original.y + original.h }
        : { x: original.x, y: original.y };
      const held = current.which === "start"
        ? { x: original.x + dx, y: original.y + dy }
        : { x: original.x + original.w + dx, y: original.y + original.h + dy };
      let reachX = held.x - fixed.x, reachY = held.y - fixed.y;
      if (event.shiftKey) ({ x: reachX, y: reachY } = snapAngle(reachX, reachY));
      board.patch([[
        original.id,
        current.which === "start"
          ? { x: fixed.x + reachX, y: fixed.y + reachY, w: -reachX, h: -reachY }
          : { w: reachX, h: reachY },
      ]]);
      break;
    }
    case "marquee": {
      const box = boxFrom(current.from, point);
      marquee.value = toScreenBox(box);
      const inside = shapes.value.filter((shape) => overlaps(boundsOf(shape), box)).map((shape) => shape.id);
      selected.value = [...new Set([...current.base, ...inside])];
      break;
    }
  }
}

function up(event: PointerEvent) {
  touches.delete(event.pointerId);
  const current = gesture;
  if (!current) return;
  if (current.kind === "pinch") {
    if (touches.size < 2) gesture = null;
    return;
  }
  if (current.pointer !== event.pointerId) return;
  gesture = null;
  grabbing.value = false;
  marquee.value = null;
  if (surface.value?.hasPointerCapture(event.pointerId)) {
    surface.value.releasePointerCapture(event.pointerId);
  }
  switch (current.kind) {
    case "draw": {
      if (!current.shape) {
        // A tap leaves a dot.
        add([{ ...styled("pen"), type: "pen", x: current.start.x, y: current.start.y, points: [0, 0] }]);
        break;
      }
      // Give the finished stroke its corner and size, so it can be moved and stretched.
      const shape = byId.value.get(current.shape);
      if (shape && (shape.nw || shape.nh)) {
        board.patch([[shape.id, { x: shape.x + shape.ox, y: shape.y + shape.oy, w: shape.nw, h: shape.nh }]]);
      }
      break;
    }
    case "make":
      // A click without a drag places the usual size.
      if (!current.shape) place(current.type, current.start);
      else {
        selected.value = [current.shape];
        tool.value = "select";
      }
      break;
    case "place": {
      const at = local(event);
      if (Math.hypot(at.x - current.from.x, at.y - current.from.y) < 10) {
        place(tool.value, toBoard(view, at));
      }
      break;
    }
    case "move": {
      if (current.moved || !current.hit) break;
      const hit = byId.value.get(current.hit);
      if (selected.value.length > 1) selected.value = [current.hit];
      // A second tap on a text or note that was already held opens it for typing.
      else if (current.held && event.pointerType === "touch" && (hit?.type === "text" || hit?.type === "note")) {
        startEdit(current.hit);
      }
      break;
    }
    case "resize":
      refit(current.originals.map((shape) => shape.id));
      break;
  }
}
function cancel(event: PointerEvent) {
  touches.delete(event.pointerId);
  if (gesture?.kind === "pinch") {
    if (touches.size < 2) gesture = null;
  } else if (gesture?.pointer === event.pointerId) abort();
}

function doubleClick(event: MouseEvent) {
  if (tool.value !== "select") return;
  const point = toBoard(view, local(event));
  const hit = pick(shapes.value, point, 6 / view.zoom);
  if (hit && (hit.type === "text" || hit.type === "note")) startEdit(hit.id);
  else if (!hit) place("text", point);
}

function wheel(event: WheelEvent) {
  event.preventDefault();
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? screen.h : 1;
  if (event.ctrlKey || event.metaKey) {
    setView(zoomAt(view, local(event), view.zoom * Math.exp(-event.deltaY * unit * 0.0035)));
  } else {
    view.x += (event.shiftKey ? event.deltaY : event.deltaX) * unit / view.zoom;
    view.y += (event.shiftKey ? 0 : event.deltaY) * unit / view.zoom;
  }
}

// Keyboard

const arrows: Record<string, Point> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
};
function keyDown(event: KeyboardEvent) {
  if (event.target !== surface.value) return;
  const key = event.key, lower = key.toLowerCase();
  const handled = () => event.preventDefault();
  if (event.ctrlKey || event.metaKey) {
    if (lower === "z") event.shiftKey ? board.redo() : board.undo();
    else if (lower === "y") board.redo();
    else if (lower === "a") selected.value = shapes.value.map((shape) => shape.id);
    else if (lower === "d") duplicate();
    // Copy, cut and paste arrive as their own events.
    else return;
    return handled();
  }
  const arrow = arrows[key];
  if (arrow) {
    handled();
    const step = event.shiftKey ? 10 : 1;
    if (!picked.value.length) {
      view.x += arrow.x * 48 / view.zoom;
      view.y += arrow.y * 48 / view.zoom;
      return;
    }
    if (!event.repeat) board.begin();
    if (event.altKey && frameBox.value) {
      const box = frameBox.value;
      const next = resizeBox(box, "se", arrow.x * step, arrow.y * step, { min: 4 });
      board.patch(picked.value.map((shape) => [shape.id, remap(shape, box, next)] as const));
      refit(selected.value);
    } else {
      board.patch(
        picked.value.map((shape) => [shape.id, { x: shape.x + arrow.x * step, y: shape.y + arrow.y * step }] as const),
      );
    }
    return;
  }
  if (event.altKey) return;
  if (key === " ") {
    spaceHeld = true;
    return handled();
  }
  if (key === "Tab") {
    // Only while something is held; Escape lets go, and Tab then leaves the board.
    if (!selected.value.length || !shapes.value.length) return;
    const at = shapes.value.findIndex((shape) => shape.id === selected.value.at(-1));
    const next = shapes.value[(at + (event.shiftKey ? -1 : 1) + shapes.value.length) % shapes.value.length]!;
    selected.value = [next.id];
    reveal(next);
    return handled();
  }
  if (key === "Enter") {
    if (lone.value && (lone.value.type === "text" || lone.value.type === "note")) startEdit(lone.value.id);
    else if (tool.value !== "select" && tool.value !== "hand" && tool.value !== "pen") place(tool.value, centre());
    else if (!selected.value.length && shapes.value.length) {
      const top = shapes.value.at(-1)!;
      selected.value = [top.id];
      reveal(top);
    } else return;
    return handled();
  }
  if (key === "Escape") {
    if (gesture) abort();
    else if (selected.value.length) selected.value = [];
    else if (tool.value !== "select") tool.value = "select";
    else return;
    return handled();
  }
  if (key === "Delete" || key === "Backspace") {
    removeSelected();
    return handled();
  }
  if (toolKeys[lower]) tool.value = toolKeys[lower];
  else if (key === "]") restack("front");
  else if (key === "[") restack("back");
  else if (key === "+" || key === "=") zoomBy(1.25);
  else if (key === "-") zoomBy(0.8);
  else if (key === "0") setView(zoomAt(view, { x: screen.w / 2, y: screen.h / 2 }, 1));
  else if (key === "1") fit();
  else return;
  handled();
}
function keyUp(event: KeyboardEvent) {
  if (event.key === " ") spaceHeld = false;
}
function released() {
  spaceHeld = false;
}

// Copy and paste. What was copied is kept for this tab; pictures and text also come from outside.
let copied: ShapeInput[] = [], copiedBox: Box | undefined;
function copy(event: ClipboardEvent) {
  if (!picked.value.length) return;
  copied = picked.value.map(copyOf);
  copiedBox = frameBox.value;
  event.clipboardData?.setData("text/plain", picked.value.map((shape) => shape.text).filter(Boolean).join("\n"));
  event.preventDefault();
}
function cut(event: ClipboardEvent) {
  copy(event);
  removeSelected();
}
function paste(event: ClipboardEvent) {
  const files = [...(event.clipboardData?.files ?? [])];
  const text = event.clipboardData?.getData("text/plain") ?? "";
  event.preventDefault();
  if (files.length) return void addFiles(files);
  if (copied.length) {
    const box = copiedBox, middle = centre();
    const dx = box ? middle.x - (box.x + box.w / 2) : 0, dy = box ? middle.y - (box.y + box.h / 2) : 0;
    const ids = add(copied.map((input) => ({ ...input, x: (input.x ?? 0) + dx, y: (input.y ?? 0) + dy })));
    if (ids.length) selected.value = ids;
  } else if (text.trim()) {
    const middle = centre();
    const input: ShapeInput = { ...styled("text"), type: "text", x: middle.x - 160, y: middle.y, w: 320, h: 0, text: text.slice(0, TEXT_LENGTH) };
    input.h = textLayout(input as Shape, measure).height;
    const ids = add([input]);
    if (ids.length) selected.value = ids;
  }
}

// Files

/** Puts pictures and PDF pages on the board. Other files are handed to the room. */
async function addFiles(files: File[], at?: Point) {
  const others: File[] = [];
  const limit = props.room.limits.value;
  let next = at ?? centre();
  // Each file is one step to undo, however many pages it has.
  const put = (image: BoardImage, index = 0) => {
    if (props.room.bytes.value + image.bytes.length > limit.roomBytes * 0.97) {
      throw new Error("This room is full. Remove something first.");
    }
    const scale = Math.min(1, 520 / image.width, 520 / image.height);
    const w = image.width * scale, h = image.height * scale;
    if (!index) board.begin();
    const ids = board.create([{ type: "image", x: next.x - w / 2, y: next.y - h / 2, w, h, image: image.bytes }]);
    if (!ids.length) throw new Error(`A board holds up to ${MOST_SHAPES.toLocaleString()} shapes.`);
    props.room.bytes.value += image.bytes.length;
    selected.value = index ? [...selected.value, ...ids] : ids;
    next = { x: next.x + w + 24, y: next.y };
  };
  busy.value = true;
  note.value = "";
  try {
    for (const file of files) {
      if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
        const { pages, total } = await pdfPages(file, limit.imageBytes);
        pages.forEach(put);
        if (total > pages.length) note.value = `First ${pages.length} of ${total} pages added.`;
      } else if (file.type.startsWith("image/") && file.type !== "image/svg+xml") {
        put(await shrinkImage(file, limit.imageBytes));
      } else others.push(file);
    }
  } catch (error) {
    note.value = error instanceof Error ? error.message : "This file could not be added.";
  } finally {
    busy.value = false;
  }
  if (others.length) emit("files", others);
}
function drop(event: DragEvent) {
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length) void addFiles(files, toBoard(view, local(event)));
}
function chosen(event: Event) {
  const input = event.target as HTMLInputElement;
  void addFiles([...(input.files ?? [])]);
  input.value = "";
}

/** The whole board as a file. A PNG is drawn smaller until it is no larger than `mostBytes`. */
async function exportAs(kind: "png" | "svg", mostBytes = Infinity): Promise<Blob> {
  const { svg, width, height } = boardSvg(shapes.value, {
    measure,
    href: (shape) => shape.image ? dataUrl(shape.image, imageType(shape.image) ?? "image/png") : "",
  });
  if (kind === "svg") return new Blob([svg], { type: "image/svg+xml" });
  let scale = Math.min(2, 8192 / width, 8192 / height, Math.sqrt(24e6 / (width * height)));
  for (;;) {
    const picture = await svgToPng(svg, width, height, scale);
    if (picture.size <= mostBytes || scale < 0.15) return picture;
    // A picture's size follows its area; aim a little under the limit.
    scale *= Math.max(0.4, Math.min(0.85, Math.sqrt(mostBytes / picture.size) * 0.95));
  }
}
defineExpose({ exportAs, addFiles });

// Each board keeps its place while the room is open.
const placeKey = `${props.room.doc.guid}:${props.id}`;
let watcher: ResizeObserver | undefined;
onMounted(() => {
  coarse.value = window.matchMedia("(pointer: coarse)").matches;
  let placed = false;
  watcher = new ResizeObserver(([entry]) => {
    screen.w = entry!.contentRect.width;
    screen.h = entry!.contentRect.height;
    // Only once: a board that was hidden for a while keeps its place.
    if (placed || !screen.w) return;
    placed = true;
    const saved = places.get(placeKey);
    if (saved) setView(saved);
    else if (shapes.value.length) fit();
    else setView({ x: -screen.w / 2, y: -screen.h / 2, zoom: 1 });
  });
  watcher.observe(surface.value!);
});
onBeforeUnmount(() => {
  watcher?.disconnect();
  if (screen.w) places.set(placeKey, { ...view });
  props.room.awareness.setLocalStateField("pointer", null);
  props.room.awareness.setLocalStateField("picked", []);
});
</script>

<template>
  <div class="board" :class="{ 'board-coarse': coarse }">
    <div
      ref="surface"
      class="board-surface"
      :style="{ ...gridStyle, cursor: pointerStyle }"
      tabindex="0"
      role="application"
      aria-label="Board"
      :aria-describedby="keysId"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="cancel"
      @pointerleave="announce(null)"
      @dblclick="doubleClick"
      @wheel="wheel"
      @keydown="keyDown"
      @keyup="keyUp"
      @blur="released"
      @copy="copy"
      @cut="cut"
      @paste="paste"
      @dragover.prevent
      @drop.prevent.stop="drop"
      @contextmenu.prevent
    >
      <svg class="board-svg" :width="screen.w" :height="screen.h" aria-hidden="true">
        <g :transform="`scale(${view.zoom}) translate(${-view.x} ${-view.y})`" :font-family="FONT">
          <BoardShape
            v-for="shape in drawn"
            :key="shape.id"
            :shape="shape"
            :href="board.hrefOf(shape)"
            :measure="measure"
          />
        </g>
        <rect
          v-for="mark in theirs"
          :key="mark.key"
          class="board-theirs"
          :x="mark.box.x - 3"
          :y="mark.box.y - 3"
          :width="mark.box.w + 6"
          :height="mark.box.h + 6"
          :stroke="mark.color"
        />
        <rect
          v-if="frame"
          class="board-frame"
          :x="frame.x"
          :y="frame.y"
          :width="frame.w"
          :height="frame.h"
        />
        <rect
          v-for="item in grips"
          :key="item.handle"
          class="board-grip"
          :data-handle="item.handle"
          :x="item.x"
          :y="item.y"
          :width="grip"
          :height="grip"
          :style="{ cursor: item.cursor }"
        />
        <circle
          v-for="end in ends"
          :key="end.which"
          class="board-grip"
          :data-handle="end.which"
          :cx="end.x"
          :cy="end.y"
          :r="grip / 2 + 1"
        />
        <rect
          v-if="marquee"
          class="board-marquee"
          :x="marquee.x"
          :y="marquee.y"
          :width="marquee.w"
          :height="marquee.h"
        />
      </svg>
    </div>
    <p :id="keysId" class="sr-only">
      Enter selects a shape or places the chosen one. Tab moves between shapes. Arrow keys move,
      Alt with arrow keys resizes, Delete removes. Escape lets go.
    </p>
    <div class="board-cursors" aria-hidden="true">
      <div
        v-for="cursor in cursors"
        :key="cursor.id"
        class="board-cursor"
        :style="{ transform: `translate(${cursor.at.x}px, ${cursor.at.y}px)`, color: cursor.user.color }"
      >
        <MousePointer2 />
        <span :style="{ background: cursor.user.color }">{{ cursor.user.name }}</span>
      </div>
    </div>
    <textarea
      v-if="edited"
      ref="editor"
      class="board-edit"
      :style="editStyle"
      :value="edited.text"
      :maxlength="TEXT_LENGTH"
      :aria-label="edited.type === 'note' ? 'Note text' : 'Text'"
      spellcheck="false"
      @input="typed"
      @blur="endEdit"
      @keydown="editKey"
    />
    <div class="board-tools">
      <UiSegment v-model="tool" label="Tool" :options="toolOptions" :icons="toolIcons" />
      <button
        type="button"
        class="icon-button"
        title="Add a picture or PDF"
        aria-label="Add a picture or PDF"
        :disabled="busy"
        @click="picker?.click()"
      >
        <ImagePlus aria-hidden="true" />
      </button>
      <input
        ref="picker"
        class="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,application/pdf"
        multiple
        tabindex="-1"
        aria-hidden="true"
        @change="chosen"
      />
    </div>
    <div class="board-style">
      <div class="board-colours" role="group" aria-label="Colour">
        <button
          v-for="(value, index) in boardColours"
          :key="value"
          type="button"
          class="board-colour"
          :style="{ '--colour': value }"
          :aria-pressed="(lone?.color ?? colour) === value"
          :aria-label="colourNames[index]"
          :title="colourNames[index]"
          @click="setColour(value)"
        />
      </div>
      <UiSegment v-model="sizeModel" label="Size" :options="sizes" />
      <button
        type="button"
        class="icon-button"
        title="Fill"
        aria-label="Fill"
        :aria-pressed="lone?.fill ?? fill"
        @click="toggleFill"
      >
        <PaintBucket aria-hidden="true" />
      </button>
      <template v-if="selected.length">
        <span class="board-rule" aria-hidden="true" />
        <button type="button" class="icon-button" title="Duplicate (Ctrl+D)" aria-label="Duplicate" @click="duplicate">
          <CopyPlus aria-hidden="true" />
        </button>
        <button type="button" class="icon-button" title="Bring to front (])" aria-label="Bring to front" @click="restack('front')">
          <BringToFront aria-hidden="true" />
        </button>
        <button type="button" class="icon-button" title="Send to back ([)" aria-label="Send to back" @click="restack('back')">
          <SendToBack aria-hidden="true" />
        </button>
        <button type="button" class="icon-button" title="Delete" aria-label="Delete" @click="removeSelected">
          <Trash2 aria-hidden="true" />
        </button>
      </template>
    </div>
    <div class="board-view">
      <button type="button" class="icon-button" title="Undo (Ctrl+Z)" aria-label="Undo" :disabled="!board.canUndo.value" @click="board.undo()">
        <Undo2 aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" :disabled="!board.canRedo.value" @click="board.redo()">
        <Redo2 aria-hidden="true" />
      </button>
      <span class="board-rule" aria-hidden="true" />
      <button type="button" class="icon-button" title="Zoom out (-)" aria-label="Zoom out" @click="zoomBy(0.8)">
        <ZoomOut aria-hidden="true" />
      </button>
      <button type="button" class="board-zoom" title="Actual size (0)" @click="setView(zoomAt(view, { x: screen.w / 2, y: screen.h / 2 }, 1))">
        {{ Math.round(view.zoom * 100) }}%
      </button>
      <button type="button" class="icon-button" title="Zoom in (+)" aria-label="Zoom in" @click="zoomBy(1.25)">
        <ZoomIn aria-hidden="true" />
      </button>
      <button type="button" class="icon-button" title="Show everything (1)" aria-label="Show everything" @click="fit">
        <Maximize aria-hidden="true" />
      </button>
    </div>
    <p v-if="busy || note" class="board-note" role="status">{{ busy ? "Adding…" : note }}</p>
  </div>
</template>
