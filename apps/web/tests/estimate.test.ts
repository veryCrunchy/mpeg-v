import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  advance,
  clipLength,
  clock,
  defaultRate,
  defaultRates,
  devicePace,
  estimateSeconds,
  forecast,
  guessSeconds,
  jobFor,
  learn,
  leftText,
  logTime,
  pagesPicked,
  readSpeeds,
  remaining,
  span,
  speedKey,
  steady,
  strained,
  writeSpeeds,
  type JobInput,
  type Pace,
  type Speeds,
} from "../utils/estimate";

const MIB = 1024 * 1024;
const base: JobInput = { tool: "image", pdfMode: "merge", archiveMode: "create", sizes: [4 * MIB] };
const media = {
  audioFormat: "mp3",
  videoFormat: "mp4",
  maxEdge: 720,
  start: 0,
  duration: 0,
  normalize: false,
} as const;
const laptop = { cores: 8, memory: 8 };
const near = (actual: number | undefined, expected: number, margin = 1e-6) =>
  assert.ok(actual !== undefined && Math.abs(actual - expected) <= margin, `${actual} is not ${expected}`);

test("the stretch to convert follows start and length, where a length of 0 runs to the end", () => {
  assert.equal(clipLength(600, 0, 0), 600);
  assert.equal(clipLength(600, 100, 0), 500);
  assert.equal(clipLength(600, 100, 30), 30);
  assert.equal(clipLength(600, 590, 30), 10);
  assert.equal(clipLength(600, 700, 0), 0);
  for (const odd of [NaN, Infinity, -5]) assert.equal(clipLength(odd, 0, 0), 0);
});

test("a page selection is counted, and text that does not parse counts as every page", () => {
  assert.equal(pagesPicked("", 40), 40);
  assert.equal(pagesPicked("1-3, 5, 8", 40), 5);
  assert.equal(pagesPicked("2,2,2", 40), 3);
  for (const odd of ["x", "3-1", "41", "0", "1-"]) assert.equal(pagesPicked(odd, 40), 40);
});

test("each tool's work is sized in its own unit", () => {
  assert.deepEqual(jobFor({ ...base, sizes: [4 * MIB, 2 * MIB], imageFormat: "image/png" }), {
    kind: "image:png",
    units: 6,
  });
  // Sound: seconds of the kept stretch.
  assert.deepEqual(
    jobFor({ ...base, tool: "audio-format", media: { ...media, start: 60, duration: 0 }, clip: { duration: 3600 } }),
    { kind: "sound:mp3", units: 3540 },
  );
  assert.equal(
    jobFor({ ...base, tool: "audio-format", media: { ...media, normalize: true }, clip: { duration: 10 } })!.kind,
    "sound:mp3+level",
  );
  // Video: megapixel-seconds, the new frame plus half the old one.
  const video = jobFor({
    ...base,
    tool: "video",
    media: { ...media, duration: 10 },
    clip: { duration: 60, width: 1920, height: 1080 },
  })!;
  assert.equal(video.kind, "video:mp4");
  // The size setting is the longest edge, so 1080p comes out as 720 by 405.
  near(video.units, 10 * (720 * 405 + 1920 * 1080 / 2) / 1e6);
  // A small video is never enlarged, and a GIF is always fitted in 480.
  near(
    jobFor({ ...base, tool: "video", media, clip: { duration: 1, width: 640, height: 360 } })!.units,
    640 * 360 * 1.5 / 1e6,
  );
  near(
    jobFor({
      ...base,
      tool: "video",
      media: { ...media, videoFormat: "gif", maxEdge: 1080 },
      clip: { duration: 1, width: 1920, height: 1080 },
    })!.units,
    (480 * 270 + 1920 * 1080 / 2) / 1e6,
  );
  // Waveform video: the chosen frame and rate.
  near(
    jobFor({
      ...base,
      tool: "audio",
      media,
      clip: { duration: 100 },
      look: { width: 960, height: 360, fps: 15 },
    })!.units,
    100 * (0.3456 / 2 + 0.035),
  );
  // PDF pages drawn: megapixels at the chosen DPI.
  const drawn = jobFor({
    ...base,
    tool: "pdf",
    pdfMode: "render",
    pdf: { pages: "1-10", count: 200, width: 612, height: 792, dpi: 144, format: "image/jpeg" },
  })!;
  assert.equal(drawn.kind, "pdf-render:jpeg");
  near(drawn.units, 10 * 1224 * 1584 / 1e6);
  assert.deepEqual(
    jobFor({ ...base, tool: "pdf", pdfMode: "text", pdf: { pages: "", count: 30, dpi: 144, format: "image/png" } }),
    { kind: "pdf-text", units: 30 },
  );
  assert.equal(jobFor({ ...base, tool: "pdf", pdfMode: "split" })!.kind, "pdf-split");
  assert.equal(jobFor({ ...base, tool: "pdf", pdfMode: "images" })!.kind, "pdf-images");
  assert.equal(jobFor({ ...base, tool: "pdf", pdfMode: "merge" })!.kind, "pdf-edit");
  assert.deepEqual(jobFor({ ...base, tool: "zip", archiveMode: "extract" }), { kind: "unzip", units: 4 });
});

test("quick tools and jobs that cannot be sized get no estimate", () => {
  assert.equal(jobFor({ ...base, tool: "text" }), undefined);
  assert.equal(jobFor({ ...base, tool: "hash" }), undefined);
  assert.equal(jobFor({ ...base, sizes: [] }), undefined);
  // A single frame.
  assert.equal(
    jobFor({ ...base, tool: "video", media: { ...media, videoFormat: "png" }, clip: { duration: 60 } }),
    undefined,
  );
  // Media whose length is not known yet, and a PDF whose pages are not counted yet.
  assert.equal(jobFor({ ...base, tool: "audio-format", media }), undefined);
  assert.equal(jobFor({ ...base, tool: "audio-format", media, clip: {} }), undefined);
  assert.equal(
    jobFor({ ...base, tool: "pdf", pdfMode: "render", pdf: { pages: "", dpi: 144, format: "image/png" } }),
    undefined,
  );
  // A start past the end leaves nothing to do.
  assert.equal(
    jobFor({ ...base, tool: "audio-format", media: { ...media, start: 99 }, clip: { duration: 10 } }),
    undefined,
  );
});

test("every kind of work a job can name has a default", () => {
  for (const [kind, rate] of Object.entries(defaultRates)) {
    assert.ok(rate > 0 && Number.isFinite(rate), kind);
    assert.equal(defaultRate(kind), rate);
  }
  near(defaultRate("sound:mp3+level")!, defaultRates["sound:mp3"]! * 4);
  for (const kind of ["nothing", "video:mp4+level", "constructor", "__proto__", "toString"]) {
    assert.equal(defaultRate(kind), undefined, kind);
  }
});

test("a length the browser could not read is sized up from the bytes", () => {
  near(guessSeconds("song.mp3", 2_400_000), 100);
  near(guessSeconds("take.wav", 17_640_000), 100);
  near(guessSeconds("film.mkv", 62_500_000), 100);
  assert.ok(guessSeconds("lossless.flac", 9_000_000) < guessSeconds("song.ogg", 9_000_000));
});

test("before anything is measured the defaults apply, slowed for a modest device", () => {
  const job = { kind: "sound:mp3", units: 3600 };
  const usual = defaultRates["sound:mp3"]!;
  near(estimateSeconds(job, {}, laptop)!, 3600 * usual);
  near(estimateSeconds(job, {}, {})!, 3600 * usual);
  assert.ok(estimateSeconds(job, {}, { cores: 4, memory: 8 })! > estimateSeconds(job, {}, laptop)!);
  assert.ok(estimateSeconds(job, {}, { cores: 2, memory: 2 })! > estimateSeconds(job, {}, { cores: 4, memory: 4 })!);
  assert.equal(devicePace({}, { cores: 2, memory: 2 }), 3);
  assert.equal(estimateSeconds({ kind: "nothing", units: 5 }, {}, laptop), undefined);
});

test("a measured kind uses its own figure, and tells how fast the device is for the rest", () => {
  const speeds: Speeds = { "sound:mp3": { rate: defaultRates["sound:mp3"]! / 4, runs: 3 } };
  // Measured on this device: the hardware hints no longer count.
  near(estimateSeconds({ kind: "sound:mp3", units: 100 }, speeds, { cores: 2, memory: 2 })!, 100 * defaultRates["sound:mp3"]! / 4);
  // Four times faster than the default at one kind, so the others are scaled the same way.
  near(devicePace(speeds, { cores: 2, memory: 2 }), 0.25);
  near(estimateSeconds({ kind: "video:mp4", units: 100 }, speeds, laptop)!, 100 * defaultRates["video:mp4"]! * 0.25);
  // One wild figure cannot scale the rest without bound.
  assert.equal(devicePace({ zip: { rate: 800, runs: 1 } }, laptop), 4);
  assert.equal(devicePace({ zip: { rate: 0.000001, runs: 1 } }, laptop), 0.25);
  // Entries that are not measurements are passed over.
  assert.equal(devicePace({ zip: { rate: 0, runs: 0 }, nothing: { rate: 5, runs: 2 } }, laptop), 1);
});

test("the record follows the last few runs and leaves out runs that say nothing", () => {
  const job = { kind: "video:mp4", units: 100 };
  let speeds = learn({}, job, 200);
  assert.deepEqual(speeds, { "video:mp4": { rate: 2, runs: 1 } });
  // The first runs are averaged plainly.
  speeds = learn(speeds, job, 100);
  near(speeds["video:mp4"]!.rate, 1.5);
  assert.equal(speeds["video:mp4"]!.runs, 2);
  // Later ones move it by a quarter each, so it settles on the new speed within a few runs.
  let settled: Speeds = { "video:mp4": { rate: 2, runs: 10 } };
  settled = learn(settled, job, 100);
  near(settled["video:mp4"]!.rate, 1.75);
  for (let run = 0; run < 12; run++) settled = learn(settled, job, 100);
  near(settled["video:mp4"]!.rate, 1, 0.05);
  assert.ok(settled["video:mp4"]!.runs <= 99);
  // Left out: under a second, nothing to measure against, or not a real number.
  const before = { "video:mp4": { rate: 2, runs: 1 } };
  for (const [units, seconds] of [[100, 0.5], [0, 10], [100, NaN], [100, Infinity], [-5, 10]] as const) {
    assert.equal(learn(before, { kind: "video:mp4", units }, seconds), before);
  }
  assert.deepEqual(learn({}, { kind: "nothing", units: 1 }, 10), {});
  // One odd run is held within reach of the default.
  near(learn({}, { kind: "zip", units: 1 }, 100_000)["zip"]!.rate, defaultRates.zip! * 20);
  // The record that was passed in is not changed.
  assert.deepEqual(before, { "video:mp4": { rate: 2, runs: 1 } });
});

test("times are said the way people say them", () => {
  assert.equal(span(1), "5 seconds");
  assert.equal(span(12), "10 seconds");
  assert.equal(span(43), "45 seconds");
  assert.equal(span(58), "1 minute");
  assert.equal(span(89), "1 minute");
  assert.equal(span(100), "2 minutes");
  assert.equal(span(59.6 * 60), "1 hour");
  assert.equal(span(64 * 60), "1 hour");
  assert.equal(span(80 * 60), "1 hour 20 minutes");
  assert.equal(span(150 * 60), "2 hours 30 minutes");
});

test("an estimate is shown only when it is worth saying, and long jobs are marked", () => {
  for (const quick of [undefined, 0, 4.9, NaN, Infinity, -3]) assert.equal(forecast(quick), undefined);
  assert.deepEqual(forecast(12), { text: "About 10 seconds on this device", long: false });
  assert.deepEqual(forecast(59), { text: "About 1 minute on this device", long: false });
  assert.deepEqual(forecast(125), { text: "About 2 minutes on this device", long: true });
  assert.deepEqual(forecast(200_000), { text: "More than a day on this device", long: true });
});

/** A job that moves evenly: one reading every `step` seconds. */
function run(perSecond: number, seconds: number, step = 0.5) {
  let pace: Pace | undefined;
  for (let time = 0; time <= seconds + 1e-9; time += step) pace = advance(pace, perSecond * time, time * 1000);
  return pace!;
}

test("time left follows a steady job and counts down between readings", () => {
  const pace = run(0.01, 20);
  near(remaining(pace, 20_000)!, 80, 0.01);
  near(remaining(pace, 25_000)!, 75, 0.01);
  assert.equal(leftText(remaining(pace, 20_000)!), "About 1 minute left");
});

test("time left is not shown too early, and never negative or absurd", () => {
  assert.equal(remaining(undefined, 0), undefined);
  // One reading is a starting point, not a speed.
  assert.equal(remaining(advance(undefined, 0.5, 0), 5000), undefined);
  // Under two seconds of readings.
  assert.equal(remaining(run(0.01, 1.5), 1500), undefined);
  // Past its end by a little it reads zero; past it by a lot it is not known any more.
  const done = run(0.1, 9.5);
  assert.equal(remaining(done, 12_000), 0);
  assert.equal(remaining(done, 40_000), undefined);
  // Over a day.
  assert.equal(remaining(run(1e-7, 10), 10_000), undefined);
  // Odd readings are held between nothing and all of it.
  assert.equal(advance(undefined, NaN, 0).fraction, 0);
  assert.equal(advance(undefined, 7, 0).fraction, 1);
  assert.equal(advance(undefined, -1, 0).fraction, 0);
  for (const pace of [run(0.01, 20), run(0.5, 1.9), done]) {
    for (let now = 0; now < 200_000; now += 700) {
      const left = remaining(pace, now);
      assert.ok(left === undefined || (left >= 0 && left <= 86_400), `${left}`);
    }
  }
});

test("one slow stretch does not make the time left jump", () => {
  let pace = run(0.01, 20);
  const before = remaining(pace, 20_000)!;
  // Half a second in which a tenth of the usual progress is made.
  pace = advance(pace, 0.2 + 0.0005, 20_500);
  const after = remaining(pace, 20_500)!;
  assert.ok(after > before && after < before * 1.6, `${before} to ${after}`);
  // Readings that crowd together are folded into the next one.
  assert.equal(advance(pace, 0.21, 20_600), pace);
  assert.equal(advance(pace, pace.fraction, 30_000), pace);
  // Progress going backwards is a new count.
  assert.deepEqual(advance(pace, 0.05, 21_000), { since: 21_000, at: 21_000, fraction: 0.05, rate: 0, readings: 0 });
});

test("progress that comes in a few large steps still gives a time left", () => {
  // Five files of four seconds each, told at the start of each.
  let pace: Pace | undefined;
  for (let file = 0; file < 3; file++) pace = advance(pace, file / 5, file * 4000);
  near(remaining(pace, 8000)!, 12, 0.01);
  near(remaining(pace, 11_000)!, 9, 0.01);
});

test("the figure on screen falls freely and rises only for a real change", () => {
  assert.equal(steady(undefined, 40), 40);
  assert.equal(steady(40, undefined), undefined);
  assert.equal(steady(40, 38), 38);
  assert.equal(steady(40, 44), 40);
  assert.equal(steady(40, 49), 40);
  assert.equal(steady(40, 60), 60);
  assert.equal(steady(4, 9), 4);
});

test("words for time left and time spent", () => {
  assert.equal(leftText(0), "A few seconds left");
  assert.equal(leftText(4), "A few seconds left");
  assert.equal(leftText(41), "About 40 seconds left");
  assert.equal(leftText(600), "About 10 minutes left");
  assert.equal(clock(0), "0:00");
  assert.equal(clock(42.9), "0:42");
  assert.equal(clock(125), "2:05");
  assert.equal(clock(3725), "1:02:05");
  assert.equal(clock(NaN), "0:00");
  assert.equal(clock(-4), "0:00");
});

test("the converter's log gives the output time it has reached", () => {
  assert.equal(
    logTime("frame=  120 fps= 24 q=28.0 size=     256kB time=00:00:04.00 bitrate= 524.3kbits/s speed=0.8x"),
    4,
  );
  assert.equal(logTime("size=    1024kB time=01:02:03.50 bitrate= 128.0kbits/s speed=30x"), 3723.5);
  for (const line of [
    "frame=    0 fps=0.0 q=0.0 size=       0kB time=N/A bitrate=N/A speed=N/A",
    "size=       0kB time=-00:00:00.02 bitrate=N/A",
    "  Duration: 00:03:20.00, start: 0.000000, bitrate: 128 kb/s",
    "",
  ]) {
    assert.equal(logTime(line), undefined, line);
  }
});

test("a job is flagged when it may be more than the device's memory can take", () => {
  const GIB = 1024 * MIB;
  assert.equal(strained(100 * MIB, "video", laptop), false);
  assert.equal(strained(1.1 * GIB, "video", laptop), true);
  // Rewriting a PDF needs more room for the same bytes.
  assert.equal(strained(600 * MIB, "zip", laptop), false);
  assert.equal(strained(600 * MIB, "pdf", laptop), true);
  // Less memory, or none reported, draws the line lower.
  assert.equal(strained(300 * MIB, "video", { memory: 2 }), true);
  assert.equal(strained(600 * MIB, "video", {}), true);
  assert.equal(strained(400 * MIB, "video", {}), false);
  // Frames above 4K.
  assert.equal(strained(MIB, "video", laptop, 3840 * 2160), false);
  assert.equal(strained(MIB, "video", laptop, 7680 * 4320), true);
});

test("the record on the device holds timings by kind of work and nothing else", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
  };
  assert.deepEqual(readSpeeds(storage), {});
  assert.deepEqual(readSpeeds(undefined), {});
  const speeds = learn(learn({}, { kind: "video:mp4", units: 100 }, 123.456789), { kind: "zip", units: 50 }, 2);
  writeSpeeds(storage, speeds);
  assert.deepEqual([...kept.keys()], [speedKey]);
  assert.equal(speedKey, "mpeg-v.speed.v1");
  assert.deepEqual(JSON.parse(kept.get(speedKey)!), {
    "video:mp4": { rate: 1.235, runs: 1 },
    zip: { rate: 0.04, runs: 1 },
  });
  assert.deepEqual(readSpeeds(storage), {
    "video:mp4": { rate: 1.235, runs: 1 },
    zip: { rate: 0.04, runs: 1 },
  });
  // Anything that is not a timing for a known kind of work is dropped on reading.
  kept.set(
    speedKey,
    JSON.stringify({
      zip: { rate: 0.05, runs: 2, name: "holiday.zip" },
      "holiday.mp4": { rate: 1, runs: 1 },
      gzip: { rate: -1, runs: 1 },
      gunzip: { rate: 1, runs: 0 },
      unzip: { rate: "fast", runs: 1 },
      "pdf-text": null,
      "pdf-edit": { rate: 1, runs: 1e9 },
      __proto__: { rate: 1, runs: 1 },
    }),
  );
  assert.deepEqual(readSpeeds(storage), { zip: { rate: 0.05, runs: 2 }, "pdf-edit": { rate: 1, runs: 99 } });
  for (const broken of ["not json", "[]", "null", "5", '"text"']) {
    kept.set(speedKey, broken);
    assert.deepEqual(readSpeeds(storage), {});
  }
  // Storage that refuses is the same as none.
  const refusing = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("full");
    },
  };
  assert.deepEqual(readSpeeds(refusing), {});
  assert.doesNotThrow(() => writeSpeeds(refusing, speeds));
});
