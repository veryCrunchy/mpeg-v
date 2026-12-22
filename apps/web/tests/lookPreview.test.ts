import assert from "node:assert/strict";
import test from "node:test";
import { lineColor, videoSizes, visualizationFilter, visualizationStyles } from "../utils/core/audioVideo";
import {
  lookCells,
  lookCoverage,
  lookPixels,
  lookPlan,
  lookShape,
  lookSound,
  sampleShape,
  type Look,
  type LookShape,
} from "../utils/lookPreview";

const rate = 16_000;
const look = (visualization: Look["visualization"], size: Look["size"] = "compact", fps: Look["fps"] = 15): Look => ({
  visualization,
  size,
  fps,
  color: "#ff893a",
  background: "#101313",
});
const tone = (pitch: number, loud: number, seconds = 3) =>
  Float32Array.from({ length: rate * seconds }, (_, index) => loud * Math.sin(2 * Math.PI * pitch * index / rate));
const most = (values: ArrayLike<number>) => Array.from(values).reduce((top, value) => Math.max(top, Math.abs(value)), 0);

test("the plan is read from the filter the converter runs", () => {
  // If this fails the filter has changed shape, and the preview must be taught the new steps.
  for (const visualization of visualizationStyles) {
    for (const size of Object.keys(videoSizes) as Look["size"][]) {
      for (const fps of [15, 24, 30] as const) {
        const plan = lookPlan({ visualization, size, fps }), [width, height] = videoSizes[size];
        const level = plan.levels.map((pass) => `dynaudnorm=f=${pass.span * 1000}:g=${pass.size}:p=${pass.peak}:m=${pass.most}:b=1`).join();
        const grid = plan.grid && `drawgrid=x=${plan.grid.x}:y=${plan.grid.y}:w=${plan.grid.w}:h=${plan.grid.h}:t=${plan.grid.t}:c=black,lut=y='255*gt(val,127)'`;
        const sound = `lowpass=f=${plan.cutoff},aresample=${plan.rate},${level}`;
        const shape = (mode: string) => `showwaves=s=${plan.columns}x${plan.rows}:mode=${mode}:n=1:draw=full:colors=white,format=gray,scale=${width}:${height}:flags=area`;
        const line = plan.soft && `gblur=sigma=${plan.soft.sigma}:steps=${plan.soft.steps},lut=y='min(255,val*${plan.soft.boost})'`;
        const drawn = plan.under
          ? `${sound},asplit[body][edge];[body]${shape("line")},lut=y='val*0.5'[under];[edge]${shape("p2p")},${line}[over];[under][over]blend=all_mode=lighten`
          : plan.window
          ? `aresample=${plan.rate},${level},showfreqs=s=${plan.columns}x${plan.rows}:mode=bar:ascale=log:fscale=log:win_size=${plan.window}:rate=${fps}:averaging=${plan.averaging}:colors=white,extractplanes=r,crop=${plan.columns}:${height}:0:${plan.top},scale=${width}:${height}:flags=neighbor,${grid}`
          : `lowpass=f=${plan.cutoff},aresample=${plan.rate},${level},showwaves=s=${plan.columns}x${plan.rows}:mode=${plan.centred ? "cline" : "p2p"}:n=1:draw=full:colors=white,format=gray,` +
            (grid
              ? `framestep=${plan.step},scale=${width}:${height}:flags=neighbor,${grid}`
              : `scale=${width}:${height}:flags=area` +
                (plan.soft ? `,gblur=sigma=${plan.soft.sigma}:steps=${plan.soft.steps},lut=y='min(255,val*${plan.soft.boost})'` : ""));
        const text = visualizationFilter({ visualization, size, fps });
        assert.equal(text.slice(text.indexOf("mono,") + 5, text.indexOf(",split[")), drawn);
        assert.equal(plan.window ? plan.rate : plan.rate / (plan.columns * plan.step), plan.window ? 16_000 : fps);
      }
    }
  }
});

test("silence rests on the middle line", () => {
  const quiet = new Float32Array(rate);
  const wave = lookShape(quiet, rate, 0.5, look("wave"));
  assert.ok(wave.kind === "trace" && wave.at.every((row) => row === wave.rows / 2));
  const filled = lookShape(quiet, rate, 0.5, look("filled"));
  assert.ok(filled.kind === "fill" && filled.reach.every((reach) => reach === 0));
  const bars = lookShape(quiet, rate, 0.5, look("bars"));
  assert.ok(bars.kind === "bars" && bars.tops.every((top) => top === bars.height));
  const dots = lookCells(lookShape(quiet, rate, 0.5, look("dots")));
  assert.equal(dots.reduce((sum, cell) => sum + cell, 0), 50);
  assert.ok(dots.subarray(250, 300).every((cell) => cell === 1));
});

test("quiet and loud sound are both brought up to the same level", () => {
  for (const loud of [0.01, 0.2, 0.8]) {
    for (const visualization of ["wave", "dots", "bars"] as const) {
      const style = look(visualization), plan = lookPlan(style);
      const peak = most(lookSound(tone(220, loud), rate, style, 0, plan.rate, plan.rate / 2));
      assert.ok(peak > 0.84 && peak < 0.92, `${visualization} at ${loud} peaks at ${peak}`);
    }
  }
});

test("the gain is capped, so near silence stays small", () => {
  const style = look("bars"), plan = lookPlan(style);
  const ceiling = plan.levels.reduce((gain, pass) => gain * pass.most, 1);
  const peak = most(lookSound(tone(220, 0.00001), rate, style, 0, plan.rate, plan.rate / 2));
  assert.ok(peak < 0.00001 * ceiling * 1.01 && peak > 0.00001 * ceiling * 0.5, `peaks at ${peak}`);
});

test("frames and levels are counted from where the cut begins", () => {
  const whole = Float32Array.from({ length: rate * 6 }, (_, index) => {
    const time = index / rate;
    return (0.05 + 0.4 * Math.abs(Math.sin(time * 1.7))) * Math.sin(2 * Math.PI * (140 + 30 * time) * time);
  });
  const cut = 2.5, style = look("wave", "standard", 24);
  const inside = lookShape(whole, rate, cut + 1.3, style, cut), alone = lookShape(whole.subarray(cut * rate), rate, 1.3, style);
  assert.ok(inside.kind === "trace" && alone.kind === "trace");
  assert.ok(inside.at.every((row, index) => Math.abs(row - alone.at[index]!) <= 1));
  // The same moment with the cut somewhere else is another frame of another video.
  const moved = lookShape(whole, rate, cut + 1.3, style, cut - 0.02);
  assert.ok(moved.kind === "trace" && moved.at.some((row, index) => Math.abs(row - inside.at[index]!) > 2));
});

test("a frame holds for the whole time the video shows it", () => {
  const sound = tone(187, 0.3), style = look("dots", "compact", 15);
  assert.deepEqual(lookShape(sound, rate, 1.0, style), lookShape(sound, rate, 1.066, style));
  assert.notDeepEqual(lookShape(sound, rate, 1.0, style), lookShape(sound, rate, 1.067, style));
});

test("a trace joins each column to the one before it", () => {
  const shape: LookShape = { kind: "trace", width: 40, height: 60, columns: 4, rows: 6, at: Int16Array.of(1, 4, 4, 2) };
  const cells = lookCells(shape);
  const column = (at: number) => [0, 1, 2, 3, 4, 5].filter((row) => cells[row * 4 + at]);
  assert.deepEqual([0, 1, 2, 3].map(column), [[1], [2, 3, 4], [4], [2, 3]]);
  // The first column has nothing before it, and FFmpeg reads row 0 as "nothing yet".
  const top = lookCells({ ...shape, at: Int16Array.of(3, 0, 3, 9) });
  const lit = (at: number) => [0, 1, 2, 3, 4, 5].filter((row) => top[row * 4 + at]);
  assert.deepEqual([0, 1, 2, 3].map(lit), [[3], [0, 1, 2], [3], []]);
});

test("dots are squares with a gap between them", () => {
  const style = look("dots"), plan = lookPlan(style);
  const shape: LookShape = { kind: "trace", width: 500, height: 100, columns: 50, rows: 10, grid: plan.grid, at: new Int16Array(50).fill(-1) };
  shape.at[0] = 3;
  const cover = lookCoverage(shape), on: [number, number][] = [];
  cover.forEach((value, index) => value && on.push([index % 500, Math.floor(index / 500)]));
  assert.equal(on.length, 64);
  assert.ok(on.every(([x, y]) => x >= 1 && x <= 8 && y >= 31 && y <= 38));
});

test("the filled look is a bar about the middle, half as tall in pixels as on its grid", () => {
  const shape: LookShape = { kind: "fill", width: 2, height: 10, columns: 4, rows: 20, reach: Int16Array.of(8, 8, 3, 0) };
  const cover = lookCoverage(shape), column = (x: number) => Array.from({ length: 10 }, (_, y) => cover[y * 2 + x]);
  assert.deepEqual(column(0), [0, 0, 0, 255, 255, 255, 255, 0, 0, 0]);
  // One grid column of three rows beside an empty one: half ink, then a quarter.
  assert.deepEqual(column(1), [0, 0, 0, 0, 128, 64, 0, 0, 0, 0]);
});

test("the wave is a soft line a pixel or two thick", () => {
  const style = look("wave"), shape = lookShape(new Float32Array(rate), rate, 0.5, style);
  const cover = lookCoverage(shape), column = Array.from({ length: 100 }, (_, y) => cover[y * 500 + 250]!);
  assert.equal(Math.max(...column), 255);
  const lit = column.flatMap((value, y) => value ? [y] : []);
  assert.ok(lit[0]! >= 45 && lit.at(-1)! <= 54, `rows ${lit}`);
  const solid = column.filter((value) => value > 128).length;
  assert.ok(solid >= 1 && solid <= 3, `${solid} solid rows`);
});

test("the classic look is the wave filled in from the middle, with a line of its own colour on top", () => {
  // A grid twice as fine as the picture: the wave four rows from the top, then four from the bottom.
  const shape: LookShape = { kind: "trace", width: 2, height: 10, columns: 4, rows: 20, at: new Int16Array(4).fill(4), under: true };
  const column = (from: LookShape) => Array.from({ length: 10 }, (_, y) => lookCoverage(from)[y * 2]);
  // The body is half strength from the wave to the middle and no further; the line shows where it is stronger.
  assert.deepEqual(column(shape), [0, 0, 128, 127, 127, 0, 0, 0, 0, 0]);
  assert.deepEqual(column({ ...shape, at: new Int16Array(4).fill(16) }), [0, 0, 0, 0, 0, 127, 127, 127, 128, 0]);
  // Without the body the same trace is only its line.
  assert.deepEqual(column({ ...shape, under: false }), [0, 0, 128, 0, 0, 0, 0, 0, 0, 0]);

  const style = look("classic"), frame = lookShape(tone(180, 0.4), rate, 1, style);
  assert.ok(frame.kind === "trace" && frame.under && frame.soft);
  const pixels = lookPixels(frame, style), strength = lookCoverage(frame);
  const hex = (at: number) => "#" + [0, 1, 2].map((channel) => pixels[at * 4 + channel]!.toString(16).padStart(2, "0")).join("");
  // Background where nothing is drawn, the colour in the body, the line's colour on the line.
  assert.equal(hex(strength.indexOf(0)), style.background);
  assert.equal(hex(Array.from(strength).findIndex((value, at) => value === 127 && strength[at + 1] === 127 && strength[at + 500] === 127 && strength[at + 501] === 127 && at % 2 === 0 && Math.floor(at / 500) % 2 === 0)), style.color);
  // A thin line keeps its brightness and part of its colour: greener than the orange under it.
  const line = strength.indexOf(255);
  assert.equal(lineColor(style.color), "#bfff75");
  assert.ok(line >= 0 && pixels[line * 4 + 1]! > 0x89 + 40, hex(line));
});

test("the classic line is the colour turned as green sat beside orange, and a grey only changes in lightness", () => {
  // The first videos drew #9cf42f over #fc7828.
  const [red, green, blue] = [1, 3, 5].map((at) => parseInt(lineColor("#fc7828").slice(at, at + 2), 16));
  assert.ok(green! > red! && red! > blue!, lineColor("#fc7828"));
  assert.equal(lineColor("#ffffff"), "#b3b3b3");
  assert.equal(lineColor("#000000"), "#4d4d4d");
  for (const colour of ["#ff893a", "#3b82f6", "#22c55e", "#f472b6", "#808080"]) {
    assert.match(lineColor(colour), /^#[a-f\d]{6}$/);
    assert.notEqual(lineColor(colour), colour);
  }
});

test("a pure pitch stands as one bar where FFmpeg's scale puts it", () => {
  const style = look("bars"), shape = lookShape(tone(1000, 0.3), rate, 1.5, style);
  assert.ok(shape.kind === "bars");
  // 1 kHz is bin 32 of 256, and the scale gives the low bins most of the columns.
  const column = Math.trunc(50 - 50 ** ((255 - 32) / 255));
  const tallest = shape.tops.indexOf(Math.min(...shape.tops));
  assert.ok(Math.abs(tallest - column) <= 1, `tallest at ${tallest}, expected ${column}`);
  assert.equal(shape.tops[tallest], 0);
  assert.ok(shape.tops[tallest + 12]! > 60 && shape.tops[tallest - 12]! > 60);
  const cover = lookCoverage(shape), across = Array.from({ length: 10 }, (_, x) => cover[50 * 500 + tallest * 10 + x]);
  assert.deepEqual(across, [0, 255, 255, 255, 255, 255, 255, 255, 255, 0]);
});

test("the made-up tune gives every look something to show", () => {
  for (const visualization of visualizationStyles) {
    for (const size of Object.keys(videoSizes) as Look["size"][]) {
      const shape = sampleShape(look(visualization, size, 30)), [width, height] = videoSizes[size];
      const cover = lookCoverage(shape), inked = cover.reduce((sum, value) => sum + (value ? 1 : 0), 0);
      assert.equal(cover.length, width * height);
      assert.ok(inked > width && inked < width * height * 0.8, `${visualization} ${size} inks ${inked}`);
      const values = shape.kind === "trace" ? shape.at : shape.kind === "fill" ? shape.reach : shape.tops;
      assert.ok(new Set(values).size > 3, `${visualization} ${size} is flat`);
    }
  }
});
