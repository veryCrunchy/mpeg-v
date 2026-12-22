import assert from "node:assert/strict";
import test from "node:test";
import {
  adjustPixels,
  blankEdit,
  draggedCrop,
  fillScale,
  growLimit,
  hitShape,
  movedShape,
  overlap,
  paddedCrop,
  reachesPast,
  resizedShape,
  shapeBounds,
  shapeGrips,
  stretchOf,
  type Shape,
  flipped,
  frameSize,
  invert,
  isBlank,
  multiply,
  outputSize,
  place,
  shapedCrop,
  toFrame,
  turned,
  validEdit,
  type ImageEdit,
} from "../utils/imageEdit";

const source = { width: 400, height: 200 };
const whole = { x: 0, y: 0, ...source };
const near = (actual: number[], expected: number[]) =>
  actual.forEach((value, index) =>
    assert.ok(Math.abs(value - expected[index]!) < 1e-6, `${actual} is not ${expected}`)
  );

test("an untouched edit leaves every point where it was", () => {
  const edit = blankEdit();
  assert.ok(isBlank(edit));
  assert.deepEqual(frameSize(source, edit), source);
  near(place(toFrame(source, edit), 30, 40), [30, 40]);
  assert.deepEqual(outputSize(source, edit), source);
});

test("a clockwise quarter turn swaps the sides and moves the top left to the top right", () => {
  const edit = turned(blankEdit(), source, 1);
  assert.deepEqual(frameSize(source, edit), { width: 200, height: 400 });
  near(place(toFrame(source, edit), 0, 0), [200, 0]);
  near(place(toFrame(source, edit), 400, 0), [200, 400]);
  assert.ok(!isBlank(edit));
});

test("four quarter turns, or a turn there and back, return to the start", () => {
  let edit: ImageEdit = { ...blankEdit(), crop: { x: 10, y: 20, width: 100, height: 50 } };
  const start = structuredClone(edit);
  for (let count = 0; count < 4; count++) edit = turned(edit, source, 1);
  assert.deepEqual(edit, start);
  assert.deepEqual(turned(turned(edit, source, 1), source, -1), start);
});

test("the crop follows the picture through turns and flips", () => {
  const crop = { x: 10, y: 20, width: 100, height: 50 };
  const before = { ...blankEdit(), crop };
  // The crop's top-left source point must stay a corner of the crop afterwards.
  for (const after of [turned(before, source, 1), turned(before, source, -1), flipped(before, source, "horizontal"), flipped(before, source, "vertical")]) {
    const [x, y] = place(toFrame(source, after), 10, 20);
    const box = after.crop!;
    assert.ok([box.x, box.x + box.width].some((edge) => Math.abs(edge - x) < 1e-6));
    assert.ok([box.y, box.y + box.height].some((edge) => Math.abs(edge - y) < 1e-6));
  }
});

test("flipping mirrors the frame and reverses the straightening", () => {
  const edit = flipped({ ...blankEdit(), angle: 10 }, source, "horizontal");
  assert.equal(edit.angle, -10);
  near(place(toFrame(source, { ...edit, angle: 0 }), 0, 0), [400, 0]);
  assert.deepEqual(flipped(edit, source, "horizontal"), { ...blankEdit(), angle: 10 });
});

test("a straightened picture still covers its whole frame", () => {
  for (const angle of [-45, -12, 7, 45]) {
    const edit = { ...blankEdit(), angle };
    assert.ok(fillScale(source, angle) > 1);
    const back = invert(toFrame(source, edit));
    for (const [x, y] of [[0, 0], [400, 0], [0, 200], [400, 200]] as const) {
      const [sx, sy] = place(back, x, y);
      assert.ok(sx > -1e-6 && sx < 400 + 1e-6 && sy > -1e-6 && sy < 200 + 1e-6, `corner ${x},${y} at ${angle}°`);
    }
  }
});

test("a placement and its inverse cancel out", () => {
  const matrix = toFrame(source, turned({ ...blankEdit(), angle: 20 }, source, 1));
  near(multiply(matrix, invert(matrix)), [1, 0, 0, 1, 0, 0]);
});

test("a shaped crop is the largest that fits, and stays near the old one", () => {
  assert.deepEqual(shapedCrop(source, 1), { x: 100, y: 0, width: 200, height: 200 });
  assert.deepEqual(shapedCrop(source, 4), { x: 0, y: 50, width: 400, height: 100 });
  const around = shapedCrop(source, 1, { x: 300, y: 100, width: 100, height: 100 });
  assert.deepEqual(around, { x: 300, y: 100, width: 100, height: 100 });
});

test("dragging the crop keeps it inside the frame and above the smallest size", () => {
  const box = { x: 100, y: 50, width: 200, height: 100 };
  assert.deepEqual(draggedCrop(box, "move", 500, -500, whole), { ...box, x: 200, y: 0 });
  assert.deepEqual(draggedCrop(box, "se", 500, 500, whole), { x: 100, y: 50, width: 300, height: 150 });
  assert.deepEqual(draggedCrop(box, "nw", 500, 500, whole), { x: 284, y: 134, width: 16, height: 16 });
  assert.deepEqual(draggedCrop(box, "w", -40, 0, whole), { x: 60, y: 50, width: 240, height: 100 });
});

test("a crop with a fixed shape keeps that shape while dragged", () => {
  const box = { x: 100, y: 50, width: 100, height: 100 };
  for (const handle of ["n", "s", "e", "w", "ne", "nw", "se", "sw"] as const) {
    for (const [dx, dy] of [[30, 20], [-30, -20], [900, 900], [-900, -900]] as const) {
      const next = draggedCrop(box, handle, dx, dy, whole, 1);
      assert.ok(Math.abs(next.width - next.height) < 1e-6, `${handle} ${dx},${dy}`);
      assert.ok(next.x > -1e-6 && next.y > -1e-6 && next.x + next.width < 400 + 1e-6 && next.y + next.height < 200 + 1e-6, `${handle} ${dx},${dy} leaves the frame`);
      assert.ok(next.width >= 16 - 1e-6);
    }
  }
});

test("pixel adjustments leave untouched pictures alone and saturate to grey", () => {
  const pixels = new Uint8ClampedArray([200, 100, 50, 255]);
  adjustPixels(pixels, 0, 0, 0);
  assert.deepEqual([...pixels], [200, 100, 50, 255]);
  adjustPixels(pixels, 0, 0, -100);
  assert.equal(pixels[0], pixels[1]);
  assert.equal(pixels[1], pixels[2]);
  assert.equal(pixels[3], 255);
  const bright = new Uint8ClampedArray([100, 100, 100, 255]);
  adjustPixels(bright, 50, 0, 0);
  assert.deepEqual([...bright], [150, 150, 150, 255]);
});

test("only well-formed edits are accepted back", () => {
  assert.ok(validEdit(blankEdit()));
  assert.ok(validEdit(turned({ ...blankEdit(), angle: -45 }, source, 1)));
  assert.ok(!validEdit(null));
  assert.ok(!validEdit({ ...blankEdit(), turn: [1, 0, 0, 2] }));
  assert.ok(!validEdit({ ...blankEdit(), turn: [1, 1, 1, 1] }));
  assert.ok(!validEdit({ ...blankEdit(), angle: 90 }));
  assert.ok(!validEdit({ ...blankEdit(), crop: { x: 0, y: 0, width: 0, height: 10 } }));
});

// Every letter is as wide as half its height, which is close enough to test with.
const measure = (text: string, size: number) => text.length * size / 2;
const from = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number];

test("growing lets the crop reach past the picture, up to a limit", () => {
  const limit = growLimit(source);
  assert.deepEqual(limit, { x: -400, y: -400, width: 1200, height: 1000 });
  const box = { x: 0, y: 0, width: 400, height: 200 };
  const grown = draggedCrop(box, "e", 150, 0, limit);
  assert.deepEqual(grown, { x: 0, y: 0, width: 550, height: 200 });
  assert.ok(reachesPast(grown, source));
  assert.ok(!reachesPast(box, source));
  assert.deepEqual(draggedCrop(box, "nw", -5000, -5000, limit), { x: -400, y: -400, width: 800, height: 600 });
  // A large picture gets room in step with its own size: up to three times it.
  const huge = growLimit({ width: 6000, height: 4000 });
  assert.ok(huge.width * huge.height <= 3 * 6000 * 4000);
  assert.ok(huge.x < 0);
});

test("a padded shape holds the whole picture", () => {
  assert.deepEqual(paddedCrop(source, 1), { x: 0, y: -100, width: 400, height: 400 });
  assert.deepEqual(paddedCrop(source, 4), { x: -200, y: 0, width: 800, height: 200 });
  assert.deepEqual(paddedCrop(source, 2), { x: 0, y: 0, width: 400, height: 200 });
  assert.deepEqual(overlap({ x: -50, y: 20, width: 100, height: 500 }, whole), { x: 0, y: 20, width: 50, height: 180 });
  assert.equal(overlap({ x: 500, y: 0, width: 10, height: 10 }, whole), null);
});

test("an edit with added space and a background is valid, a bad colour is not", () => {
  const edit = { ...blankEdit(), crop: { x: -40, y: -10, width: 480, height: 220 }, fill: "#ffffff" };
  assert.ok(validEdit(edit));
  assert.ok(!isBlank({ ...blankEdit(), fill: "#000000" }));
  assert.ok(!validEdit({ ...edit, fill: "red" }));
  assert.deepEqual(outputSize(source, edit), { width: 480, height: 220 });
});

test("drawings can be found, moved and resized", () => {
  const box: Shape = { kind: "box", colour: "#ff0000", width: 4, from, start: [10, 10], end: [60, 40] };
  assert.deepEqual(shapeBounds(box, measure), { x: 10, y: 10, width: 50, height: 30 });
  assert.ok(hitShape(box, 30, 20, 0, measure));
  assert.ok(!hitShape(box, 80, 20, 5, measure));
  const moved = movedShape(box, 5, -5) as typeof box;
  assert.deepEqual([moved.start, moved.end], [[15, 5], [65, 35]]);
  // Dragging the top-left corner keeps the bottom-right one where it is.
  const resized = resizedShape(box, "nw", 0, 0, measure) as typeof box;
  assert.deepEqual(shapeBounds(resized, measure), { x: 0, y: 0, width: 60, height: 40 });

  const line: Shape = { kind: "arrow", colour: "#ff0000", width: 4, from, start: [0, 0], end: [100, 0] };
  assert.ok(hitShape(line, 50, 3, 2, measure));
  assert.ok(!hitShape(line, 50, 10, 2, measure));
  assert.deepEqual(shapeGrips(line, measure).map(([grip]) => grip), ["start", "end"]);
  assert.deepEqual((resizedShape(line, "end", 40, 30, measure) as typeof line).end, [40, 30]);

  const pen: Shape = { kind: "pen", colour: "#ff0000", width: 2, from, points: [0, 0, 10, 0, 10, 10] };
  assert.ok(hitShape(pen, 10, 5, 1, measure));
  assert.ok(!hitShape(pen, 0, 10, 1, measure));
  assert.deepEqual((resizedShape(pen, "se", 20, 20, measure) as typeof pen).points, [0, 0, 20, 0, 20, 20]);
  assert.deepEqual((movedShape(pen, 1, 2) as typeof pen).points, [1, 2, 11, 2, 11, 12]);
});

test("text keeps its proportions when resized and never gets smaller than the least size", () => {
  const text: Shape = { kind: "text", colour: "#ffffff", width: 20, from, at: [100, 50], text: "Hello\nyou" };
  assert.deepEqual(shapeBounds(text, measure), { x: 100, y: 50, width: 50, height: 48 });
  const bigger = resizedShape(text, "se", 200, 146, measure) as typeof text;
  assert.equal(bigger.width, 40);
  assert.deepEqual(bigger.at, [100, 50]);
  // From the top-left corner the bottom-right corner stays put.
  const upward = resizedShape(text, "nw", 50, 2, measure) as typeof text;
  const bounds = shapeBounds(upward, measure);
  near([bounds.x + bounds.width, bounds.y + bounds.height], [150, 98]);
  assert.equal((resizedShape(text, "se", 100, 50, measure, 8) as typeof text).width, 8);
});

test("the stretch of a placement is how much longer lengths become", () => {
  near([stretchOf([2, 0, 0, 2, 5, 5])], [2]);
  near([stretchOf(toFrame(source, { ...blankEdit(), angle: 10 }))], [fillScale(source, 10)]);
});
