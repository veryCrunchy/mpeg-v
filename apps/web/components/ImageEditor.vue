<script setup lang="ts">
import {
  Circle,
  Crop,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Square,
  Trash2,
  Type,
  Undo2,
} from "lucide-vue-next";
import {
  blankEdit,
  draggedCrop,
  flipped,
  frameSize,
  growLimit,
  hitShape,
  invert,
  isBlank,
  movedShape,
  multiply,
  outputSize,
  overlap,
  paddedCrop,
  place,
  reachesPast,
  resizedShape,
  shapedCrop,
  shapeGrips,
  stretchOf,
  toFrame,
  turned,
  type Box,
  type Grip,
  type Handle,
  type ImageEdit,
  type Matrix,
  type Shape,
  type ShapeKind,
  type Size,
} from "~/utils/imageEdit";
import {
  adjustedBase,
  heldBitmap,
  inkFont,
  layerArea,
  measureText,
  paintFrame,
  paintLayer,
  sheet,
} from "~/utils/imageRender";

type Mode = "crop" | "adjust" | "draw";
type Tool = "select" | "pen" | "arrow" | "line" | "box" | "ellipse" | "text" | "hide";
type Hide = "pixels" | "blur" | "cover";
const props = defineProps<{ file: File; disabled?: boolean }>();
const model = defineModel<ImageEdit>({ required: true });
const emit = defineEmits<{ loaded: [Size]; failed: [string] }>();

const modes: [Mode, string][] = [["crop", "Crop"], ["adjust", "Adjust"], ["draw", "Draw"]];
const modeIcons = { crop: Crop, adjust: SlidersHorizontal, draw: Pencil };
const tools: [Tool, string][] = [
  ["select", "Select"],
  ["pen", "Pen"],
  ["arrow", "Arrow"],
  ["line", "Line"],
  ["box", "Rectangle"],
  ["ellipse", "Ellipse"],
  ["text", "Text"],
  ["hide", "Hide"],
];
const toolIcons = {
  select: MousePointer2,
  pen: Pencil,
  arrow: MoveUpRight,
  line: Minus,
  box: Square,
  ellipse: Circle,
  text: Type,
  hide: EyeOff,
};
const hides: [Hide, string][] = [["pixels", "Pixelate"], ["blur", "Blur"], ["cover", "Solid"]];
const reaches: ["in" | "out", string][] = [["in", "Crop"], ["out", "Grow"]];
const ratios: [number, string][] = [
  [0, "Free"],
  [-1, "Original"],
  [1, "1:1"],
  [4 / 3, "4:3"],
  [3 / 2, "3:2"],
  [16 / 9, "16:9"],
  [3 / 4, "3:4"],
  [2 / 3, "2:3"],
  [9 / 16, "9:16"],
];
const inks = ["#ff3b30", "#ffcc00", "#34c759", "#0a84ff", "#ff66e0", "#ffffff", "#171919", "#ff7810"];
const papers = ["#ffffff", "#171919", "#000000", "#f0f0e9", "#ff7810", "#ff66e0", "#7a7dff", "#0a84ff"];
const handles: Handle[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
const isHide = (kind?: string): kind is Hide => kind === "pixels" || kind === "blur" || kind === "cover";
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const mode = ref<Mode>("crop"), tool = ref<Tool>("pen"), hide = ref<Hide>("pixels");
const ratio = ref(0), growing = ref(false);
const colour = ref(inks[0]!), thickness = ref(6), strength = ref(35), paper = ref(papers[0]!);
// The edit is held here as well as by the parent, so that a change can be read back straight away
// instead of after the parent has passed it down again.
const own = shallowRef(model.value);
watch(model, (value) => {
  own.value = value;
}, { flush: "sync" });
const edit = computed<ImageEdit>({
  get: () => own.value,
  set: (value) => {
    own.value = value;
    model.value = value;
  },
});
const source = shallowRef<Size>();
const room = ref({ width: 0, height: 0 });
const draft = shallowRef<Shape>();
// Text being typed. `size` is the letter height in the units of `from`.
const typing = ref<
  { at: [number, number]; text: string; from: Matrix; size: number; colour: string; index?: number } | null
>(null);
const selected = ref(-1), cursor = ref("default");
// The part of the frame the view shows, kept still while a crop edge is dragged.
const held = shallowRef<Box>();
const root = ref<HTMLElement>(), stage = ref<HTMLElement>(), canvas = ref<HTMLCanvasElement>();
const typingBox = ref<HTMLTextAreaElement>();

// The picture is previewed from a reduced copy; the saved file is made from the original.
let bitmap: ImageBitmap | undefined, scale = 1;
let base: HTMLCanvasElement | undefined, layer: HTMLCanvasElement | undefined, layerKey = "";
let gone = false, queued = 0, observer: ResizeObserver | undefined;
const stale = { base: true, layer: true };

const frame = computed(() => source.value ? frameSize(source.value, edit.value) : { width: 1, height: 1 });
const whole = computed<Box>(() => ({ x: 0, y: 0, ...frame.value }));
const crop = computed<Box>(() => edit.value.crop ?? whole.value);
// Cropping shows the whole picture and any space added to it; the other modes show what will be kept.
const shown = computed<Box>(() => {
  if (mode.value !== "crop") return crop.value;
  if (held.value) return held.value;
  const left = Math.min(0, crop.value.x), top = Math.min(0, crop.value.y);
  return {
    x: left,
    y: top,
    width: Math.max(frame.value.width, crop.value.x + crop.value.width) - left,
    height: Math.max(frame.value.height, crop.value.y + crop.value.height) - top,
  };
});
const fit = computed(() => {
  // Growing needs room around the picture to pull the edges into.
  const pad = mode.value !== "crop"
    ? 12
    : growing.value
    ? Math.max(28, Math.min(room.value.width, room.value.height) * 0.16)
    : 22;
  const zoom = Math.max(
    0.0001,
    Math.min(
      6,
      (room.value.width - 2 * pad) / shown.value.width,
      (room.value.height - 2 * pad) / shown.value.height,
    ),
  );
  return {
    zoom,
    x: (room.value.width - shown.value.width * zoom) / 2 - shown.value.x * zoom,
    y: (room.value.height - shown.value.height * zoom) / 2 - shown.value.y * zoom,
  };
});
const size = computed(() => source.value ? outputSize(source.value, edit.value) : undefined);
const locked = computed(() => ratio.value === -1 ? frame.value.width / frame.value.height : ratio.value);
const cropStyle = computed(() => ({
  left: `${crop.value.x * fit.value.zoom + fit.value.x}px`,
  top: `${crop.value.y * fit.value.zoom + fit.value.y}px`,
  width: `${crop.value.width * fit.value.zoom}px`,
  height: `${crop.value.height * fit.value.zoom}px`,
}));
const field = (key: "angle" | "brightness" | "contrast" | "saturation") =>
  computed({
    get: () => edit.value[key],
    set: (value: number) => {
      edit.value = { ...edit.value, [key]: value };
    },
  });
const angle = field("angle"), brightness = field("brightness"), contrast = field("contrast"), saturation = field("saturation");

// Drawings keep the placement they were made in. These take one to the frame as it is now, and back.
const placement = computed(() => source.value ? toFrame(source.value, edit.value) : undefined);
const outOf = (from: Matrix) => multiply(placement.value!, from);
const chosen = computed(() => mode.value === "draw" ? edit.value.shapes[selected.value] : undefined);
/** Screen pixels per unit of a drawing's own placement. */
const grain = (from?: Matrix) => fit.value.zoom * (from && placement.value ? stretchOf(outOf(from)) : 1);
/** The stored width for a kind of drawing, from the controls as they stand. */
const widthFor = (kind: ShapeKind, per: number) =>
  kind === "text"
    ? Math.max(14, thickness.value * 3.5) / per
    : kind === "pixels"
    ? (4 + strength.value * 0.5) / per
    : kind === "blur"
    ? (1 + strength.value * 0.3) / per
    : kind === "cover"
    ? 0
    : thickness.value / per;
const panel = computed<"none" | "ink" | "hide">(() => {
  const kind = typing.value ? "text" : chosen.value?.kind;
  if (kind) return isHide(kind) ? "hide" : "ink";
  return tool.value === "hide" ? "hide" : tool.value === "select" ? "none" : "ink";
});
const typingStyle = computed(() => {
  const entry = typing.value;
  if (!entry || !placement.value) return undefined;
  const [x, y] = place(outOf(entry.from), ...entry.at);
  return {
    left: `${x * fit.value.zoom + fit.value.x}px`,
    top: `${y * fit.value.zoom + fit.value.y}px`,
    fontSize: `${entry.size * grain(entry.from)}px`,
    fontFamily: inkFont,
    color: entry.colour,
  };
});

function refresh(what: "base" | "layer" | "view") {
  if (what === "base") stale.base = stale.layer = true;
  if (what === "layer") stale.layer = true;
  if (!queued) queued = requestAnimationFrame(render);
}
const checkers = new Map<number, CanvasPattern | null>();
/** The grey squares that stand for see-through parts of the picture. */
function checker(paint: CanvasRenderingContext2D, dense: number) {
  if (!checkers.has(dense)) {
    const side = Math.round(10 * dense), tile = sheet(side * 2, side * 2), ink = tile.getContext("2d")!;
    ink.fillStyle = "#1d1f1f";
    ink.fillRect(0, 0, side * 2, side * 2);
    ink.fillStyle = "#262929";
    ink.fillRect(0, 0, side, side);
    ink.fillRect(side, side, side, side);
    checkers.set(dense, paint.createPattern(tile, "repeat"));
  }
  return checkers.get(dense) ?? "#1d1f1f";
}
function render() {
  queued = 0;
  const target = canvas.value;
  if (!target || !bitmap || !source.value || !room.value.width || !room.value.height) return;
  if (stale.base || !base) {
    base = adjustedBase(bitmap, source.value, scale, edit.value, base);
    stale.base = false;
    stale.layer = true;
  }
  const area = layerArea(source.value, edit.value);
  const wide = Math.max(1, Math.round(area.width * scale)), high = Math.max(1, Math.round(area.height * scale));
  // What the working copy holds besides the shapes: its extent, and what is blanked outside the frame.
  const key = [area.x, area.y, wide, high, edit.value.angle, edit.value.turn.join(), edit.value.fill].join();
  if (stale.layer || !layer || key !== layerKey) {
    layer ??= sheet(wide, high);
    if (layer.width !== wide || layer.height !== high) {
      layer.width = wide;
      layer.height = high;
    }
    const editing = typing.value?.index;
    const kept = editing === undefined
      ? edit.value.shapes
      : edit.value.shapes.filter((_, index) => index !== editing);
    paintLayer(layer, base, source.value, scale, edit.value, area, draft.value ? [...kept, draft.value] : kept);
    stale.layer = false;
    layerKey = key;
  }
  const dense = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(room.value.width * dense), height = Math.round(room.value.height * dense);
  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }
  const paint = target.getContext("2d")!;
  paint.setTransform(1, 0, 0, 1, 0, 0);
  paint.clearRect(0, 0, width, height);
  const { zoom, x, y } = fit.value;
  const left = (shown.value.x * zoom + x) * dense, top = (shown.value.y * zoom + y) * dense;
  const across = shown.value.width * zoom * dense, down = shown.value.height * zoom * dense;
  paint.fillStyle = checker(paint, dense);
  paint.fillRect(left, top, across, down);
  paint.save();
  paint.beginPath();
  paint.rect(left, top, across, down);
  paint.clip();
  paintFrame(paint, layer, source.value, scale, edit.value, [zoom * dense, 0, 0, zoom * dense, x * dense, y * dense], area);
  paint.restore();
  if (mode.value !== "crop") {
    // The edge of the picture, so it is plain where drawing stops.
    paint.strokeStyle = "rgb(240 240 233 / 0.55)";
    paint.lineWidth = dense;
    paint.strokeRect(left - dense / 2, top - dense / 2, across + dense, down + dense);
  } else if (reachesPast(edit.value.crop, frame.value)) {
    // Where the picture itself ends, so that added space can be told from it.
    paint.strokeStyle = "rgb(240 240 233 / 0.4)";
    paint.lineWidth = dense;
    paint.setLineDash([4 * dense, 4 * dense]);
    paint.strokeRect(x * dense, y * dense, frame.value.width * zoom * dense, frame.value.height * zoom * dense);
    paint.setLineDash([]);
  }
  const shape = typing.value ? undefined : chosen.value;
  if (!shape) return;
  const out = outOf(shape.from);
  const grips = shapeGrips(shape, measureText).map(([, gx, gy]) => {
    const [fx, fy] = place(out, gx, gy);
    return [(fx * zoom + x) * dense, (fy * zoom + y) * dense] as const;
  });
  if (grips.length === 4) {
    paint.beginPath();
    for (const [gx, gy] of grips) paint.lineTo(gx, gy);
    paint.closePath();
    paint.strokeStyle = "rgb(23 25 25 / 0.7)";
    paint.lineWidth = 3 * dense;
    paint.stroke();
    paint.strokeStyle = "#f0f0e9";
    paint.lineWidth = dense;
    paint.setLineDash([5 * dense, 4 * dense]);
    paint.stroke();
    paint.setLineDash([]);
  }
  const half = 4.5 * dense;
  for (const [gx, gy] of grips) {
    paint.fillStyle = "#171919";
    paint.fillRect(gx - half - dense, gy - half - dense, 2 * (half + dense), 2 * (half + dense));
    paint.fillStyle = "#f0f0e9";
    paint.fillRect(gx - half, gy - half, 2 * half, 2 * half);
  }
}
watch(() => [edit.value.brightness, edit.value.contrast, edit.value.saturation], () => refresh("base"));
watch([() => edit.value.shapes, draft, () => typing.value?.index], () => refresh("layer"));
watch(
  [() => edit.value.turn, () => edit.value.angle, () => edit.value.crop, () => edit.value.fill, mode, room, held, selected, () => Boolean(typing.value)],
  () => refresh("view"),
);

// Undo and redo keep whole edits: they are small, and it keeps every kind of change undoable.
const past = ref<string[]>([]), future = ref<string[]>([]);
let settled = JSON.stringify(edit.value), settling = 0;
function commit() {
  clearTimeout(settling);
  const current = JSON.stringify(edit.value);
  if (current === settled) return;
  past.value.push(settled);
  if (past.value.length > 80) past.value.shift();
  future.value = [];
  settled = current;
}
/** For changes that arrive in a stream, such as picking a colour: one undo step once they stop. */
function settle() {
  clearTimeout(settling);
  settling = window.setTimeout(commit, 400);
}
// Set while the controls are brought in line with an edit, so that they do not write back to it.
let following = false;
function follow(change: () => void) {
  following = true;
  change();
  void nextTick(() => {
    following = false;
  });
}
function matchControls() {
  follow(() => {
    growing.value = reachesPast(edit.value.crop, frame.value);
    ratio.value = 0;
    if (edit.value.fill) paper.value = edit.value.fill;
  });
}
function step(from: Ref<string[]>, to: Ref<string[]>) {
  if (props.disabled) return;
  commit();
  const next = from.value.pop();
  if (next === undefined) return;
  to.value.push(settled);
  settled = next;
  edit.value = JSON.parse(next);
  draft.value = undefined;
  typing.value = null;
  selected.value = -1;
  matchControls();
}
const undo = () => step(past, future), redo = () => step(future, past);
function reset() {
  edit.value = blankEdit();
  selected.value = -1;
  typing.value = null;
  matchControls();
  commit();
}

function setCrop(box: Box) {
  const same = Math.abs(box.x) < 0.5 && Math.abs(box.y) < 0.5 &&
    Math.abs(box.width - frame.value.width) < 0.5 && Math.abs(box.height - frame.value.height) < 0.5;
  edit.value = { ...edit.value, crop: same ? null : box };
}
/** How far the box may reach: the picture when cropping, a wider area when growing. */
const reach = computed<Box>(() => growing.value ? growLimit(frame.value) : whole.value);
watch([ratio, growing], () => {
  if (following || !source.value) return;
  const inside = edit.value.crop ? overlap(edit.value.crop, whole.value) ?? whole.value : undefined;
  if (ratio.value) {
    // Growing fits the whole picture into the shape; cropping cuts the shape out of it.
    setCrop(
      growing.value
        ? overlap(paddedCrop(frame.value, locked.value), reach.value) ?? whole.value
        : shapedCrop(frame.value, locked.value, inside),
    );
  } else if (!growing.value && inside) {
    setCrop(inside);
  }
  commit();
});
const reachMode = computed({
  get: () => growing.value ? "out" as const : "in" as const,
  set: (value) => {
    growing.value = value === "out";
  },
});
const backdrop = computed({
  get: () => edit.value.fill !== null,
  set: (on: boolean) => {
    edit.value = { ...edit.value, fill: on ? paper.value : null };
    commit();
  },
});
watch(paper, (value) => {
  if (following || edit.value.fill === null) return;
  edit.value = { ...edit.value, fill: value };
  settle();
});
let drag: { handle: Handle; x: number; y: number; box: Box; limit: Box } | undefined;
function cropDown(event: PointerEvent, handle: Handle) {
  if (props.disabled || event.button) return;
  event.stopPropagation();
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  held.value = shown.value;
  const { zoom, x, y } = fit.value;
  // An edge cannot be pulled out of sight. Letting go re-centres the view, and it can go further.
  const visible = {
    x: (8 - x) / zoom,
    y: (8 - y) / zoom,
    width: (room.value.width - 16) / zoom,
    height: (room.value.height - 16) / zoom,
  };
  drag = {
    handle,
    x: event.clientX,
    y: event.clientY,
    box: crop.value,
    limit: growing.value ? overlap(reach.value, visible) ?? reach.value : whole.value,
  };
}
function cropMove(event: PointerEvent) {
  if (!drag) return;
  const { zoom } = fit.value;
  setCrop(
    draggedCrop(
      drag.box,
      drag.handle,
      (event.clientX - drag.x) / zoom,
      (event.clientY - drag.y) / zoom,
      drag.limit,
      locked.value,
      Math.max(8, 28 / zoom),
    ),
  );
}
function cropUp() {
  if (!drag) return;
  drag = undefined;
  held.value = undefined;
  commit();
}
function wholePicture() {
  if (props.disabled || !edit.value.crop) return;
  edit.value = { ...edit.value, crop: null };
  matchControls();
  commit();
}
function turn(direction: 1 | -1) {
  if (!source.value) return;
  edit.value = turned(edit.value, source.value, direction);
  // A fixed shape would now be on its side.
  follow(() => {
    ratio.value = 0;
  });
  commit();
}
function mirror(axis: "horizontal" | "vertical") {
  if (!source.value) return;
  edit.value = flipped(edit.value, source.value, axis);
  commit();
}

const point = (event: MouseEvent): [number, number] => {
  const box = stage.value!.getBoundingClientRect(), { zoom, x, y } = fit.value;
  return [(event.clientX - box.left - x) / zoom, (event.clientY - box.top - y) / zoom];
};
const within = ([x, y]: [number, number]) =>
  x >= shown.value.x && y >= shown.value.y &&
  x <= shown.value.x + shown.value.width && y <= shown.value.y + shown.value.height;
const kept = ([x, y]: [number, number]): [number, number] => [
  between(x, shown.value.x, shown.value.x + shown.value.width),
  between(y, shown.value.y, shown.value.y + shown.value.height),
];
function replaceShape(index: number, shape: Shape) {
  edit.value = { ...edit.value, shapes: edit.value.shapes.map((old, at) => at === index ? shape : old) };
}
function gripAt(at: [number, number]): Grip | undefined {
  const shape = chosen.value;
  if (!shape) return undefined;
  const out = outOf(shape.from), near = 10 / fit.value.zoom;
  for (const [grip, x, y] of shapeGrips(shape, measureText)) {
    const [fx, fy] = place(out, x, y);
    if (Math.hypot(fx - at[0], fy - at[1]) <= near) return grip;
  }
  return undefined;
}
function touches(index: number, at: [number, number]) {
  const shape = edit.value.shapes[index];
  if (!shape) return false;
  const back = invert(outOf(shape.from)), [x, y] = place(back, ...at);
  return hitShape(shape, x, y, 7 / fit.value.zoom * stretchOf(back), measureText);
}
function shapeAt(at: [number, number]) {
  for (let index = edit.value.shapes.length - 1; index >= 0; index--) {
    if (touches(index, at)) return index;
  }
  return -1;
}
/** Selects a drawing and sets the controls to how it was drawn. */
function select(index: number) {
  selected.value = index;
  const shape = edit.value.shapes[index];
  if (!shape) return;
  const per = grain(shape.from);
  follow(() => {
    if (shape.kind === "pixels") strength.value = between(Math.round((shape.width * per - 4) / 0.5), 1, 100);
    else if (shape.kind === "blur") strength.value = between(Math.round((shape.width * per - 1) / 0.3), 1, 100);
    else if (shape.kind !== "cover") {
      thickness.value = between(Math.round(shape.width * per / (shape.kind === "text" ? 3.5 : 1)), 1, 40);
    }
    if (isHide(shape.kind)) hide.value = shape.kind;
    if (shape.kind !== "pixels" && shape.kind !== "blur") colour.value = shape.colour;
  });
}
/** Applies a change from the controls to the selected drawing. */
function restyle(change: (shape: Shape, per: number) => Shape) {
  const shape = chosen.value;
  if (!shape || following) return;
  const next = change(shape, grain(shape.from));
  if (next === shape) return;
  replaceShape(selected.value, next);
  settle();
}
watch(colour, (value) => {
  if (typing.value) typing.value.colour = value;
  else restyle((shape) => shape.kind === "pixels" || shape.kind === "blur" ? shape : { ...shape, colour: value });
});
watch(thickness, () => {
  if (typing.value) typing.value.size = widthFor("text", grain(typing.value.from));
  else restyle((shape, per) => isHide(shape.kind) ? shape : { ...shape, width: widthFor(shape.kind, per) });
});
watch(strength, () =>
  restyle((shape, per) =>
    shape.kind === "pixels" || shape.kind === "blur" ? { ...shape, width: widthFor(shape.kind, per) } : shape
  ));
watch(hide, (kind) =>
  restyle((shape, per) =>
    isHide(shape.kind) && shape.kind !== kind
      ? { ...shape, kind, colour: colour.value, width: widthFor(kind, per) } as Shape
      : shape
  ));
function removeChosen() {
  if (!chosen.value || props.disabled) return;
  const index = selected.value;
  selected.value = -1;
  edit.value = { ...edit.value, shapes: edit.value.shapes.filter((_, at) => at !== index) };
  commit();
}

type Act = { index: number; shape: Shape; moved: boolean } & ({ grip: Grip } | { from: [number, number] });
let act: Act | undefined;
function grab(event: PointerEvent, next: Act) {
  stage.value!.setPointerCapture(event.pointerId);
  act = next;
}
function editText(index: number) {
  const shape = edit.value.shapes[index];
  if (shape?.kind !== "text" || props.disabled) return;
  select(index);
  typing.value = { index, at: shape.at, text: shape.text, from: shape.from, size: shape.width, colour: shape.colour };
  void nextTick(() => {
    typingBox.value?.focus();
    typingBox.value?.select();
  });
}
function drawDown(event: PointerEvent) {
  if (mode.value !== "draw" || props.disabled || event.button || !source.value) return;
  if (event.target === typingBox.value) return;
  root.value?.focus({ preventScroll: true });
  if (typing.value) return finishText();
  event.preventDefault();
  const at = point(event);
  const grip = gripAt(at);
  if (grip) return grab(event, { index: selected.value, shape: chosen.value!, grip, moved: false });
  if (chosen.value && touches(selected.value, at)) {
    return grab(event, { index: selected.value, shape: chosen.value, from: at, moved: false });
  }
  const under = shapeAt(at);
  if (tool.value === "select") {
    select(under);
    if (under >= 0) grab(event, { index: under, shape: edit.value.shapes[under]!, from: at, moved: false });
    return;
  }
  if (tool.value === "text" && edit.value.shapes[under]?.kind === "text") return editText(under);
  selected.value = -1;
  if (!within(at)) return;
  const { zoom } = fit.value;
  const from = invert(placement.value!);
  if (tool.value === "text") {
    typing.value = { at, text: "", from, size: widthFor("text", zoom), colour: colour.value };
    void nextTick(() => typingBox.value?.focus());
    return;
  }
  stage.value!.setPointerCapture(event.pointerId);
  const kind = tool.value === "hide" ? hide.value : tool.value;
  const drawn = { colour: colour.value, width: widthFor(kind, zoom), from };
  draft.value = kind === "pen"
    ? { ...drawn, kind, points: [...at] }
    : { ...drawn, kind, start: at, end: at };
}
function drawMove(event: PointerEvent) {
  if (mode.value !== "draw") return;
  if (act) {
    const shape = act.shape, back = invert(outOf(shape.from));
    const [x, y] = place(back, ...point(event));
    if ("grip" in act) {
      replaceShape(act.index, resizedShape(shape, act.grip, x, y, measureText, 8 / grain(shape.from)));
    } else {
      const [startX, startY] = place(back, ...act.from);
      replaceShape(act.index, movedShape(shape, x - startX, y - startY));
    }
    act.moved = true;
    return;
  }
  const shape = draft.value;
  if (!shape) return hover(event);
  const [x, y] = kept(point(event));
  if (shape.kind === "pen") {
    const count = shape.points.length;
    if (Math.hypot(x - shape.points[count - 2]!, y - shape.points[count - 1]!) * fit.value.zoom < 1.5) return;
    shape.points.push(x, y);
    triggerRef(draft);
  } else if (shape.kind !== "text") {
    draft.value = { ...shape, end: [x, y] };
  }
}
function drawUp() {
  if (act) {
    const done = act;
    act = undefined;
    if (done.moved) {
      commit();
      // A resize changes what the size control should read.
      if ("grip" in done) select(done.index);
    }
    // A plain click on selected text, with the text tool, edits it.
    else if (tool.value === "text" && done.shape.kind === "text" && "from" in done) editText(done.index);
    return;
  }
  const shape = draft.value;
  if (!shape) return;
  draft.value = undefined;
  // A click without a drag draws nothing, except with the pen.
  if (
    shape.kind !== "pen" && shape.kind !== "text" &&
    Math.hypot(shape.end[0] - shape.start[0], shape.end[1] - shape.start[1]) * fit.value.zoom < 4
  ) return;
  edit.value = { ...edit.value, shapes: [...edit.value.shapes, shape] };
  // The new drawing stays selected so it can be nudged into place straight away.
  // Pen strokes do not, so that the next stroke can start on top of the last.
  if (shape.kind !== "pen") selected.value = edit.value.shapes.length - 1;
  commit();
}
function hover(event: PointerEvent) {
  if (event.pointerType === "touch") return;
  const at = point(event), grip = gripAt(at);
  cursor.value = grip
    ? grip === "nw" || grip === "se" ? "nwse-resize" : grip === "ne" || grip === "sw" ? "nesw-resize" : "grab"
    : chosen.value && touches(selected.value, at)
    ? "move"
    : tool.value === "select"
    ? shapeAt(at) >= 0 ? "pointer" : "default"
    : !within(at)
    ? "not-allowed"
    : tool.value === "text"
    ? "text"
    : "crosshair";
}
function again(event: MouseEvent) {
  if (mode.value !== "draw" || props.disabled || event.target === typingBox.value) return;
  const under = shapeAt(point(event));
  if (edit.value.shapes[under]?.kind === "text") editText(under);
}
function finishText() {
  const entry = typing.value;
  typing.value = null;
  if (!entry) return;
  const text = entry.text.trimEnd().slice(0, 500);
  const shapes = [...edit.value.shapes];
  if (entry.index !== undefined) {
    const old = shapes[entry.index];
    if (old?.kind !== "text") return;
    if (text.trim()) shapes[entry.index] = { ...old, text, colour: entry.colour, width: entry.size };
    else {
      shapes.splice(entry.index, 1);
      selected.value = -1;
    }
  } else if (text.trim()) {
    shapes.push({ kind: "text", at: entry.at, text, colour: entry.colour, width: entry.size, from: entry.from });
    selected.value = shapes.length - 1;
  } else return;
  edit.value = { ...edit.value, shapes };
  commit();
}
watch(mode, () => {
  if (typing.value) finishText();
  selected.value = -1;
  held.value = undefined;
});
watch(tool, (value) => {
  if (typing.value) finishText();
  if (value !== "select") selected.value = -1;
});
function keys(event: KeyboardEvent) {
  if (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && (key === "z" || key === "y")) {
    event.preventDefault();
    if (key === "y" || event.shiftKey) redo();
    else undo();
    return;
  }
  // The rest act on the selected drawing, and only from the picture, not from a control.
  const shape = chosen.value;
  if (!shape || props.disabled || !(event.target === root.value || stage.value?.contains(event.target as Node))) return;
  if (key === "delete" || key === "backspace") {
    event.preventDefault();
    removeChosen();
  } else if (key === "escape") {
    selected.value = -1;
  } else if (key.startsWith("arrow")) {
    event.preventDefault();
    const far = (event.shiftKey ? 10 : 1) / fit.value.zoom;
    const dx = key === "arrowleft" ? -far : key === "arrowright" ? far : 0;
    const dy = key === "arrowup" ? -far : key === "arrowdown" ? far : 0;
    const back = invert(outOf(shape.from)), [zeroX, zeroY] = place(back, 0, 0), [x, y] = place(back, dx, dy);
    replaceShape(selected.value, movedShape(shape, x - zeroX, y - zeroY));
    settle();
  }
}

onMounted(async () => {
  observer = new ResizeObserver(([entry]) => {
    if (entry) room.value = { width: entry.contentRect.width, height: entry.contentRect.height };
  });
  observer.observe(stage.value!);
  try {
    const loaded = await heldBitmap(props.file);
    if (gone) return;
    bitmap = loaded;
    scale = Math.min(1, 1600 / Math.max(loaded.width, loaded.height));
    source.value = { width: loaded.width, height: loaded.height };
    matchControls();
    emit("loaded", source.value);
    refresh("base");
  } catch {
    if (!gone) emit("failed", "This browser cannot read that image. Try PNG, JPEG or WebP.");
  }
});
onBeforeUnmount(() => {
  gone = true;
  commit();
  observer?.disconnect();
  cancelAnimationFrame(queued);
  for (const used of [base, layer]) if (used) used.width = used.height = 0;
});
</script>
<template>
  <div ref="root" class="editor" tabindex="-1" @keydown="keys">
    <div class="editor-bar">
      <UiSegment v-model="mode" label="Editing mode" :options="modes" :disabled="disabled" />
      <span v-if="size" class="editor-size">{{ size.width }} × {{ size.height }}</span>
      <span class="editor-history">
        <button class="icon-button" type="button" aria-label="Undo" title="Undo (Ctrl+Z)" :disabled="!past.length || disabled" @click="undo"><Undo2 aria-hidden="true" /></button>
        <button class="icon-button" type="button" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" :disabled="!future.length || disabled" @click="redo"><Redo2 aria-hidden="true" /></button>
        <button class="button button-quiet" type="button" :disabled="disabled || isBlank(edit)" @click="reset">Reset</button>
      </span>
    </div>
    <div
      ref="stage"
      class="editor-stage"
      :class="`editor-${mode}`"
      :style="mode === 'draw' ? { cursor } : undefined"
      @pointerdown="drawDown"
      @pointermove="drawMove"
      @pointerup="drawUp"
      @pointercancel="drawUp"
      @dblclick="again"
    >
      <canvas ref="canvas" role="img" :aria-label="`Preview of ${file.name}`" />
      <div
        v-if="mode === 'crop' && source"
        class="crop-box"
        :style="cropStyle"
        title="Double-click for the whole picture"
        @pointerdown="cropDown($event, 'move')"
        @pointermove="cropMove"
        @pointerup="cropUp"
        @pointercancel="cropUp"
        @dblclick="wholePicture"
      >
        <span v-for="handle in handles" :key="handle" class="crop-handle" :data-handle="handle" @pointerdown="cropDown($event, handle)" />
      </div>
      <textarea
        v-if="typing"
        ref="typingBox"
        v-model="typing.text"
        class="editor-text"
        :style="typingStyle"
        rows="1"
        aria-label="Text to place"
        placeholder="Type, then Enter"
        @keydown.enter.exact.prevent="finishText"
        @keydown.esc.stop="typing = null"
        @blur="finishText"
      />
      <p v-if="!source" class="editor-wait" role="status">Opening…</p>
    </div>
    <div class="editor-controls">
      <template v-if="mode === 'crop'">
        <UiSegment v-model="reachMode" label="Crop or grow" :options="reaches" :disabled="disabled" />
        <UiSelect v-model="ratio" label="Shape" :options="ratios" :disabled="disabled" />
        <span class="editor-buttons">
          <button class="icon-button" type="button" aria-label="Rotate left" title="Rotate left" :disabled="disabled" @click="turn(-1)"><RotateCcw aria-hidden="true" /></button>
          <button class="icon-button" type="button" aria-label="Rotate right" title="Rotate right" :disabled="disabled" @click="turn(1)"><RotateCw aria-hidden="true" /></button>
          <button class="icon-button" type="button" aria-label="Flip horizontally" title="Flip horizontally" :disabled="disabled" @click="mirror('horizontal')"><FlipHorizontal2 aria-hidden="true" /></button>
          <button class="icon-button" type="button" aria-label="Flip vertically" title="Flip vertically" :disabled="disabled" @click="mirror('vertical')"><FlipVertical2 aria-hidden="true" /></button>
        </span>
        <div class="editor-slide"><span>Straighten</span><UiSlider v-model="angle" label="Straighten" :min="-45" :max="45" :reset="0" unit="°" :disabled="disabled" @end="commit" /></div>
        <template v-if="growing || backdrop">
          <UiSwitch v-model="backdrop" :disabled="disabled">Background</UiSwitch>
          <UiColor v-if="backdrop" v-model="paper" label="Background colour" :swatches="papers" :disabled="disabled" />
          <span v-else class="editor-note">Added space is see-through.</span>
        </template>
      </template>
      <template v-else-if="mode === 'adjust'">
        <div class="editor-slide"><span>Brightness</span><UiSlider v-model="brightness" label="Brightness" :min="-100" :max="100" :reset="0" :disabled="disabled" @end="commit" /></div>
        <div class="editor-slide"><span>Contrast</span><UiSlider v-model="contrast" label="Contrast" :min="-100" :max="100" :reset="0" :disabled="disabled" @end="commit" /></div>
        <div class="editor-slide"><span>Saturation</span><UiSlider v-model="saturation" label="Saturation" :min="-100" :max="100" :reset="0" :disabled="disabled" @end="commit" /></div>
      </template>
      <template v-else>
        <UiSegment v-model="tool" label="Drawing tool" :options="tools" :icons="toolIcons" :disabled="disabled" />
        <button v-if="chosen" class="icon-button editor-remove" type="button" aria-label="Delete drawing" title="Delete (Del)" :disabled="disabled" @click="removeChosen"><Trash2 aria-hidden="true" /></button>
        <template v-if="panel === 'ink'">
          <UiColor v-model="colour" label="Colour" :swatches="inks" :disabled="disabled" />
          <div class="editor-slide"><span>Size</span><UiSlider v-model="thickness" label="Size" :min="1" :max="40" :reset="6" :disabled="disabled" @end="commit" /></div>
        </template>
        <template v-else-if="panel === 'hide'">
          <UiSegment v-model="hide" label="How to hide" :options="hides" :disabled="disabled" />
          <UiColor v-if="hide === 'cover'" v-model="colour" label="Colour" :swatches="inks" :disabled="disabled" />
          <div v-else class="editor-slide"><span>Strength</span><UiSlider v-model="strength" label="Strength" :min="1" :max="100" :reset="35" :disabled="disabled" @end="commit" /></div>
        </template>
        <span v-else class="editor-note">Click a drawing to move, resize or delete it.</span>
      </template>
    </div>
  </div>
</template>
