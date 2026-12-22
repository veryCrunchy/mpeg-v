import assert from "node:assert/strict";
import test from "node:test";
import { hasLongLine, lineCount, opening, placeOf, showsAsText } from "../utils/textView.ts";

test("counts lines, including an empty last one", () => {
  assert.equal(lineCount(""), 1);
  assert.equal(lineCount("a"), 1);
  assert.equal(lineCount("a\nb"), 2);
  assert.equal(lineCount("a\nb\n"), 3);
});

test("spots a line that needs wrapping", () => {
  assert.equal(hasLongLine("short\nlines\n"), false);
  assert.equal(hasLongLine("a".repeat(400)), false);
  assert.equal(hasLongLine("a".repeat(401)), true);
  assert.equal(hasLongLine(`ok\n${"b".repeat(500)}\nok`), true);
  assert.equal(hasLongLine("ab\ncd", 1), true);
});

test("finds the line and column of a position", () => {
  const text = "one\ntwo\n\nfour";
  assert.deepEqual(placeOf(text, 0), { line: 1, column: 1 });
  assert.deepEqual(placeOf(text, 3), { line: 1, column: 4 });
  assert.deepEqual(placeOf(text, 4), { line: 2, column: 1 });
  assert.deepEqual(placeOf(text, 8), { line: 3, column: 1 });
  assert.deepEqual(placeOf(text, 99), { line: 4, column: 5 });
});

test("knows which files read as text", () => {
  assert.equal(showsAsText("notes.txt"), true);
  assert.equal(showsAsText("data.JSON"), true);
  assert.equal(showsAsText("report.pdf.base64"), true);
  assert.equal(showsAsText("anything", "text/plain"), true);
  assert.equal(showsAsText("table", "application/json"), true);
  assert.equal(showsAsText("photo.png", "image/png"), false);
  assert.equal(showsAsText("report.pdf", "application/pdf"), false);
});

test("opens the start of a file as text", async () => {
  assert.deepEqual(await opening(new Blob(["hello\n"])), { text: "hello\n", whole: true });
  assert.deepEqual(await opening(new Blob(["\uFEFFhello"])), { text: "hello", whole: true });
  const long = await opening(new Blob(["abcdef"]), 4);
  assert.deepEqual(long, { text: "abcd", whole: false });
});

test("does not leave half a character at a cut", async () => {
  // "é" is two bytes; a cut after five bytes lands in the middle of the third one.
  const cut = await opening(new Blob(["ééé"]), 5);
  assert.deepEqual(cut, { text: "éé", whole: false });
});

test("declines files that are not text", async () => {
  assert.equal(await opening(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0, 1, 2, 3])])), undefined);
});
