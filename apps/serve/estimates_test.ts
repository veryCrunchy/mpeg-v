import { strict as assert } from "node:assert";
import { mergeEstimates, openRunStart, withEstimates } from "./estimates.ts";
import type { MetricSummary } from "../web/utils/core/metrics.ts";

const recorded = (): MetricSummary => ({
  total: 100,
  inputBytes: 1000,
  outputBytes: 2000,
  mediaMs: 5000,
  processingMs: 700,
  roomMs: 0,
  translateMs: 0,
  first: "2025-01-01T00:00:00.000Z",
  last: "2025-01-03T03:00:00.000Z",
  tools: [{ key: "audio-to-video", count: 100 }],
  sources: [{ key: "auto", count: 90 }, { key: "menu", count: 10 }],
  formats: [{ key: "mp3", count: 100 }],
  days: [{ key: "2025-01-02", count: 60 }, { key: "2025-01-03", count: 40 }],
  members: 12,
  servers: 5,
});
const rows = [
  { day: "2024-12-29", kind: "counter" as const, jobs: 1000, input_size: "10000", file_duration: 50 },
  { day: "2025-01-03", kind: "estimate" as const, jobs: 20, auto_jobs: 19, menu_jobs: 1, new_users: 1 },
  { day: "2025-01-04", kind: "estimate" as const, jobs: 50, auto_jobs: 48, menu_jobs: 2, new_users: 2, input_size: 500 },
  { day: "2025-01-05", kind: "estimate" as const, jobs: 50, auto_jobs: 48, menu_jobs: 2, new_users: 2 },
  { day: "2025-01-06", kind: "estimate" as const, jobs: 50, auto_jobs: 48, menu_jobs: 2, new_users: 2 },
];
const months = [{ key: "2025-01", count: 100 }];

Deno.test("estimates add carried and modelled jobs up to today", () => {
  const result = mergeEstimates(
    recorded(),
    rows,
    months,
    { guild_count: 9, user_install_count: 4, counted_on: "2025-01-05" },
    "2025-01-05",
    null,
  );
  assert.deepEqual(result.total, 100 + 1000 + 20 + 50 + 50);
  assert.deepEqual(result.inputBytes, 1000 + 10000 + 500);
  assert.deepEqual(result.mediaMs, 5000 + 50_000);
  assert.deepEqual(result.members, 12 + 5);
  assert.deepEqual(result.servers, 9);
  assert.deepEqual(result.installs, { servers: 9, users: 4, on: "2025-01-05" });
  assert.deepEqual(result.last, "2025-01-05T23:59:59.000Z");
  // The carried counter has no split of its own; it follows the known proportions.
  assert.deepEqual(result.sources, [{ key: "auto", count: 1137 }, {
    key: "menu",
    count: 83,
  }]);
  assert.deepEqual(result.formats, [{ key: "mp3", count: 1220 }]);
  assert.deepEqual(result.tools, [{ key: "audio-to-video", count: 1220 }]);
  assert.deepEqual(result.days.length, 30);
  assert.deepEqual(result.days.slice(-4), [
    { key: "2025-01-02", count: 60 },
    { key: "2025-01-03", count: 60 },
    { key: "2025-01-04", count: 50 },
    { key: "2025-01-05", count: 50 },
  ]);
  assert.deepEqual(result.months, [{ key: "2025-01", count: 220 }]);
});

Deno.test("modelled days stop counting once recording resumes", () => {
  assert.deepEqual(openRunStart(rows), "2025-01-03");
  const result = mergeEstimates(
    { ...recorded(), last: "2025-01-06T10:00:00.000Z" },
    rows,
    months,
    null,
    "2025-01-09",
    "2025-01-05",
  );
  assert.deepEqual(result.total, 100 + 1000 + 70);
  assert.deepEqual(result.days.at(-1), { key: "2025-01-06", count: 0 });
  assert.deepEqual(result.last, "2025-01-06T10:00:00.000Z");
  assert.deepEqual(result.installs, undefined);
  // An earlier modelled run is kept whatever was recorded after it.
  const earlier = mergeEstimates(
    recorded(),
    [{ day: "2024-06-01", kind: "estimate", jobs: 7 }, ...rows],
    months,
    null,
    "2025-01-09",
    "2025-01-04",
  );
  assert.deepEqual(earlier.total, 100 + 1000 + 7 + 20);
  assert.deepEqual(earlier.months?.length, 8);
  assert.deepEqual(earlier.months?.[0], { key: "2024-06", count: 7 });
});

Deno.test("a summary without estimates is returned as recorded", async () => {
  Deno.env.set("API", "https://cms.example");
  const summary = recorded();
  const failing = (() =>
    Promise.resolve(new Response(null, { status: 403 }))) as typeof fetch;
  assert.deepEqual(await withEstimates(summary, failing), summary);
  assert.deepEqual(mergeEstimates(summary, [], [], null, "2025-01-09", null).total, summary.total);
});
