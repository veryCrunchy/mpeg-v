import assert from "node:assert/strict";
import test from "node:test";
import { openablePage } from "../utils/core/openPage.ts";

test("only this site's own openable pages can be handed to the Activity", () => {
  const site = "https://mpeg-v.example";
  // As a path, and as a full address on this site.
  assert.equal(openablePage("/share?r=abc"), "/share?r=abc");
  assert.equal(openablePage(`${site}/share?r=abc#top`, site), "/share?r=abc");
  assert.equal(openablePage(`${site}/f/Ab3_x-9`, site), "/f/Ab3_x-9");
  assert.equal(openablePage("/stats?guild=200"), "/stats?guild=200");
  assert.equal(openablePage("/together?room=1"), "/together?room=1");
  // Other sites, look-alikes and other pages are refused.
  for (
    const value of [
      "https://example.com/share?r=abc",
      "https://mpeg-v.example.evil.test/share",
      "//example.com/share",
      "/settings",
      "/share/extra",
      "/f/",
      "/f/a/b",
      "/api/discord/send",
      "javascript:alert(1)",
      `/share?r=${"a".repeat(500)}`,
      "",
      undefined,
      42,
    ]
  ) assert.equal(openablePage(value, site), undefined, String(value));
  // A full address needs to be told which site is ours.
  assert.equal(openablePage(`${site}/share`), undefined);
});
