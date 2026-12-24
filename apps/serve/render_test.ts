import { strict as assert } from "node:assert";
import {
  resolveAudioVideo,
  videoSizes,
  visualizationFilter,
} from "../web/utils/core/audioVideo.ts";
import type { MetricSummary } from "../web/utils/core/metrics.ts";
import { BoundedCache, Slots } from "./boundedCache.ts";
import { HttpError } from "./http.ts";
import {
  niceCeiling,
  ranking,
  statsAlt,
  type StatsImage,
  statsSvg,
  timeSeries,
} from "./statsImage.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-render-token");
const { default: generate, conversionKey, recentConversions } = await import(
  "./generate.ts"
);
const { clearPreviews, lookPreview, previewArgs, previewKey } = await import(
  "./lookPreview.ts"
);
const { handleRequest } = await import("./main.ts");
const { cachedMonths, loadMonths } = await import("./monthly.ts");
const { clearCards, handleRender } = await import("./render.ts");
const { svgToPng } = await import("./renderImage.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const bytes = (length: number) => ({ bytes: new Uint8Array(length) });
/** Width and height from a PNG header. */
const pngSize = (png: Uint8Array) => {
  const view = new DataView(png.buffer, png.byteOffset);
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  return [view.getUint32(16), view.getUint32(20)];
};
const gifSize = (gif: Uint8Array) => {
  const view = new DataView(gif.buffer, gif.byteOffset);
  assert.equal(new TextDecoder().decode(gif.subarray(0, 6)), "GIF89a");
  return [view.getUint16(6, true), view.getUint16(8, true)];
};

Deno.test("kept results are bounded by count, bytes and age, least recently used first", () => {
  const cache = new BoundedCache<{ bytes: Uint8Array }>({
    entries: 3,
    bytes: 100,
    ttl: 1000,
    item: 60,
  });
  assert.equal(cache.set("a", bytes(40), 0), true);
  assert.equal(cache.set("b", bytes(40), 1), true);
  // Too large to keep at all, and it does not push anything else out.
  assert.equal(cache.set("huge", bytes(61), 2), false);
  assert.deepEqual([cache.size, cache.bytes], [2, 80]);
  // Reading "a" makes "b" the one to go when room is needed.
  assert.ok(cache.get("a", 3));
  cache.set("c", bytes(40), 4);
  assert.equal(cache.get("b", 5), undefined);
  assert.ok(cache.get("a", 5) && cache.get("c", 5));
  assert.deepEqual([cache.size, cache.bytes], [2, 80]);
  cache.set("d", bytes(1), 6);
  cache.set("e", bytes(1), 7);
  assert.equal(cache.size, 3);
  // Age: nothing is served past its lifetime, and the bytes are given back.
  assert.equal(cache.get("e", 1007), undefined);
  cache.set("f", bytes(10), 2000);
  assert.deepEqual([cache.size, cache.bytes], [1, 10]);
  // Replacing a key does not count it twice.
  cache.set("f", bytes(20), 2001);
  assert.deepEqual([cache.size, cache.bytes], [1, 20]);
  cache.clear();
  assert.deepEqual([cache.size, cache.bytes], [0, 0]);
});

Deno.test("render slots refuse instead of queueing and are released after errors", async () => {
  const slots = new Slots(1);
  const busy = () => new HttpError(429, "busy");
  let release!: () => void;
  const first = slots.run(
    () => new Promise<string>((resolve) => (release = () => resolve("done"))),
    busy,
  );
  await assert.rejects(() => slots.run(() => Promise.resolve(1), busy), {
    status: 429,
  });
  release();
  assert.equal(await first, "done");
  await assert.rejects(
    () => slots.run(() => Promise.reject(new Error("failed")), busy),
    /failed/,
  );
  assert.equal(await slots.run(() => Promise.resolve(2), busy), 2);
});

Deno.test("the look filter draws every style at each size from validated values only", () => {
  assert.deepEqual(videoSizes, {
    compact: [500, 100],
    standard: [500, 200],
    wide: [960, 360],
  });
  for (const visualization of ["wave", "filled", "dots", "bars", "classic"] as const) {
    for (const size of ["compact", "standard", "wide"] as const) {
      const filter = visualizationFilter({ visualization, size, fps: 24 });
      const [width, height] = videoSizes[size];
      // One input, one output, and a picture of exactly the chosen size.
      assert.match(filter, /^\[0:a:0\]aformat=channel_layouts=mono,/);
      assert.match(filter, /mergeplanes=0x001020:yuv420p,lutyuv=[^;]+\[v\]$/);
      assert.match(filter, new RegExp(`scale=${width}:${height}:flags=`));
      // The picture is made from a copy of the sound; nothing is fed back.
      assert.doesNotMatch(filter, /\[0:a:0\].*\[0:a:0\]|amix|\[a\]/);
      assert.doesNotMatch(filter, /movie|drawtext|sendcmd|\.\.|[/\\]/);
    }
  }
  assert.match(visualizationFilter({ visualization: "bars" }), /showfreqs=s=50x200:/);
  assert.match(
    visualizationFilter({ visualization: "bars", size: "wide" }),
    /showfreqs=s=80x720:/,
  );
  assert.match(visualizationFilter({ visualization: "dots" }), /showwaves=s=50x10:/);
  // The classic look draws the wave twice, filled and as a line, and tints the two apart.
  const classic = visualizationFilter({ visualization: "classic" });
  assert.match(classic, /mode=line:.*\[under\];.*mode=p2p:.*\[over\];\[under\]\[over\]blend=all_mode=lighten,split/);
  assert.match(classic, /lutyuv=y='if\(lte\(val,127\),/);
  // Colours reach the filter as numbers worked out from the hex code.
  const tinted = visualizationFilter({ color: "#ffffff", background: "#000000" });
  assert.match(tinted, /lutyuv=y='16\.00\+val\*\(0\.85882\)':u='128\.00\+val\*\(0\.00000\)'/);
  assert.doesNotMatch(tinted, /#|ffffff/);
  for (
    const bad of [
      { color: "red" },
      { color: "#fff;movie=x" },
      { background: "#000000:x" },
      { size: "huge" },
      { fps: 60 },
      { visualization: "bars,movie=x" },
    ]
  ) assert.throws(() => visualizationFilter(bad as never));
});

const days = Array.from({ length: 30 }, (_, index) => ({
  key: new Date(Date.UTC(2026, 10, 23 + index)).toISOString().slice(0, 10),
  count: index === 21 ? 23 : index % 5,
}));
const months = Array.from({ length: 21 }, (_, index) => ({
  key: new Date(Date.UTC(2025, 3 + index, 1)).toISOString().slice(0, 7),
  count: index * 3,
}));
const summary: MetricSummary = {
  total: 1265,
  inputBytes: 3.4 * 1024 ** 3,
  outputBytes: 2.1 * 1024 ** 3,
  mediaMs: 41.5 * 3600_000,
  processingMs: 5_000_000,
  roomMs: 0,
  translateMs: 0,
  first: "2025-04-03T10:00:00Z",
  last: "2026-12-22T10:00:00Z",
  tools: ["audio-to-video", "audio", "image", "video", "pdf", "archive", "checksum", "info"]
    .map((key, index) => ({ key, count: 900 - index * 100 })),
  sources: [{ key: "auto", count: 640 }, { key: "menu", count: 331 }],
  formats: [{ key: "mp3", count: 700 }, { key: "unknown", count: 20 }],
  days,
  members: 87,
};
const card = (view: StatsImage["view"], extra: Partial<StatsImage> = {}): StatsImage => ({
  title: "Your MPEG-V usage",
  scope: "user",
  view,
  summary,
  months,
  ...extra,
});

Deno.test("stats charts plot the stored numbers, label sparingly and describe themselves in words", () => {
  assert.deepEqual(
    [0, 1, 7, 23, 41, 100, 143, 1001].map(niceCeiling),
    [1, 1, 8, 30, 50, 100, 200, 2000],
  );
  const daily = timeSeries(card("days"));
  assert.equal(daily.heading, "Jobs per day");
  // Every day is a bar with its stored count; only a few are named on the axis.
  assert.deepEqual(daily.points.map((point) => point.count), days.map((day) => day.count));
  assert.ok(daily.ticks.length <= 5);
  assert.equal(daily.ticks.at(-1)!.index, 29);
  assert.match(daily.note, /^30 days to 22 Dec 2026$/);
  const yearly = timeSeries(card("months"));
  assert.equal(yearly.points.length, 12);
  assert.equal(yearly.points.at(-1)!.key, "2026-12");
  assert.equal(timeSeries(card("all")).points.length, 21);
  // Many years of months become one bar per year, with the same total.
  const long = Array.from({ length: 50 }, (_, index) => ({
    key: new Date(Date.UTC(2022, index, 1)).toISOString().slice(0, 7),
    count: 2,
  }));
  const years = timeSeries(card("all", { months: long }));
  assert.equal(years.heading, "Jobs per year");
  assert.deepEqual(years.points.map((point) => [point.key, point.count]), [
    ["2022", 24],
    ["2023", 24],
    ["2024", 24],
    ["2025", 24],
    ["2026", 4],
  ]);

  const tools = ranking(card("tools"));
  assert.deepEqual(tools.rows.map((row) => [row.name, row.count]), [
    ["Audio to video", 900],
    ["Audio", 800],
    ["Image", 700],
    ["Video", 600],
    ["PDF", 500],
    ["Other (3)", 900],
  ]);
  assert.deepEqual(ranking(card("formats")).rows.map((row) => row.name), ["MP3", "Unknown"]);
  assert.deepEqual(ranking(card("sources")).rows.map((row) => row.name), [
    "Automatic",
    "Message menu",
  ]);

  const svg = statsSvg(card("days", { title: "Usage of <b>&\"x\"" }));
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="600" height="352"/);
  assert.match(svg, />Usage of &#60;b&#62;&#38;&#34;x&#34;</);
  assert.doesNotMatch(svg, /<b>/);
  // One series, one colour; words stay in the text colours.
  assert.match(svg, /fill="#ff7810"/);
  assert.doesNotMatch(svg, /<text[^>]*fill="#ff7810"/);
  assert.match(svg, />1,265</);
  // Only the tallest bar carries its value.
  assert.equal(svg.match(/>23</g)?.length, 1);
  const server = statsSvg(card("tools", { scope: "guild" }));
  assert.match(server, />People</);
  assert.match(server, />87</);
  assert.match(server, />Audio to video</);
  assert.match(statsSvg(card("days", {
    summary: { ...summary, total: 0, days: [] },
  })), /Nothing recorded yet/);

  assert.equal(
    statsAlt(card("days")),
    "Your MPEG-V usage: 1,265 jobs, 41.5 h of audio and video, 3.4 GiB in. Jobs per day, 30 days to 22 Dec 2026: 82 in total, most 23 (14 Dec).",
  );
  assert.match(statsAlt(card("tools")), /Jobs by tool: Audio to video 900, .*Other \(3\) 900\.$/);
  assert.equal(
    statsAlt(card("days", { summary: { ...summary, total: 0 } })),
    "Your MPEG-V usage: nothing recorded yet.",
  );
  assert.ok(statsAlt(card("all", { title: "x".repeat(2000) })).length <= 1000);
});

Deno.test("the stats card is drawn with the shipped fonts at twice its size", async () => {
  const png = await svgToPng(statsSvg(card("days")));
  assert.deepEqual(pngSize(png), [1200, 704]);
  assert.ok(png.length > 10_000 && png.length < 400_000, String(png.length));
  // Text is drawn from the fonts beside the code: without them the card is far emptier.
  const bare = await svgToPng(
    statsSvg(card("days")).replace(/<text[\s\S]*?<\/text>/g, ""),
  );
  assert.ok(png.length > bare.length * 1.5, `${png.length} vs ${bare.length}`);
  assert.deepEqual(pngSize(await svgToPng(statsSvg(card("tools")), 1)), [600, 352]);
  for (const name of ["Inter-Regular.ttf", "Inter-SemiBold.ttf", "Unbounded-Bold.ttf"]) {
    const file = await Deno.stat(new URL(`./assets/fonts/${name}`, import.meta.url));
    assert.ok(file.size > 100_000, name);
  }
  for (const name of ["Inter-LICENSE.txt", "Unbounded-LICENSE.txt"]) {
    const text = await Deno.readTextFile(new URL(`./assets/fonts/${name}`, import.meta.url));
    assert.match(text, /SIL Open Font License/i);
  }
});

Deno.test("monthly counts come from one grouped CMS query with gaps filled in", async () => {
  const previous = Deno.env.get("API");
  Deno.env.set("API", "https://cms.example/");
  const asked: URL[] = [];
  const rows = (data: unknown, status = 200) =>
    ((url: string | URL | Request) => {
      asked.push(new URL(String(url)));
      return Promise.resolve(Response.json({ data }, { status }));
    }) as typeof fetch;
  try {
    const found = await loadMonths("guild", "200", rows([
      { date_created_year: 2026, date_created_month: 3, count: { id: 5 } },
      { date_created_year: "2025", date_created_month: "11", count: { id: "2" } },
      // Rows that make no sense are left out rather than guessed at.
      { date_created_year: 2026, date_created_month: 13, count: { id: 9 } },
      { date_created_year: 1970, date_created_month: 1, count: { id: 9 } },
      { date_created_year: 2026, date_created_month: 2, count: { id: -1 } },
    ]));
    assert.deepEqual(found, [
      { key: "2025-11", count: 2 },
      { key: "2025-12", count: 0 },
      { key: "2026-01", count: 0 },
      { key: "2026-02", count: 0 },
      { key: "2026-03", count: 5 },
    ]);
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.origin + asked[0]!.pathname, "https://cms.example/items/conversion_logs");
    assert.equal(asked[0]!.searchParams.get("filter[guild_id][_eq]"), "200");
    assert.deepEqual(asked[0]!.searchParams.getAll("groupBy[]"), [
      "year(date_created)",
      "month(date_created)",
    ]);
    assert.equal(asked[0]!.searchParams.get("fields"), null);
    assert.deepEqual(await loadMonths("user", "100", rows([])), []);
    await assert.rejects(() => loadMonths("user", "abc", rows([])), { status: 400 });
    await assert.rejects(() => loadMonths("user", "100", rows([], 500)), { status: 503 });
    await assert.rejects(() => loadMonths("user", "100", rows("nonsense")), { status: 503 });
    await assert.rejects(
      () => loadMonths("user", "100", (() => Promise.reject(new Error("down"))) as typeof fetch),
      { status: 503 },
    );

    // Repeat views within a minute share one query; a failure is not kept.
    asked.length = 0;
    const one = rows([{ date_created_year: 2026, date_created_month: 1, count: { id: 1 } }]);
    await cachedMonths("user", "901", one, 0);
    await cachedMonths("user", "901", one, 59_999);
    assert.equal(asked.length, 1);
    await cachedMonths("user", "901", one, 60_000);
    assert.equal(asked.length, 2);
    await assert.rejects(() => cachedMonths("user", "902", rows([], 500), 0));
    assert.equal((await cachedMonths("user", "902", one, 1)).length, 1);
  } finally {
    if (previous === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previous);
  }
});

const post = (path: string, body: unknown, from: Parameters<typeof handleRender>[1] = {}) =>
  handleRender(
    new Request(`http://worker.example${path}`, {
      method: "POST",
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    { authorized: () => true, ...from },
  );

Deno.test("render routes need the service token and refuse anything they did not offer", async () => {
  // Through the worker's own router, with and without the token.
  const outside = await handleRequest(
    new Request("http://worker.example/render/stats", { method: "POST", body: "{}" }),
  );
  assert.equal(outside.status, 401);
  assert.equal(await outside.text(), "");
  const wrong = await handleRequest(
    new Request("http://worker.example/render/look", {
      method: "POST",
      body: "{}",
      headers: { Authorization: "Bearer undefined" },
    }),
  );
  assert.equal(wrong.status, 401);
  const inside = await handleRequest(
    new Request("http://worker.example/render/nothing", {
      method: "POST",
      body: "{}",
      headers: { Authorization: "Bearer synthetic-render-token" },
    }),
  );
  assert.equal(inside.status, 404);

  let loads = 0;
  const from = {
    summary: () => (loads++, Promise.resolve(summary)),
    months: () => Promise.resolve(months),
    preview: () => Promise.reject(new Error("must not render")),
  };
  assert.equal(
    (await handleRender(
      new Request("http://worker.example/render/stats"),
      { authorized: () => true },
    )).status,
    405,
  );
  const stats = { scope: "user", id: "100", view: "days", title: "Your MPEG-V usage" };
  for (
    const bad of [
      { ...stats, scope: "global" },
      { ...stats, id: "100; drop" },
      { ...stats, view: "everything" },
      { ...stats, title: "" },
      { ...stats, title: "x".repeat(101) },
      { ...stats, title: 5 },
      null,
      "{",
    ]
  ) assert.equal((await post("/render/stats", bad, from)).status, 400);
  assert.equal(loads, 0);
  assert.equal((await post("/render/stats", "x".repeat(17 * 1024), from)).status, 413);
  for (
    const bad of [
      { look: { color: "red;movie=/etc/passwd" } },
      { look: { size: "4000x4000" } },
      { look: { filter: "movie=x" } },
      { look: [] },
      { look: {}, format: "mp4" },
    ]
  ) assert.equal((await post("/render/look", bad, from)).status, 400);
});

Deno.test("the stats route draws a PNG, describes it and reuses it while the numbers are unchanged", async () => {
  clearCards();
  let numbers = summary, monthLoads = 0;
  const from = {
    summary: () => Promise.resolve(numbers),
    months: () => (monthLoads++, Promise.resolve(months)),
  };
  const body = { scope: "guild", id: "200", view: "days", title: "This server's MPEG-V usage" };
  const first = await post("/render/stats", body, from);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Content-Type"), "image/png");
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.equal(first.headers.get("X-Render-Cache"), "miss");
  assert.match(
    decodeURIComponent(first.headers.get("X-Image-Description")!),
    /^This server's MPEG-V usage: 1,265 jobs, .* Jobs per day, 30 days to 22 Dec 2026/,
  );
  const png = new Uint8Array(await first.arrayBuffer());
  assert.deepEqual(pngSize(png), [1200, 704]);
  assert.equal(first.headers.get("Content-Length"), String(png.length));
  // Daily and breakdown views never ask for the monthly counts.
  assert.equal(monthLoads, 0);

  const again = await post("/render/stats", body, from);
  assert.equal(again.headers.get("X-Render-Cache"), "hit");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), png);
  // New numbers are a new picture, never a stale one.
  numbers = { ...summary, total: 1266 };
  const fresh = await post("/render/stats", body, from);
  assert.equal(fresh.headers.get("X-Render-Cache"), "miss");
  await fresh.body?.cancel();

  const all = await post("/render/stats", { ...body, view: "all" }, from);
  assert.equal(all.status, 200);
  assert.equal(monthLoads, 1);
  await all.body?.cancel();
  const down = await post("/render/stats", body, {
    summary: () => Promise.reject(new HttpError(503, "Usage statistics are unavailable.")),
  });
  assert.equal(down.status, 503);
  assert.match((await down.json()).error, /unavailable/);
});

Deno.test("the look route renders a looping preview with real FFmpeg and keeps it by look", async () => {
  clearPreviews();
  const look = resolveAudioVideo({ visualization: "bars", color: "#3b82f6" });
  assert.equal(previewKey(look, "gif"), "gif|bars|#3b82f6|#101313|compact|15");
  // Audio quality does not change the picture, so it shares the kept copy.
  assert.equal(previewKey({ ...look, bitrate: 256 }, "gif"), previewKey(look, "gif"));
  assert.notEqual(previewKey(look, "png"), previewKey(look, "gif"));
  const args = previewArgs(look, "gif");
  // The sound is built in: no file, address or caller text reaches FFmpeg.
  assert.equal(args[args.indexOf("-i") - 1], "lavfi");
  assert.match(args[args.indexOf("-i") + 1]!, /^aevalsrc='/);
  // The look goes through the same filter as a real conversion.
  assert.ok(
    args[args.indexOf("-filter_complex") + 1]!.startsWith(
      `${visualizationFilter(look)};[v]`,
    ),
  );
  assert.equal(args.at(-1), "pipe:1");

  const first = await post("/render/look", { look: { visualization: "bars", color: "#3b82f6" } });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("Content-Type"), "image/gif");
  assert.equal(first.headers.get("X-Render-Cache"), "miss");
  const gif = new Uint8Array(await first.arrayBuffer());
  assert.deepEqual(gifSize(gif), [500, 100]);
  assert.ok(gif.length > 2000 && gif.length < 2 * 1024 * 1024, String(gif.length));
  // Loops forever: the NETSCAPE extension with a repeat count of zero.
  const text = new TextDecoder("latin1").decode(gif);
  assert.match(text, /NETSCAPE2\.0\x03\x01\x00\x00\x00/);

  let runs = 0;
  const counting = ((...input: Parameters<typeof lookPreview>) => {
    runs++;
    return lookPreview(...input);
  }) as typeof lookPreview;
  const again = await post(
    "/render/look",
    { look: { visualization: "bars", color: "#3b82f6", bitrate: 64 }, format: "gif" },
    { preview: counting },
  );
  assert.equal(again.headers.get("X-Render-Cache"), "hit");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), gif);
  assert.equal(runs, 1);

  const still = await post("/render/look", { look: { visualization: "wave", size: "standard" }, format: "png" });
  assert.equal(still.headers.get("Content-Type"), "image/png");
  assert.deepEqual(pngSize(new Uint8Array(await still.arrayBuffer())), [500, 200]);

  // Identical requests that arrive together share one render; a busy worker says so.
  clearPreviews();
  let started = 0;
  let finish!: (value: Uint8Array) => void;
  const slow = (() => {
    started++;
    return new Promise<Uint8Array>((resolve) => (finish = resolve));
  }) as Parameters<typeof lookPreview>[2];
  const wide = resolveAudioVideo({ size: "wide" });
  const both = [lookPreview(wide, "gif", slow), lookPreview(wide, "gif", slow)];
  const second = lookPreview(resolveAudioVideo({ fps: 24 }), "gif", () => Promise.resolve(new Uint8Array(3)));
  await assert.rejects(
    () => lookPreview(resolveAudioVideo({ fps: 30 }), "gif", () => Promise.resolve(new Uint8Array(3))),
    { status: 429 },
  );
  finish(new Uint8Array([1, 2, 3]));
  const [one, two] = await Promise.all(both);
  await second;
  assert.equal(started, 1);
  assert.deepEqual([...one!.bytes], [1, 2, 3]);
  assert.equal(two!.bytes, one!.bytes);
  assert.equal((await lookPreview(wide, "gif", slow)).cached, true);
  // An empty answer from FFmpeg is an error and is not kept.
  await assert.rejects(
    () => lookPreview(resolveAudioVideo({ fps: 30 }), "png", () => Promise.resolve(new Uint8Array())),
    { status: 500 },
  );
  clearPreviews();
});

Deno.test("a look already made for a file comes back from memory without another conversion", async () => {
  recentConversions.clear();
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-test-" });
  const originalFetch = globalThis.fetch;
  try {
    const source = `${directory}/tone.wav`;
    const fixture = await new Deno.Command("ffmpeg", {
      args: ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", source],
      stdout: "null",
      stderr: "piped",
    }).output();
    assert.equal(fixture.code, 0, new TextDecoder().decode(fixture.stderr));
    const audio = await Deno.readFile(source);
    const fetched: string[] = [];
    globalThis.fetch = ((url: string | URL | Request) => {
      fetched.push(String(url instanceof Request ? url.url : url));
      return Promise.resolve(new Response(audio));
    }) as typeof fetch;
    const ask = (url: string, audioVideo: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      generate(
        new Request("http://worker.example/generate", {
          method: "POST",
          body: JSON.stringify({ url, tier_limit: 0, audioVideo, ...extra }),
        }),
      );
    const address = "https://cdn.discordapp.com/attachments/1/2/tone.wav";
    const first = await ask(`${address}?ex=1&hm=a`, { visualization: "wave" });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("X-Result-Cache"), null);
    const video = new Uint8Array(await first.arrayBuffer());
    assert.equal(fetched.length, 1);

    // Another look for the same file is a real conversion.
    const other = await ask(`${address}?ex=1&hm=a`, { visualization: "bars" });
    assert.equal(other.headers.get("X-Result-Cache"), null);
    await other.body?.cancel();
    assert.equal(fetched.length, 2);

    // Back to the first look: no download, no conversion, so nothing to record.
    // Discord signs its links anew each time; the file is the same.
    const back = await ask(`${address}?ex=2&hm=b`, { visualization: "wave" });
    assert.equal(back.status, 200);
    assert.equal(back.headers.get("X-Result-Cache"), "hit");
    assert.equal(back.headers.get("Content-Type"), "video/mp4");
    assert.equal(JSON.parse(back.headers.get("X-Audio-Video")!).visualization, "wave");
    assert.deepEqual(new Uint8Array(await back.arrayBuffer()), video);
    assert.equal(fetched.length, 2);
    assert.equal(recentConversions.size, 2);

    // A kept result still has to fit the limit of whoever asks for it.
    const small = await ask(`${address}?ex=2&hm=b`, { visualization: "wave" }, { max_output_bytes: 100 });
    assert.equal(small.status, 413);
    // A different file is never answered with someone else's video.
    const key = (name: string) =>
      conversionKey(new URL(`https://cdn.discordapp.com/attachments/1/2/${name}`), resolveAudioVideo({}));
    assert.notEqual(key("tone.wav"), key("other.wav"));
    assert.equal(
      conversionKey(new URL(`${address}?ex=9`), resolveAudioVideo({})),
      key("tone.wav"),
    );
  } finally {
    globalThis.fetch = originalFetch;
    recentConversions.clear();
    await Deno.remove(directory, { recursive: true });
  }
});
