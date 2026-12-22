import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getSchema } from "@tiptap/core";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import * as Y from "yjs";
import {
  arrowHead,
  boardSvg,
  boundsOf,
  drawShape,
  fitView,
  hits,
  markup,
  penPath,
  penPoints,
  pick,
  remap,
  resizeBox,
  snapAngle,
  textLayout,
  toBoard,
  toScreen,
  unionOf,
  wrapText,
  zoomAt,
  type DrawContext,
} from "../utils/together/board";
import { docExtensions } from "../utils/together/docSchema";
import {
  fromMarkdown,
  fromPlainText,
  linkHref,
  toMarkdown,
  toPlainText,
  type DocNode,
} from "../utils/together/markdown";
import {
  addItem,
  bodyOf,
  extendStroke,
  imageType,
  initials,
  listItems,
  nextTitle,
  patchShape,
  readPresence,
  readShape,
  readShapes,
  removeItem,
  renameItem,
  seedRoom,
  shapesOf,
  uniquePeople,
  writeShape,
  type Shape,
} from "../utils/together/model";

/** Two documents kept in step, as the relay would. */
function pair() {
  const a = new Y.Doc(), b = new Y.Doc();
  a.on("update", (update, origin) => origin !== "sync" && Y.applyUpdate(b, update, "sync"));
  b.on("update", (update, origin) => origin !== "sync" && Y.applyUpdate(a, update, "sync"));
  return [a, b] as const;
}
/** Every letter is eight units wide. */
const context: DrawContext = {
  measure: (text, size) => text.length * size / 2,
  href: () => "data:image/png;base64,AAAA",
};
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0]);

test("a room starts with one board and one document, however many arrive at once", () => {
  const a = new Y.Doc(), b = new Y.Doc();
  // Both find the room empty before hearing from each other.
  seedRoom(a);
  seedRoom(b);
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  for (const doc of [a, b]) {
    assert.deepEqual(
      listItems(doc).map(({ id, kind, title }) => [id, kind, title]),
      [["board-1", "board", "Board"], ["doc-1", "doc", "Document"]],
    );
  }
  seedRoom(a);
  assert.equal(listItems(a).length, 2);
  assert.ok(shapesOf(a, "board-1"));
  assert.ok(bodyOf(a, "doc-1"));
  assert.equal(shapesOf(a, "doc-1"), undefined);
  assert.equal(bodyOf(a, "missing"), undefined);
});

test("boards and documents can be added, renamed and removed by anyone", () => {
  const [a, b] = pair();
  seedRoom(a);
  const board = addItem(a, "board")!;
  const doc = addItem(b, "doc", { title: "  Minutes  " })!;
  assert.deepEqual(listItems(a), listItems(b));
  assert.deepEqual(listItems(a).map((item) => item.title), ["Board", "Document", "Board 2", "Minutes"]);
  assert.equal(nextTitle(listItems(a), "doc"), "Document 2");
  renameItem(b, board, "Sketches");
  renameItem(b, board, "   ");
  renameItem(a, doc, "x".repeat(200));
  assert.equal(listItems(a).find((item) => item.id === board)!.title, "Sketches");
  assert.equal(listItems(b).find((item) => item.id === doc)!.title.length, 60);
  removeItem(a, "board-1");
  assert.equal(listItems(b).some((item) => item.id === "board-1"), false);
  // The room's limit stops a further one.
  assert.equal(addItem(a, "board", { most: 3 }), undefined);
  assert.equal(listItems(a).length, 3);
  // Junk written by another client is skipped, not shown.
  a.getMap("items").set("junk", "text");
  const broken = new Y.Map();
  broken.set("kind", "board");
  a.getMap("items").set("broken", broken);
  assert.equal(listItems(b).length, 3);
});

test("shapes are read defensively and kept back to front", () => {
  const doc = new Y.Doc();
  seedRoom(doc);
  const shapes = shapesOf(doc, "board-1")!;
  doc.transact(() => {
    writeShape(shapes, "b", { type: "rect", x: 10, y: 20, w: 100, h: 50, z: 2, color: "#FF7810", fill: true, size: 3, by: "1" });
    writeShape(shapes, "a", { type: "arrow", x: 0, y: 0, w: -40, h: 30, z: 1 });
    writeShape(shapes, "c", { type: "note", x: 0, y: 0, w: 180, h: 180, z: 2, text: "hello" });
    writeShape(shapes, "p", { type: "image", x: 0, y: 0, w: 10, h: 10, z: 5, image: png });
    writeShape(shapes, "bad-image", { type: "image", x: 0, y: 0, w: 10, h: 10, image: new Uint8Array([1, 2, 3]) });
    const odd = new Y.Map<unknown>();
    odd.set("t", "rect");
    odd.set("x", "left");
    odd.set("y", Number.NaN);
    odd.set("w", -1e12);
    odd.set("c", "red; background:url(x)");
    odd.set("s", 99);
    odd.set("text", 5);
    shapes.set("odd", odd);
    const unknown = new Y.Map<unknown>();
    unknown.set("t", "script");
    shapes.set("unknown", unknown);
    shapes.set("text", "nope" as never);
  });
  const read = readShapes(shapes);
  assert.deepEqual(read.map((shape) => shape.id), ["odd", "a", "b", "c", "p"]);
  const rect = read.find((shape) => shape.id === "b")!;
  assert.deepEqual(
    [rect.color, rect.fill, rect.size, rect.by],
    ["#ff7810", true, 3, "1"],
  );
  const odd = read[0]!;
  assert.deepEqual([odd.x, odd.y, odd.w, odd.color, odd.size, odd.text], [0, 0, 1e7, "#f0f0e9", 2, ""]);
  assert.equal(read.find((shape) => shape.id === "c")!.color, "#ffd166");
  // A line keeps its direction; a box never has a negative size.
  assert.deepEqual([read[1]!.w, read[1]!.h], [-40, 30]);
  doc.transact(() => patchShape(shapes, "b", { x: 5, color: "#3ecf8e", fill: false }));
  assert.deepEqual(
    (({ x, y, color, fill }) => [x, y, color, fill])(readShape("b", shapes.get("b"))!),
    [5, 20, "#3ecf8e", false],
  );
  assert.equal(readShape("x", undefined), undefined);
  assert.equal(imageType(png), "image/png");
  assert.equal(imageType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "image/jpeg");
  assert.equal(imageType(new TextEncoder().encode("RIFF0000WEBPVP8 ")), "image/webp");
  assert.equal(imageType(new TextEncoder().encode("<svg onload=alert(1)>")), undefined);
});

test("two people drawing and moving at once keep everything", () => {
  const [a, b] = pair();
  seedRoom(a);
  const onA = shapesOf(a, "board-1")!, onB = shapesOf(b, "board-1")!;
  a.transact(() => writeShape(onA, "stroke", { type: "pen", x: 100, y: 100, z: 1, points: [0, 0] }));
  b.transact(() => writeShape(onB, "box", { type: "rect", x: 0, y: 0, w: 10, h: 10, z: 2 }));
  // One keeps drawing while the other moves the box and recolours the stroke.
  a.transact(() => extendStroke(onA, "stroke", [10, 5, 20.04, -8]));
  b.transact(() => patchShape(onB, "box", { x: 50 }));
  a.transact(() => patchShape(onA, "box", { color: "#ff66e0" }));
  b.transact(() => patchShape(onB, "stroke", { color: "#7a7dff" }));
  a.transact(() => extendStroke(onA, "stroke", [30, 0]));
  assert.deepEqual(readShapes(onA), readShapes(onB));
  const [stroke, box] = readShapes(onB) as [Shape, Shape];
  assert.deepEqual(stroke.points, [0, 0, 10, 5, 20, -8, 30, 0]);
  assert.deepEqual([stroke.ox, stroke.oy, stroke.nw, stroke.nh], [0, -8, 30, 13]);
  assert.deepEqual([stroke.color, box.color, box.x], ["#7a7dff", "#ff66e0", 50]);
  // Undo takes back only what this person did.
  const undo = new Y.UndoManager(onA, { trackedOrigins: new Set(["me"]), captureTimeout: 1e9 });
  a.transact(() => writeShape(onA, "mine", { type: "ellipse", x: 0, y: 0, w: 5, h: 5 }), "me");
  b.transact(() => writeShape(onB, "theirs", { type: "ellipse", x: 9, y: 9, w: 5, h: 5 }));
  undo.stopCapturing();
  a.transact(() => patchShape(onA, "theirs", { x: 500 }), "me");
  undo.undo();
  assert.equal(readShape("theirs", onB.get("theirs"))!.x, 9);
  undo.undo();
  assert.deepEqual(readShapes(onB).map((shape) => shape.id).sort(), ["box", "stroke", "theirs"]);
  assert.equal(undo.canUndo(), false);
  undo.redo();
  assert.ok(onB.has("mine"));
  // A stroke stops growing at its limit instead of growing without end.
  assert.equal(extendStroke(onA, "stroke", new Array(40_000).fill(1)), false);
  assert.equal(extendStroke(onA, "missing", [1, 1]), false);
});

test("presence from other browsers is checked before it is shown", () => {
  const user = { id: "1", name: "Ada", avatar: "https://cdn.discordapp.com/avatars/1/abc.webp?size=64", color: "#FF7810" };
  assert.deepEqual(readPresence(7, { user, view: "board-1", pointer: { x: 1, y: 2 }, picked: ["a", 5, "b"] }), {
    clientId: 7,
    user: { ...user, color: "#ff7810" },
    view: "board-1",
    pointer: { x: 1, y: 2 },
    picked: ["a", "b"],
  });
  const odd = readPresence(8, {
    user: { id: "2", name: "", avatar: "javascript:alert(1)", color: "url(x)" },
    pointer: { x: "1", y: 2 },
    picked: "all",
    view: 5,
  })!;
  assert.deepEqual(odd.user, { id: "2", name: "Someone", avatar: null, color: "#a7aaa5" });
  assert.deepEqual([odd.view, odd.pointer, odd.picked], ["", null, []]);
  assert.equal(readPresence(9, null), undefined);
  assert.equal(readPresence(9, { view: "x" }), undefined);
  // One person on two devices is listed once.
  const twice = [readPresence(1, { user })!, readPresence(2, { user })!, odd];
  assert.deepEqual(uniquePeople(twice).map((person) => person.id), ["1", "2"]);
  assert.equal(initials("Ada Lovelace"), "AL");
  assert.equal(initials("  "), "?");
});

const shape = (input: Partial<Shape> & { type: Shape["type"] }): Shape => ({
  id: "s",
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  z: 0,
  color: "#f0f0e9",
  fill: false,
  size: 2,
  text: "",
  points: [],
  ox: 0,
  oy: 0,
  nw: 0,
  nh: 0,
  image: null,
  by: "",
  ...input,
});

test("views convert between screen and board and zoom around a point", () => {
  const view = { x: 100, y: 50, zoom: 2 };
  assert.deepEqual(toBoard(view, { x: 20, y: 10 }), { x: 110, y: 55 });
  assert.deepEqual(toScreen(view, { x: 110, y: 55 }), { x: 20, y: 10 });
  const zoomed = zoomAt(view, { x: 20, y: 10 }, 4);
  assert.deepEqual(toBoard(zoomed, { x: 20, y: 10 }), { x: 110, y: 55 });
  assert.equal(zoomAt(view, { x: 0, y: 0 }, 100).zoom, 8);
  assert.equal(zoomAt(view, { x: 0, y: 0 }, 0).zoom, 0.1);
  const fitted = fitView({ x: 0, y: 0, w: 2000, h: 1000 }, { w: 1000, h: 600 }, 50);
  assert.equal(fitted.zoom, 0.45);
  assert.deepEqual(toScreen(fitted, { x: 1000, y: 500 }), { x: 500, y: 300 });
  // A small drawing is centred, not blown up.
  assert.equal(fitView({ x: 0, y: 0, w: 10, h: 10 }, { w: 1000, h: 600 }).zoom, 1);
  assert.deepEqual(fitView(undefined, { w: 0, h: 0 }), { x: 0, y: 0, zoom: 1 });
});

test("bounds and hit-testing follow each kind of shape", () => {
  const arrow = shape({ type: "arrow", x: 100, y: 100, w: -50, h: 20 });
  assert.deepEqual(boundsOf(arrow), { x: 50, y: 100, w: 50, h: 20 });
  assert.equal(hits(arrow, { x: 75, y: 110 }, 2), true);
  assert.equal(hits(arrow, { x: 75, y: 130 }, 2), false);
  const frame = shape({ type: "rect", x: 0, y: 0, w: 100, h: 100 });
  assert.equal(hits(frame, { x: 1, y: 50 }, 3), true);
  assert.equal(hits(frame, { x: 50, y: 50 }, 3), false, "an empty frame is picked by its edge");
  assert.equal(hits({ ...frame, fill: true }, { x: 50, y: 50 }, 3), true);
  const ring = shape({ type: "ellipse", x: 0, y: 0, w: 100, h: 60 });
  assert.equal(hits(ring, { x: 100, y: 30 }, 3), true);
  assert.equal(hits(ring, { x: 50, y: 30 }, 3), false);
  assert.equal(hits(ring, { x: 2, y: 2 }, 3), false, "the corner of its box is outside");
  assert.equal(hits({ ...ring, fill: true }, { x: 50, y: 30 }, 3), true);
  const note = shape({ type: "note", x: 10, y: 10, w: 50, h: 50 });
  assert.equal(hits(note, { x: 30, y: 30 }), true);
  assert.equal(hits(note, { x: 61, y: 30 }), false);
  // The front-most shape wins.
  assert.equal(pick([{ ...frame, fill: true, id: "back" }, { ...note, id: "front" }], { x: 30, y: 30 })!.id, "front");
  assert.equal(pick([frame], { x: 500, y: 500 }, 5), undefined);
  assert.deepEqual(unionOf([boundsOf(arrow), boundsOf(note)]), { x: 10, y: 10, w: 90, h: 110 });
  assert.equal(unionOf([]), undefined);
});

test("a pen stroke draws live, then moves and stretches as a whole", () => {
  const live = shape({ type: "pen", x: 100, y: 100, points: [0, 0, 10, -20, 30, 10], ox: 0, oy: -20, nw: 30, nh: 30 });
  assert.deepEqual(penPoints(live), [100, 100, 110, 80, 130, 110]);
  assert.deepEqual(boundsOf(live), { x: 100, y: 80, w: 30, h: 30 });
  // Finished: the corner and size are stored, and the points follow them.
  const done = { ...live, x: 100, y: 80, w: 30, h: 30 };
  assert.deepEqual(penPoints(done), [100, 100, 110, 80, 130, 110]);
  const wide = { ...done, x: 0, y: 0, w: 60, h: 15 };
  assert.deepEqual(penPoints(wide), [0, 10, 20, 0, 60, 15]);
  assert.equal(hits(wide, { x: 10, y: 5 }, 2), true);
  assert.equal(hits(wide, { x: 50, y: 0 }, 2), false);
  assert.equal(penPath([5, 5]), "M5 5l0.01 0");
  assert.equal(penPath([0, 0, 10, 0]), "M0 0L10 0");
  assert.equal(penPath([0, 0, 10, 0, 10, 10, 0, 10]), "M0 0Q10 0 10 5Q10 10 5 10L0 10");
  assert.equal(penPath([]), "");
  const dot = shape({ type: "pen", x: 5, y: 5, points: [0, 0] });
  assert.equal(hits(dot, { x: 6, y: 6 }, 2), true);
  assert.deepEqual(boundsOf(dot), { x: 5, y: 5, w: 0, h: 0 });
});

test("resizing never flips, can keep proportions and carries a selection with it", () => {
  const box = { x: 10, y: 10, w: 100, h: 50 };
  assert.deepEqual(resizeBox(box, "se", 20, 10), { x: 10, y: 10, w: 120, h: 60 });
  assert.deepEqual(resizeBox(box, "nw", 20, 10), { x: 30, y: 20, w: 80, h: 40 });
  assert.deepEqual(resizeBox(box, "e", 20, 999), { x: 10, y: 10, w: 120, h: 50 });
  assert.deepEqual(resizeBox(box, "w", 500, 0), { x: 106, y: 10, w: 4, h: 50 });
  assert.deepEqual(resizeBox(box, "s", 0, -500, { min: 10 }), { x: 10, y: 10, w: 100, h: 10 });
  assert.deepEqual(resizeBox(box, "se", 100, 0, { keepRatio: true }), { x: 10, y: 10, w: 200, h: 100 });
  assert.deepEqual(resizeBox(box, "nw", -100, 0, { keepRatio: true }), { x: -90, y: -40, w: 200, h: 100 });
  const from = { x: 0, y: 0, w: 100, h: 100 }, to = { x: 0, y: 0, w: 200, h: 50 };
  assert.deepEqual(remap(shape({ type: "rect", x: 50, y: 50, w: 50, h: 50 }), from, to), { x: 100, y: 25, w: 100, h: 25 });
  assert.deepEqual(remap(shape({ type: "arrow", x: 100, y: 0, w: -100, h: 100 }), from, to), { x: 200, y: 0, w: -200, h: 50 });
  // A flat stroke stays flat.
  const flat = shape({ type: "pen", x: 0, y: 50, w: 100, h: 1, points: [0, 0, 100, 0], nw: 100, nh: 0 });
  assert.deepEqual(remap(flat, from, to), { x: 0, y: 25, w: 200, h: 1 });
  const snapped = snapAngle(100, 8);
  assert.ok(Math.abs(snapped.x - Math.hypot(100, 8)) < 1e-9 && Math.abs(snapped.y) < 1e-9);
  const diagonal = snapAngle(50, 60);
  assert.ok(Math.abs(diagonal.x - diagonal.y) < 1e-9);
});

test("text wraps by words, breaks long words and grows its box", () => {
  const measure = (text: string) => text.length * 10;
  assert.deepEqual(wrapText("the quick brown fox", 100, measure), ["the quick", "brown fox"]);
  assert.deepEqual(wrapText("a\n\nb", 100, measure), ["a", "", "b"]);
  assert.deepEqual(wrapText("abcdefghijklmnopqrstuvwxyz", 100, measure), ["abcdefghij", "klmnopqrst", "uvwxyz"]);
  assert.deepEqual(wrapText("hi abcdefghijklmno", 100, measure), ["hi", "abcdefghij", "klmno"]);
  assert.deepEqual(wrapText("", 100, measure), [""]);
  assert.equal(wrapText("x\n".repeat(500), 100, measure).length, 200);
  const note = shape({ type: "note", w: 104, h: 60, size: 1, text: "one two three four" });
  // Size 14 text at 7 units a letter, in a box 80 wide inside its padding.
  const layout = textLayout(note, context.measure);
  assert.deepEqual(layout.lines, ["one two", "three four"]);
  assert.equal(Math.round(layout.height * 10) / 10, 60.4);
});

test("a board exports as standalone SVG with nothing executable in it", () => {
  const shapes = [
    shape({ id: "1", type: "rect", x: 10, y: 10, w: 100, h: 50, fill: true, color: "#ff7810" }),
    shape({ id: "2", type: "arrow", x: 0, y: 0, w: 50, h: 0 }),
    shape({ id: "3", type: "text", x: 200, y: 0, w: 300, h: 40, size: 1, text: "<script>alert(1)</script> & \"quotes\"\u0001" }),
    shape({ id: "4", type: "note", x: 0, y: 100, w: 180, h: 180, text: "note" }),
    shape({ id: "5", type: "image", x: 300, y: 100, w: 40, h: 40, image: png }),
    shape({ id: "6", type: "pen", x: 0, y: 0, points: [0, 0, 5, 5, 10, 0] }),
    shape({ id: "7", type: "ellipse", x: 0, y: 0, w: 20, h: 10 }),
  ];
  const { svg, width, height } = boardSvg(shapes, context);
  assert.deepEqual([width, height], [564, 344]);
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="564" height="344" viewBox="-32 -32 564 344"/);
  assert.ok(svg.includes('<rect x="-32" y="-32" width="564" height="344" fill="#171919"/>'));
  assert.ok(svg.includes("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot;</tspan>"));
  assert.equal(svg.includes("<script"), false);
  assert.equal(svg.includes("\u0001"), false);
  assert.ok(svg.includes('href="data:image/png;base64,AAAA"'));
  assert.ok(svg.includes('fill-opacity="0.2"'));
  assert.equal((svg.match(/<(rect|path|ellipse|image|text) /g) ?? []).length, 9);
  // An empty board still gives a valid file, and a huge one is scaled to fit.
  assert.match(boardSvg([], context, { background: null }).svg, /viewBox="-32 -32 704 424" font-family="[^"]+"><\/svg>$/);
  const huge = boardSvg([shape({ type: "rect", w: 40_000, h: 100 })], context);
  assert.deepEqual([huge.width, huge.height], [8192, 34]);
  assert.equal(arrowHead(shape({ type: "arrow" })), "");
  assert.equal(drawShape(shape({ type: "text", w: 100, h: 20 }), context).length, 0);
  assert.equal(markup({ tag: "a", attrs: { "data-x": "\"<" }, text: "&" }), '<a data-x="&quot;&lt;">&amp;</a>');
});

const sample = `# Plan for the call

Some **bold**, *italic*, ~~gone~~ and \`code\` with a [link](https://example.com/a_b).

## Steps

1. First
2. Second
   - nested one
   - nested two
3. Third

- \\[x\\] not a task list, just text
- plain

> Quoted **text**
> over two lines

\`\`\`ts
const a = 1 < 2 && "x";
\`\`\`

---

Last line\\
after a break
`;

test("Markdown imports into what the editor can show, and exports the same again", () => {
  const schema = getSchema(docExtensions());
  const doc = fromMarkdown(sample);
  // The editor's own schema accepts it.
  schema.nodeFromJSON(doc).check();
  assert.deepEqual(doc.content!.map((node) => node.type), [
    "heading",
    "paragraph",
    "heading",
    "orderedList",
    "bulletList",
    "blockquote",
    "codeBlock",
    "horizontalRule",
    "paragraph",
  ]);
  const paragraph = doc.content![1]!.content!;
  assert.deepEqual(
    paragraph.filter((node) => node.marks).map((node) => [node.text, node.marks![0]!.type]),
    [["bold", "bold"], ["italic", "italic"], ["gone", "strike"], ["code", "code"], ["link", "link"]],
  );
  assert.equal(paragraph.at(-2)!.marks![0]!.attrs!.href, "https://example.com/a_b");
  const list = doc.content![3]!;
  assert.equal(list.content!.length, 3);
  assert.equal(list.content![1]!.content![1]!.type, "bulletList");
  assert.equal(doc.content![6]!.content![0]!.text, 'const a = 1 < 2 && "x";');
  assert.equal(doc.content![6]!.attrs!.language, "ts");
  assert.equal(doc.content![8]!.content![1]!.type, "hardBreak");
  const written = toMarkdown(doc);
  assert.deepEqual(fromMarkdown(written), doc, "export then import gives the same document");
  assert.equal(toMarkdown(fromMarkdown(written)), written);
  assert.ok(written.includes("2. Second\n   - nested one\n   - nested two\n3. Third"));
  assert.ok(written.includes("> Quoted **text** over two lines"));
  assert.ok(written.includes("- \\[x\\] not a task list, just text"));
  assert.ok(written.endsWith("Last line\\\nafter a break\n"));
});

test("Markdown survives the trip through the shared document", () => {
  const schema = getSchema(docExtensions());
  const a = new Y.Doc(), b = new Y.Doc();
  seedRoom(a);
  prosemirrorJSONToYXmlFragment(schema, fromMarkdown(sample), bodyOf(a, "doc-1")!);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
  const arrived = yXmlFragmentToProsemirrorJSON(bodyOf(b, "doc-1")!) as DocNode;
  assert.equal(toMarkdown(arrived), toMarkdown(fromMarkdown(sample)));
});

test("awkward Markdown is handled without losing text", () => {
  const schema = getSchema(docExtensions());
  const cases: [string, string][] = [
    ["***both***", "***both***\n"],
    ["**a *b* c**", "**a *b* c**\n"],
    ["*a **b** c*", "*a **b** c*\n"],
    ["snake_case_name and 2 * 3 * 4", "snake\\_case\\_name and 2 \\* 3 \\* 4\n"],
    ["__bold__ and _it_", "**bold** and *it*\n"],
    ["unclosed **bold", "unclosed \\*\\*bold\n"],
    ["a `` code ` tick `` b", "a ``code ` tick`` b\n"],
    ["<https://example.com> and https://example.org/x.", "[https://example.com](https://example.com) and [https://example.org/x](https://example.org/x).\n"],
    ["[bad](javascript:alert(1))", "\\[bad\\](javascript:alert(1))\n"],
    ["![picture](https://example.com/a.png)", "[picture](https://example.com/a.png)\n"],
    ["#### Deep heading", "#### Deep heading\n"],
    ["###### Deeper heading", "#### Deeper heading\n"],
    ["#hashtag", "#hashtag\n"],
    ["1) one\n2) two", "1. one\n2. two\n"],
    ["5. five\n6. six", "5. five\n6. six\n"],
    ["- a\n\n- b", "- a\n- b\n"],
    ["- a\n\n  second paragraph\n- b", "- a\n\n  second paragraph\n- b\n"],
    ["> - quoted item", "> - quoted item\n"],
    ["```\nunclosed fence", "```\nunclosed fence\n```\n"],
    ["~~~\n``` inside\n~~~", "````\n``` inside\n````\n"],
    ["line one  \nline two", "line one\\\nline two\n"],
    ["soft\nbreak", "soft break\n"],
    ["\\# not a heading", "\\# not a heading\n"],
    ["", ""],
    ["\r\n\r\n", ""],
  ];
  for (const [source, expected] of cases) {
    const doc = fromMarkdown(source);
    schema.nodeFromJSON(doc).check();
    assert.equal(toMarkdown(doc), expected, JSON.stringify(source));
    assert.equal(toMarkdown(fromMarkdown(expected)), expected, `stable: ${JSON.stringify(source)}`);
  }
  // Nothing typed is lost to the parser, whatever it is.
  const noise = "*_`[]()<>#-+!~\\ a\n\t> - 1. ``` ** __ ~~ [x](y) ![";
  for (let seed = 1; seed <= 300; seed++) {
    let state = seed, source = "";
    for (let index = 0; index < 40; index++) {
      state = (state * 1103515245 + 12345) & 0x7fffffff;
      source += noise[state % noise.length];
    }
    const doc = fromMarkdown(source);
    schema.nodeFromJSON(doc).check();
    const once = toMarkdown(doc);
    assert.equal(toMarkdown(fromMarkdown(once)), once, JSON.stringify(source));
  }
});

test("plain text goes in and comes out as typed", () => {
  const schema = getSchema(docExtensions());
  const source = "First line\nsecond line\n\n\n# not a heading\n\n  indented **stars**\n";
  const doc = fromPlainText(source);
  schema.nodeFromJSON(doc).check();
  assert.equal(doc.content!.length, 3);
  assert.equal(toPlainText(doc), "First line\nsecond line\n\n# not a heading\n\n  indented **stars**\n");
  assert.equal(toPlainText(fromMarkdown(sample)).split("\n")[0], "Plan for the call");
  assert.ok(toPlainText(fromMarkdown(sample)).includes("2. Second\n  - nested one\n  - nested two\n3. Third"));
  assert.ok(toPlainText(fromMarkdown(sample)).includes("Some bold, italic, gone and code with a link."));
  assert.equal(toPlainText(fromPlainText("")), "");
  assert.equal(linkHref(" https://example.com/x "), "https://example.com/x");
  assert.equal(linkHref("mailto:a@example.com"), "mailto:a@example.com");
  assert.equal(linkHref("javascript:alert(1)"), undefined);
  assert.equal(linkHref("//example.com"), undefined);
  assert.equal(linkHref(5), undefined);
});

test("export names are safe file names", async () => {
  const { fileName } = await import("../utils/together/image");
  assert.equal(fileName("Sprint plan", "md"), "Sprint plan.md");
  assert.equal(fileName("  a/b\\c:d*?  ", "png"), "a b c d.png");
  assert.equal(fileName("../../etc", "txt"), "etc.txt");
  assert.equal(fileName("", "svg"), "untitled.svg");
  assert.equal(fileName("...", "svg"), "untitled.svg");
  assert.equal(fileName("Überblick 2", "md"), "Überblick 2.md");
  assert.equal(fileName("x".repeat(200), "md").length, 63);
});

test("the socket address follows the page, through Discord's proxy inside a call", async () => {
  const { socketUrl } = await import("../utils/together/image");
  const path = "/api/together/socket?ticket=t&client=7";
  assert.equal(
    socketUrl(path, { protocol: "https:", host: "mpeg-v.com", hostname: "mpeg-v.com" }),
    `wss://mpeg-v.com${path}`,
  );
  assert.equal(
    socketUrl(path, { protocol: "http:", host: "localhost:3000", hostname: "localhost" }),
    `ws://localhost:3000${path}`,
  );
  assert.equal(
    socketUrl(path, { protocol: "https:", host: "123.discordsays.com", hostname: "123.discordsays.com" }),
    `wss://123.discordsays.com/.proxy${path}`,
  );
  assert.equal(
    socketUrl(path, { protocol: "https:", host: "discordsays.com.example", hostname: "discordsays.com.example" }),
    `wss://discordsays.com.example${path}`,
  );
});
