import assert from "node:assert/strict";
import test from "node:test";
import { SIGN_IN_PATH, signInNote, signInReturn } from "../utils/signIn";

test("a visitor comes back to the page they signed in from, with its query", () => {
  const note = signInNote("abc", "/stats", { guild: "123", code: "x", state: "y", error: "z", list: ["a"] });
  assert.deepEqual(note, { state: "abc", path: "/stats", query: { guild: "123" } });
  assert.deepEqual(signInReturn(note), { path: "/stats", query: { guild: "123" } });
  assert.deepEqual(signInReturn({ path: "/share", query: { r: "req_1", m: "1" } }), {
    path: "/share",
    query: { r: "req_1", m: "1" },
  });
  assert.deepEqual(signInReturn({ path: "/f/abc-DEF_1" }), { path: "/f/abc-DEF_1", query: {} });
});

test("only this site's own paths are returned to", () => {
  for (const path of [
    "//evil.example",
    "https://evil.example/",
    "/\\evil.example",
    "/a/../b",
    "javascript:alert(1)",
    "",
    "stats",
    "/a?b=c",
    "/a#b",
    "/" + "a".repeat(200),
    SIGN_IN_PATH,
    undefined,
    7,
  ]) {
    assert.deepEqual(signInReturn({ path, query: { guild: "1" } }), { path: "/settings", query: {} });
  }
  for (const note of [null, undefined, "x", 4, []]) {
    assert.deepEqual(signInReturn(note), { path: "/settings", query: {} });
  }
});
