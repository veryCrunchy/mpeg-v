import { strict as assert } from "node:assert";
import { test } from "node:test";
import { isRoomPicture, isRoomText, opensInRoom } from "../utils/together/files";

test("a room opens pictures, PDFs, Markdown and text, and nothing else", () => {
  assert.ok(isRoomPicture({ name: "photo.png", type: "image/png" }));
  assert.ok(isRoomPicture({ name: "scan", type: "application/pdf" }));
  assert.ok(isRoomPicture({ name: "scan.PDF", type: "" }));
  // An SVG can carry scripts and outside addresses, so it is not placed on a board.
  assert.ok(!isRoomPicture({ name: "logo.svg", type: "image/svg+xml" }));
  assert.ok(isRoomText({ name: "notes.md", type: "" }));
  assert.ok(isRoomText({ name: "notes", type: "text/plain" }));
  assert.ok(!isRoomText({ name: "data.json", type: "application/json" }));
  assert.ok(opensInRoom({ name: "notes.txt", type: "" }));
  assert.ok(!opensInRoom({ name: "clip.mp4", type: "video/mp4" }));
  assert.ok(!opensInRoom({ name: "files.zip", type: "application/zip" }));
});
