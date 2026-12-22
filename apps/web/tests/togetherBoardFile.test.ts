import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as Y from "yjs";
import {
  BOARD_FORMAT,
  readBoardFile,
  writeBoardFile,
  writeBoardFiles,
} from "../utils/together/boardFile";
import { isRoomBoard, opensInRoom, roomBoards } from "../utils/together/files";
import { readShapes, type ShapeInput, writeShape } from "../utils/together/model";

const limits = { shapes: 4000, imageBytes: 600 * 1024 };
// The smallest thing the board takes for a PNG: its first bytes.
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** A board as a room holds it, read back the way the page reads it. */
function board(inputs: ShapeInput[]) {
  const doc = new Y.Doc();
  const stored = doc.getMap<Y.Map<unknown>>("shapes");
  doc.transact(() =>
    inputs.forEach((input, index) =>
      writeShape(stored, `s${String(index).padStart(4, "0")}`, { ...input, z: index, by: "55" })
    )
  );
  return readShapes(stored);
}
const drawn: ShapeInput[] = [
  { type: "rect", x: 10, y: 20, w: 120, h: 80, color: "#ff7810", fill: true, size: 3 },
  { type: "pen", x: 5, y: 6, w: 0, h: 0, color: "#4cc2ff", size: 1, points: [0, 0, 12.5, 8, 30, -4.2] },
  { type: "note", x: -40, y: 300, w: 160, h: 160, text: "Ship on Friday — für alle" },
  { type: "arrow", x: 0, y: 0, w: -90, h: 45 },
  { type: "image", x: 200, y: 200, w: 64, h: 48, image: png },
];
const plain = (shapes: ShapeInput[]) =>
  shapes.map((shape) => ({ ...shape, image: shape.image ? [...shape.image] : undefined }));

test("a board written to a file opens as the same board", () => {
  const shapes = board(drawn);
  const text = writeBoardFile("Plans", shapes);
  const file = JSON.parse(text);
  assert.equal(file.format, BOARD_FORMAT);
  assert.equal(file.version, 1);
  assert.equal(file.shapes.length, 5);
  // Who drew what stays in the room.
  assert.ok(!text.includes('"by"') && !text.includes('"55"'));

  const opened = readBoardFile(text, limits);
  assert.equal(opened.title, "Plans");
  assert.equal(opened.skipped, 0);
  assert.equal(opened.part, undefined);
  assert.equal(opened.imageBytes, png.length);
  assert.deepEqual(plain(board(opened.shapes)), plain(shapes));
});

test("a file that is not a board is refused with a plain reason", () => {
  for (
    const source of [
      "",
      "not json",
      "[]",
      "null",
      '{"format":"something-else","version":1,"shapes":[]}',
      '{"format":"mpeg-v-board","version":1}',
      '{"format":"mpeg-v-board","version":0,"shapes":[]}',
      '{"format":"mpeg-v-board","version":"1","shapes":[]}',
    ]
  ) assert.throws(() => readBoardFile(source, limits), /This is not a board file\./);
  assert.throws(
    () => readBoardFile('{"format":"mpeg-v-board","version":2,"shapes":[]}', limits),
    /newer MPEG-V/,
  );
});

test("only what a board would accept is kept from a file", () => {
  const big = "A".repeat(4096);
  const opened = readBoardFile(
    JSON.stringify({
      format: BOARD_FORMAT,
      version: 1,
      title: 7,
      shapes: [
        { type: "rect", x: "left", y: 1e99, w: -30, h: 20, color: "red", size: 9, fill: "yes", text: 5 },
        { type: "script", x: 0, y: 0 },
        null,
        "rect",
        { type: "pen", x: 0, y: 0, points: [1] },
        { type: "pen", x: 0, y: 0, points: [0, 0, "a", 5, 5] },
        { type: "image", x: 0, y: 0, w: 10, h: 10, image: "!!!" },
        { type: "image", x: 0, y: 0, w: 10, h: 10, image: btoa("<svg onload=alert(1)>") },
        { type: "image", x: 0, y: 0, w: 10, h: 10, image: big },
        { type: "text", x: 1, y: 2, w: 100, h: 20, text: "x".repeat(9000) },
      ],
    }),
    { shapes: 4000, imageBytes: 1024 },
  );
  assert.equal(opened.title, "");
  assert.deepEqual(opened.shapes.map((shape) => shape.type), ["rect", "pen", "text"]);
  assert.equal(opened.skipped, 7);
  const [rect, pen, text] = opened.shapes;
  assert.deepEqual(
    { x: rect!.x, y: rect!.y, w: rect!.w, color: rect!.color, size: rect!.size, fill: rect!.fill, text: rect!.text },
    { x: 0, y: 1e7, w: 30, color: "#f0f0e9", size: 2, fill: false, text: "" },
  );
  assert.deepEqual(pen!.points, [0, 0, 5, 5]);
  assert.equal(text!.text!.length, 4000);
  // No more shapes than a board holds.
  const many = JSON.stringify({
    format: BOARD_FORMAT,
    version: 1,
    shapes: Array.from({ length: 12 }, () => ({ type: "rect", x: 0, y: 0, w: 1, h: 1 })),
  });
  const capped = readBoardFile(many, { shapes: 10, imageBytes: 1024 });
  assert.equal(capped.shapes.length, 10);
  assert.equal(capped.skipped, 2);
});

test("a board too large for one file is written as parts that go back together", () => {
  const picture = new Uint8Array(3000);
  picture.set(png);
  const shapes = board(
    Array.from({ length: 9 }, (_, index): ShapeInput => ({
      type: "image",
      x: index * 10,
      y: 0,
      w: 10,
      h: 10,
      image: picture,
    })),
  );
  // One file when it fits.
  const whole = writeBoardFiles("Big", shapes, { first: 1e6, rest: 1e6 }, "abc123def");
  assert.equal(whole.length, 1);
  assert.equal(readBoardFile(whole[0]!, limits).part, undefined);

  // Each picture is about 4 KiB as text: a smaller first file, then two to a file.
  const parts = writeBoardFiles("Big", shapes, { first: 5000, rest: 9000 }, "abc123def");
  const bytes = parts.map((part) => new TextEncoder().encode(part).length);
  assert.ok(parts.length > 3);
  assert.ok(bytes[0]! <= 5000);
  assert.ok(bytes.slice(1).every((size) => size <= 9000));
  const opened = parts.map((part) => readBoardFile(part, limits));
  assert.deepEqual(
    opened.map((part) => part.part),
    parts.map((_, index) => ({ set: "abc123def", index: index + 1, of: parts.length })),
  );
  assert.equal(opened.reduce((sum, part) => sum + part.shapes.length, 0), 9);
  assert.deepEqual(
    opened.flatMap((part) => part.shapes.map((shape) => shape.x)),
    shapes.map((shape) => shape.x),
  );
  // A shape larger than a whole file still leaves, in a file of its own.
  const tight = writeBoardFiles("Big", shapes, { first: 100, rest: 100 }, "abc123def");
  assert.equal(tight.length, 9);
  // A part's label is only believed when it makes sense.
  const mislabelled = JSON.parse(parts[0]!);
  for (const part of [{ set: "abc123def", index: 5, of: 2 }, { set: "../x", index: 1, of: 2 }, { set: "abc123def", index: 1, of: 1 }, "1/2"]) {
    assert.equal(readBoardFile(JSON.stringify({ ...mislabelled, part }), limits).part, undefined);
  }
});

test("board files open in the room, and take the picture sent along with them", () => {
  assert.ok(isRoomBoard({ name: "Plans.mvboard", type: "" }));
  assert.ok(isRoomBoard({ name: "PLANS.MVBOARD", type: "application/json" }));
  assert.ok(!isRoomBoard({ name: "Plans.json", type: "application/json" }));
  assert.ok(opensInRoom({ name: "Plans.mvboard", type: "" }));
  const files = [
    { name: "Plans.png", type: "image/png" },
    { name: "Plans.mvboard", type: "" },
    { name: "Plans 2 of 3.mvboard", type: "" },
    { name: "holiday.png", type: "image/png" },
    { name: "Plans.pdf", type: "application/pdf" },
  ];
  const { boards, rest } = roomBoards(files);
  assert.deepEqual(boards.map((file) => file.name), ["Plans.mvboard", "Plans 2 of 3.mvboard"]);
  assert.deepEqual(rest.map((file) => file.name), ["holiday.png", "Plans.pdf"]);
  // Without a board among them, every file stays where it was going.
  assert.deepEqual(roomBoards(files.slice(3)), { boards: [], rest: files.slice(3) });
});
