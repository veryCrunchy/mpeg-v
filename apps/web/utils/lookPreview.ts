/**
 * One frame of the waveform video, worked out the way FFmpeg draws it.
 *
 * `visualizationFilter()` is the truth: its numbers are read from the filter text, and the
 * steps here follow what each named filter does to the sound and to the picture. The sound
 * comes from a low-rate decoded copy, so levels are close rather than exact.
 */
import { lineColor, videoSizes, visualizationFilter, type AudioVideoSettings } from "./core/audioVideo";

export type Look = Pick<AudioVideoSettings, "visualization" | "color" | "background" | "size" | "fps">;

interface Level {
  /** Seconds of sound judged at a time. */
  span: number;
  /** How many of those the gain is smoothed over. */
  size: number;
  peak: number;
  most: number;
}
interface Soft {
  sigma: number;
  steps: number;
  boost: number;
}
interface Grid {
  x: number;
  y: number;
  w: number;
  h: number;
  t: number;
}
export interface LookPlan {
  width: number;
  height: number;
  fps: number;
  /** The rate the sound is levelled and drawn at. */
  rate: number;
  /** Lowpass applied before anything else, 0 for none. */
  cutoff: number;
  levels: Level[];
  /** The grid the drawing filter works on: finer than the frame, or coarser. */
  columns: number;
  rows: number;
  /** Bars grow from the middle instead of tracing the wave. */
  centred: boolean;
  /** The scaled-down trace is blurred, then made this many times stronger, to widen it. */
  soft?: Soft;
  /** The wave is also filled in from the middle, at half strength, under the trace. */
  under: boolean;
  /** Drawn frames per frame of video; the others are dropped. */
  step: number;
  /** Lines in the background colour that cut the picture into cells. */
  grid?: Grid;
  /** Samples per spectrum, 0 when the look is not a spectrum. */
  window: number;
  averaging: number;
  /** Rows cut off the top of the spectrum. */
  top: number;
}

const numbers = (text: string, pattern: RegExp) => (pattern.exec(text) ?? []).slice(1).map(Number);
const plans = new Map<string, LookPlan>();

/** What the converter will do for this look, read from its filter. */
export function lookPlan(look: Pick<Look, "visualization" | "size" | "fps">): LookPlan {
  const key = `${look.visualization}|${look.size}|${look.fps}`;
  const known = plans.get(key);
  if (known) return known;
  const text = visualizationFilter({ visualization: look.visualization, size: look.size, fps: look.fps });
  const [width, height] = videoSizes[look.size];
  const levels = [...text.matchAll(/dynaudnorm=([^,]*)/g)].map(([, options]) => {
    const set: Record<string, string> = Object.fromEntries(options!.split(":").map((pair) => pair.split("=")));
    return {
      span: Number(set.f ?? 500) / 1000,
      size: Number(set.g ?? 31),
      peak: Number(set.p ?? 0.95),
      most: Number(set.m ?? 10),
    };
  });
  const [columns = width, rows = height] = numbers(text, /show(?:waves|freqs)=s=(\d+)x(\d+)/);
  const [x = 0, y = 0, w = 0, h = 0, t = 0] = numbers(text, /drawgrid=x=(-?\d+):y=(-?\d+):w=(\d+):h=(\d+):t=(\d+)/);
  const [sigma = 0, steps = 1] = numbers(text, /gblur=sigma=([\d.]+):steps=(\d+)/);
  const plan: LookPlan = {
    width,
    height,
    fps: look.fps,
    rate: numbers(text, /aresample=(\d+)/)[0] ?? 44_100,
    cutoff: numbers(text, /lowpass=f=(\d+)/)[0] ?? 0,
    levels,
    columns,
    rows,
    centred: text.includes("mode=cline"),
    soft: sigma ? { sigma, steps, boost: numbers(text, /lut=y='min\(255,val\*([\d.]+)\)'/)[0] ?? 1 } : undefined,
    under: text.includes("mode=line:"),
    step: numbers(text, /framestep=(\d+)/)[0] ?? 1,
    grid: w && h ? { x, y, w, h, t } : undefined,
    window: text.includes("showfreqs=") ? numbers(text, /win_size=(\d+)/)[0] ?? 2048 : 0,
    averaging: numbers(text, /averaging=(\d+)/)[0] ?? 1,
    top: numbers(text, /crop=\d+:\d+:\d+:(\d+)/)[0] ?? 0,
  };
  plans.set(key, plan);
  return plan;
}

interface Frame {
  width: number;
  height: number;
  columns: number;
  rows: number;
  grid?: Grid;
}
/**
 * What one frame shows, one number per grid column.
 * - trace: the row the wave is on (wave, dots, classic). Neighbours are joined down the column,
 *   and `soft` says how a fine trace is blurred and strengthened into a line. With `under` the
 *   wave is filled in from the middle as well, at half strength, and the line takes its own colour.
 * - fill: how many rows the bar covers, centred on the middle (filled).
 * - bars: the bar's top edge in pixels from the top; `height` means no bar.
 */
export type LookShape = Frame & (
  | { kind: "trace"; at: Int16Array; soft?: Soft; under?: boolean }
  | { kind: "fill"; reach: Int16Array }
  | { kind: "bars"; tops: Int16Array }
);

interface Sound {
  samples: Float32Array;
  rate: number;
}

// Resampling: a windowed sinc, looked up from a table.
const crossings = 16, fine = 32;
const kernel = new Float32Array((crossings + 2) * fine + 1);
for (let slot = 0; slot < crossings * fine; slot++) {
  const at = slot / fine, turn = Math.PI * at;
  const shape = 0.42 + 0.5 * Math.cos(turn / crossings) + 0.08 * Math.cos(2 * turn / crossings);
  kernel[slot] = (at ? Math.sin(turn) / turn : 1) * shape;
}

// The value halfway between two samples, from the six on either side.
const beside = 6;
const halfway = Array.from({ length: beside }, (_, index) => {
  const turn = Math.PI * (index + 0.5);
  return Math.sin(turn) / turn * (0.42 + 0.5 * Math.cos(turn / beside) + 0.08 * Math.cos(2 * turn / beside));
});
const halfwayTotal = 2 * halfway.reduce((sum, weight) => sum + weight, 0);

/**
 * FFmpeg's `lowpass` (two poles, Q 0.707). It runs on the file at its full rate, where the top
 * of this copy's range is far from the ceiling, so a low-rate copy is filtered at twice its rate.
 */
function lowpass(samples: Float32Array, rate: number, cutoff: number) {
  const double = rate < 32_000;
  const turn = 2 * Math.PI * cutoff / (double ? rate * 2 : rate), alpha = Math.sin(turn) / (2 * 0.707), a0 = 1 + alpha;
  const b1 = (1 - Math.cos(turn)) / a0, b0 = b1 / 2, a1 = -2 * Math.cos(turn) / a0, a2 = (1 - alpha) / a0;
  const source = new Float32Array(samples.length + 2 * beside);
  source.set(samples, beside);
  let in1 = 0, in2 = 0, out1 = 0, out2 = 0;
  for (let index = 0; index < samples.length; index++) {
    const at = index + beside;
    if (double) {
      let between = 0;
      for (let reach = 0; reach < beside; reach++) between += halfway[reach]! * (source[at - 1 - reach]! + source[at + reach]!);
      between /= halfwayTotal;
      const out = b0 * between + b1 * in1 + b0 * in2 - a1 * out1 - a2 * out2;
      in2 = in1;
      in1 = between;
      out2 = out1;
      out1 = out;
    }
    const now = source[at]!, out = b0 * now + b1 * in1 + b0 * in2 - a1 * out1 - a2 * out2;
    in2 = in1;
    in1 = now;
    out2 = out1;
    samples[index] = out1 = out;
  }
}

/**
 * `count` samples at `rate` from `from` seconds, after the lowpass, holding nothing the new
 * rate cannot carry. Past either end of the sound there is silence.
 */
function heard(sound: Sound, cutoff: number, rate: number, from: number, count: number) {
  const { samples } = sound, ratio = sound.rate / rate, first = from * sound.rate;
  const plain = rate === sound.rate && Math.abs(first - Math.round(first)) < 1e-6;
  const factor = rate < sound.rate ? 0.97 / ratio : 1;
  const reach = plain ? 0 : Math.ceil(crossings / factor);
  // The filter starts from rest a little early, so it has settled where it counts.
  const warm = cutoff ? Math.ceil(12 * sound.rate / cutoff) : 0;
  const low = Math.floor(first) - reach - warm, high = Math.ceil(first + count * ratio) + reach + 1;
  const piece = new Float32Array(high - low), out = new Float32Array(count);
  const begin = Math.max(0, low), end = Math.min(samples.length, high);
  if (end > begin) piece.set(samples.subarray(begin, end), begin - low);
  if (cutoff) lowpass(piece, sound.rate, cutoff);
  if (plain) {
    const at = Math.round(first) - low;
    out.set(piece.subarray(at, at + count));
    return out;
  }
  for (let index = 0; index < count; index++) {
    const centre = first + index * ratio - low;
    let sum = 0, weight = 0;
    for (let at = Math.ceil(centre - reach), last = Math.floor(centre + reach); at <= last; at++) {
      const slot = Math.abs(at - centre) * factor * fine, whole = slot | 0;
      const share = kernel[whole]! + (kernel[whole + 1]! - kernel[whole]!) * (slot - whole);
      sum += piece[at]! * share;
      weight += share;
    }
    out[index] = sum / weight;
  }
  return out;
}

function erf(value: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(value));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t *
    Math.exp(-value * value);
  return value < 0 ? -y : y;
}
const remembered = <T>(work: (key: number) => T) => {
  const known = new Map<number, T>();
  return (key: number) => {
    let value = known.get(key);
    if (value === undefined) known.set(key, value = work(key));
    return value;
  };
};

/**
 * The gain `dynaudnorm` settles on, as a function of seconds from the start of the cut.
 * Each pass judges the loudest sample of every frame, takes the lowest gain of the frames
 * around it, smooths that with a bell curve and glides from one frame's gain to the next.
 * Only the frames near the asked moment are ever worked out.
 */
function levelling(sound: Sound, plan: LookPlan, start: number) {
  // Well under the lowpass, the copy's own rate judges loudness as well as the look's does.
  const rate = plan.cutoff && plan.cutoff * 8 <= plan.rate ? sound.rate : Math.min(plan.rate, sound.rate);
  const whole = rate === sound.rate;
  let gained = (_seconds: number) => 1;
  for (const level of plan.levels) {
    // FFmpeg's frames hold an even number of samples.
    const length = Math.round(plan.rate * level.span), span = (length + length % 2) / plan.rate;
    const before = gained, half = level.size >> 1, sigma = level.size / 6;
    const bell = Array.from({ length: level.size }, (_, index) => Math.exp(-((index - half) ** 2) / (2 * sigma * sigma)));
    const total = bell.reduce((sum, weight) => sum + weight, 0);
    const wanted = remembered((frame: number) => {
      const from = start + frame * span;
      const piece = heard(sound, plan.cutoff, rate, whole ? Math.round(from * rate) / rate : from, Math.max(1, Math.round(span * rate)));
      let top = Number.EPSILON;
      for (let index = 0; index < piece.length; index++) {
        const loud = Math.abs(piece[index]!) * before(frame * span + index / rate);
        if (loud > top) top = loud;
      }
      // A soft ceiling, as in the filter.
      return erf(0.886226925452758 * level.peak / top / level.most) * level.most;
    });
    // Before the first frame the filter has only a shortened run of frames to go on.
    const lowest = remembered((frame: number) => {
      let low = Infinity;
      for (let at = Math.max(0, frame - half), last = frame + half + (frame < 0 ? 1 : 0); at <= last; at++) {
        low = Math.min(low, wanted(at));
      }
      return low;
    });
    const settled = remembered((frame: number) => {
      if (frame < 0) return wanted(0);
      let sum = 0;
      for (let index = 0; index < level.size; index++) sum += bell[index]! / total * lowest(frame + index - half);
      return Math.min(sum, wanted(frame + 1));
    });
    gained = (seconds) => {
      const place = seconds / span, frame = Math.floor(place), last = settled(frame - 1);
      return before(seconds) * (last + (settled(frame) - last) * (place - frame));
    };
  }
  return gained;
}

const levels = new WeakMap<Float32Array, Map<string, { start: number; gain: (seconds: number) => number }>>();
function levelOf(sound: Sound, plan: LookPlan, start: number) {
  let kept = levels.get(sound.samples);
  if (!kept) levels.set(sound.samples, kept = new Map());
  const key = `${sound.rate}|${plan.rate}|${plan.cutoff}|${JSON.stringify(plan.levels)}`;
  let level = kept.get(key);
  if (level?.start !== start) kept.set(key, level = { start, gain: levelling(sound, plan, start) });
  return level.gain;
}

/** To the nearest whole number, halves away from zero, as FFmpeg rescales. */
const nearest = (value: number) => value < 0 ? -Math.floor(0.5 - value) : Math.floor(value + 0.5);

const turns = new Map<number, { cos: Float64Array; sin: Float64Array; shape: Float32Array; scale: number }>();
/** The strength of each pitch in `real`, which is overwritten. */
function spectrum(real: Float64Array) {
  const size = real.length;
  let set = turns.get(size);
  if (!set) {
    set = { cos: new Float64Array(size / 2), sin: new Float64Array(size / 2), shape: new Float32Array(size), scale: 0 };
    for (let index = 0; index < size / 2; index++) {
      set.cos[index] = Math.cos(2 * Math.PI * index / size);
      set.sin[index] = -Math.sin(2 * Math.PI * index / size);
    }
    for (let index = 0; index < size; index++) {
      set.shape[index] = 0.5 * (1 - Math.cos(2 * Math.PI * index / (size - 1)));
      set.scale += set.shape[index]! ** 2;
    }
    turns.set(size, set);
  }
  const imaginary = new Float64Array(size);
  for (let index = 0; index < size; index++) real[index]! *= set.shape[index]!;
  for (let index = 1, swap = 0; index < size; index++) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) [real[index], real[swap]] = [real[swap]!, real[index]!];
  }
  for (let width = 2; width <= size; width <<= 1) {
    const stride = size / width;
    for (let from = 0; from < size; from += width) {
      for (let index = 0; index < width / 2; index++) {
        const cos = set.cos[index * stride]!, sin = set.sin[index * stride]!;
        const low = from + index, high = low + width / 2;
        const re = real[high]! * cos - imaginary[high]! * sin, im = real[high]! * sin + imaginary[high]! * cos;
        real[high] = real[low]! - re;
        imaginary[high] = imaginary[low]! - im;
        real[low]! += re;
        imaginary[low]! += im;
      }
    }
  }
  const strengths = new Float64Array(size / 2);
  for (let index = 0; index < size / 2; index++) strengths[index] = Math.hypot(real[index]!, imaginary[index]!) / set.scale;
  return strengths;
}

/**
 * The sound as the drawing filter is handed it: filtered, levelled and at the look's own rate.
 * `first` counts samples at that rate from `start`, the second where the cut begins.
 */
export function lookSound(samples: Float32Array, rate: number, look: Look, start: number, first: number, count: number) {
  const plan = lookPlan(look), sound = { samples, rate }, gain = levelOf(sound, plan, start);
  const piece = heard(sound, plan.cutoff, plan.rate, start + first / plan.rate, count);
  for (let index = 0; index < count; index++) piece[index]! *= gain((first + index) / plan.rate);
  return piece;
}

/**
 * The frame of video at `time` seconds into a sound, for a look.
 * `start` is where the cut begins: frames and levels are counted from there.
 */
export function lookShape(samples: Float32Array, rate: number, time: number, look: Look, start = 0): LookShape {
  const plan = lookPlan(look);
  const { width, height, columns, rows, grid } = plan;
  const frame = Math.floor((time - start) * plan.fps + 1e-6);
  if (plan.window) {
    // `showfreqs`: a spectrum every half window; a frame shows the first one due at its time.
    const hop = plan.window / 2, bins = plan.window / 2, floor = Math.fround(1e-6);
    const depth = plan.averaging > 1 ? 5 * plan.averaging : 0;
    const average = new Float32Array(bins), seen = new Uint8Array(bins);
    const tall = new Float64Array(columns).fill(Infinity);
    for (let now = frame < 0 ? frame - depth : Math.max(0, frame - depth); now <= frame; now++) {
      const turn = now > 0 || frame < 0 ? Math.ceil((now - 0.5) * plan.rate / (hop * plan.fps)) : 0;
      const first = (turn - 1) * hop;
      const piece = Float64Array.from(lookSound(samples, rate, look, start, first, plan.window));
      // The video starts from silence.
      if (frame >= 0) piece.fill(0, 0, Math.min(piece.length, Math.max(0, -first)));
      const strengths = spectrum(piece);
      for (let bin = 0; bin < bins; bin++) {
        const level = Math.log(Math.min(1, Math.max(floor, strengths[bin]!))) / Math.log(floor);
        const y = Math.trunc(level * rows - 1);
        if (y < 0) continue;
        // Each drawn frame moves part of the way to the new level.
        average[bin] = seen[bin] ? average[bin]! + (y - average[bin]!) / Math.min(Math.max(now, 0) + 1, plan.averaging) : y;
        seen[bin] = 1;
      }
    }
    for (let bin = 0; bin < bins; bin++) {
      if (!seen[bin]) continue;
      const y = Math.min(rows - 1, Math.max(0, Math.trunc(average[bin]!)));
      // FFmpeg's "log" scale gives the low pitches most of the width.
      const from = columns ** ((bins - bin - 1) / (bins - 1)), left = Math.trunc(columns - from);
      const wide = from - columns ** ((bins - bin - 2) / (bins - 1));
      for (let column = left; column < left + wide && column < columns; column++) {
        if (y < tall[column]!) tall[column] = y;
      }
    }
    const tops = Int16Array.from(tall, (y) => Math.min(height, Math.max(0, y - plan.top)));
    return { kind: "bars", width, height, columns, rows: height, grid, tops };
  }
  // `showwaves`: one sample per column, a frame's worth at a time.
  const first = frame * plan.step * columns;
  const piece = lookSound(samples, rate, look, start, first, columns);
  const values = new Int16Array(columns);
  for (let column = 0; column < columns; column++) {
    const sample = Math.min(32767, Math.max(-32768, Math.round(piece[column]! * 32768)));
    values[column] = plan.centred
      ? Math.min(rows, nearest(Math.abs(sample) * rows / 32767))
      : (rows >> 1) - nearest(sample * (rows >> 1) / 32767);
  }
  return plan.centred
    ? { kind: "fill", width, height, columns, rows, grid, reach: values }
    : { kind: "trace", width, height, columns, rows, grid, at: values, soft: plan.soft, ...(plan.under ? { under: true } : {}) };
}

/** Which squares of the grid a trace or fill lights, row by row. */
export function lookCells(shape: LookShape, into?: Uint8Array): Uint8Array {
  const { columns, rows } = shape, size = columns * rows;
  const lit = into?.length === size ? into.fill(0) : new Uint8Array(size);
  if (shape.kind === "bars") return lit;
  if (shape.kind === "fill") {
    for (let column = 0; column < columns; column++) {
      const reach = shape.reach[column]!, from = (rows - reach) >> 1;
      for (let row = from; row < from + reach; row++) lit[row * columns + column] = 1;
    }
    return lit;
  }
  // A frame's first column has nothing to join to; FFmpeg also takes row 0 for "nothing yet".
  let last = 0;
  for (let column = 0; column < columns; column++) {
    const row = shape.at[column]!;
    if (row >= 0 && row < rows) {
      lit[row * columns + column] = 1;
      if (last && row !== last) {
        const from = Math.min(Math.max(last, -1), rows), low = Math.min(from, row), high = Math.max(from, row);
        for (let between = low + 1; between < high; between++) lit[between * columns + column] = 1;
      }
    }
    last = row;
  }
  return lit;
}

const modulo = (value: number, by: number) => ((value % by) + by) % by;
let spare: Uint8Array | undefined, blurred = new Float32Array(0), counted = new Uint8Array(0);

/**
 * The body of the classic look: every column filled from the middle row to the wave, scaled down
 * with the rest and halved, and shown wherever the line over it is fainter.
 */
function underlay(out: Uint8ClampedArray, shape: LookShape & { kind: "trace" }) {
  const { width, height, columns, rows } = shape;
  const by = columns / width, down = rows / height, share = 255 / (by * down), middle = rows >> 1;
  if (counted.length < width * height) counted = new Uint8Array(width * height);
  const count = counted.fill(0, 0, width * height);
  for (let column = 0; column < columns; column++) {
    const to = Math.min(rows - 1, Math.max(0, shape.at[column]!)), x = Math.floor(column / by);
    for (let row = Math.min(middle, to), last = Math.max(middle, to); row < last; row++) count[Math.floor(row / down) * width + x]!++;
  }
  for (let index = 0; index < width * height; index++) {
    const body = Math.round(count[index]! * share) >> 1;
    if (body > out[index]!) out[index] = body;
  }
}

/** FFmpeg's `gblur` and the strengthening after it, on the rows from `top` to `bottom`. */
function soften(out: Uint8ClampedArray, width: number, height: number, soft: Soft, top: number, bottom: number) {
  // Past a few pixels the blur leaves nothing that rounds to a level.
  const margin = Math.ceil(6 * soft.sigma) + 2;
  top = Math.max(0, top - margin);
  bottom = Math.min(height - 1, bottom + margin);
  const tall = bottom - top + 1, size = width * tall, lambda = soft.sigma ** 2 / (2 * soft.steps);
  const nu = (1 + 2 * lambda - Math.sqrt(1 + 4 * lambda)) / (2 * lambda), edge = 1 / (1 - nu);
  const scale = (nu / lambda) ** (2 * soft.steps);
  if (blurred.length < size) blurred = new Float32Array(size);
  const work = blurred;
  for (let index = 0; index < size; index++) work[index] = out[top * width + index]!;
  // One pass each way along every line, then down and up every column, as the filter does.
  // What fades below a millionth of a level is dropped: numbers that small are slow to carry.
  const least = 1e-6;
  for (let step = 0; step < soft.steps; step++) {
    for (let first = 0; first < size; first += width) {
      const last = first + width - 1;
      work[first]! *= edge;
      for (let at = first + 1; at <= last; at++) {
        const from = work[at - 1]!;
        if (from > least) work[at]! += nu * from;
      }
      work[last]! *= edge;
      for (let at = last; at > first; at--) {
        const from = work[at]!;
        if (from > least) work[at - 1]! += nu * from;
      }
    }
  }
  for (let step = 0; step < soft.steps; step++) {
    for (let at = 0; at < width; at++) work[at]! *= edge;
    for (let at = width; at < size; at++) {
      const from = work[at - width]!;
      if (from > least) work[at]! += nu * from;
    }
    for (let at = size - width; at < size; at++) work[at]! *= edge;
    for (let at = size - 1; at >= width; at--) {
      const from = work[at]!;
      if (from > least) work[at - width]! += nu * from;
    }
  }
  for (let index = 0; index < size; index++) {
    const level = work[index]! * scale;
    out[top * width + index] = level < 0.5 ? 0 : Math.trunc(Math.min(255, Math.round(Math.min(255, level)) * soft.boost));
  }
}

/** How strongly the colour shows on each pixel of the frame, 0 to 255, row by row. */
export function lookCoverage(shape: LookShape, into?: Uint8ClampedArray): Uint8ClampedArray {
  const { width, height, columns, rows, grid } = shape;
  const out = into?.length === width * height ? into.fill(0) : new Uint8ClampedArray(width * height);
  // Which columns and rows of pixels the grid lines take.
  const cutX = Uint8Array.from({ length: width }, (_, x) => grid && modulo(x - grid.x, grid.w) < grid.t ? 1 : 0);
  const cutY = Uint8Array.from({ length: height }, (_, y) => grid && modulo(y - grid.y, grid.h) < grid.t ? 1 : 0);
  if (shape.kind === "bars") {
    const across = width / columns;
    for (let x = 0; x < width; x++) {
      if (cutX[x]) continue;
      for (let y = shape.tops[Math.floor(x / across)]!; y < height; y++) if (!cutY[y]) out[y * width + x] = 255;
    }
    return out;
  }
  const lit = spare = lookCells(shape, spare);
  if (columns > width) {
    // Drawn larger and averaged down, for soft edges.
    const by = columns / width, down = rows / height, share = 255 / (by * down);
    // Only the rows the shape reaches hold anything.
    const reach = shape.kind === "fill" ? shape.reach.reduce((most, tall) => Math.max(most, tall), 0) : 0;
    const marks = shape.kind === "fill" ? [(rows - reach) >> 1, ((rows - reach) >> 1) + reach] : Array.from(shape.at);
    const top = Math.max(0, Math.floor(Math.min(...marks) / down)), bottom = Math.min(height - 1, Math.floor(Math.max(...marks) / down));
    for (let y = top; y <= bottom; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0;
        if (by === 2 && down === 2) {
          const upper = y * 2 * columns + x * 2, lower = upper + columns;
          sum = lit[upper]! + lit[upper + 1]! + lit[lower]! + lit[lower + 1]!;
        } else {
          for (let row = y * down; row < (y + 1) * down; row++) {
            const start = row * columns + x * by;
            for (let column = 0; column < by; column++) sum += lit[start + column]!;
          }
        }
        if (sum) out[y * width + x] = Math.round(sum * share);
      }
    }
    if (shape.kind === "trace" && shape.soft && top <= bottom) soften(out, width, height, shape.soft, top, bottom);
    if (shape.kind === "trace" && shape.under) underlay(out, shape);
    return out;
  }
  const across = width / columns, down = height / rows;
  for (let y = 0; y < height; y++) {
    if (cutY[y]) continue;
    const row = Math.floor(y / down) * columns;
    for (let x = 0; x < width; x++) if (!cutX[x] && lit[row + Math.floor(x / across)]) out[y * width + x] = 255;
  }
  return out;
}

const channels = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));
interface Ramp {
  key: string;
  /** The colour at each strength, as red, green and blue, and packed as one pixel. */
  parts: [Float32Array, Float32Array, Float32Array];
  bright: Float32Array;
  packed: Uint32Array;
}
let ramp: Ramp | undefined;
/**
 * The colour each strength stands for. Most looks run from the background to the colour. The
 * classic look reaches the colour halfway, where its body sits, and goes on to the line's colour.
 */
function rampOf(back: string, front: string, line?: string): Ramp {
  const key = `${back}|${front}|${line}`;
  if (ramp?.key === key) return ramp;
  const from = channels(back), to = channels(front), over = line ? channels(line) : to;
  const parts = [new Float32Array(256), new Float32Array(256), new Float32Array(256)] as Ramp["parts"];
  const bright = new Float32Array(256), bytes = new Uint8Array(1024);
  for (let strength = 0; strength < 256; strength++) {
    for (let channel = 0; channel < 3; channel++) {
      const value = !line
        ? from[channel]! + (to[channel]! - from[channel]!) * strength / 255
        : strength <= 127
        ? from[channel]! + (to[channel]! - from[channel]!) * strength / 127
        : to[channel]! + (over[channel]! - to[channel]!) * (strength - 127) / 128;
      parts[channel]![strength] = value;
      bytes[strength * 4 + channel] = Math.round(value);
    }
    bytes[strength * 4 + 3] = 255;
    bright[strength] = 0.299 * parts[0][strength]! + 0.587 * parts[1][strength]! + 0.114 * parts[2][strength]!;
  }
  return ramp = { key, parts, bright, packed: new Uint32Array(bytes.buffer) };
}
/**
 * The frame as RGBA bytes, in the colours the video will hold. Video keeps colour at half the
 * sharpness of brightness, so a thin line of the colour comes out paler than a wide bar of it.
 */
export function lookPixels(
  shape: LookShape,
  look: Pick<Look, "color" | "background">,
  into?: Uint8ClampedArray,
  cover?: Uint8ClampedArray,
): Uint8ClampedArray {
  const { width, height } = shape, strength = lookCoverage(shape, cover);
  const pixels = into?.length === width * height * 4 ? into : new Uint8ClampedArray(width * height * 4);
  const { parts: [reds, greens, blues], bright, packed } = rampOf(
    look.background,
    look.color,
    shape.kind === "trace" && shape.under ? lineColor(look.color) : undefined,
  );
  const whole = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  // Brightness follows every pixel; the colour itself follows blocks of four.
  let red = 0, green = 0, blue = 0;
  const put = (spot: number) => {
    const light = bright[strength[spot]!]!, to = spot * 4;
    pixels[to] = red + light;
    pixels[to + 1] = green + light;
    pixels[to + 2] = blue + light;
    pixels[to + 3] = 255;
  };
  // Video frames have even sides, so the blocks always fit.
  for (let y = 0; y + 1 < height; y += 2) {
    for (let x = 0; x + 1 < width; x += 2) {
      const at = y * width + x, below = at + width, first = strength[at]!;
      if (first === strength[at + 1] && first === strength[below] && first === strength[below + 1]) {
        whole[at] = whole[at + 1] = whole[below] = whole[below + 1] = packed[first]!;
        continue;
      }
      const shared = Math.round((first + strength[at + 1]! + strength[below]! + strength[below + 1]!) / 4);
      red = reds[shared]! - bright[shared]!;
      green = greens[shared]! - bright[shared]!;
      blue = blues[shared]! - bright[shared]!;
      put(at);
      put(at + 1);
      put(below);
      put(below + 1);
    }
  }
  return pixels;
}

const kept = new WeakMap<object, { image: ImageData; cover: Uint8ClampedArray }>();

/** Paints a frame on a canvas of the frame's own size, pixel for pixel. */
export function paintLook(context: CanvasRenderingContext2D, shape: LookShape, look: Pick<Look, "color" | "background">) {
  const { width, height } = shape;
  let hold = kept.get(context);
  if (hold?.image.width !== width || hold.image.height !== height) {
    kept.set(context, hold = { image: context.createImageData(width, height), cover: new Uint8ClampedArray(width * height) });
  }
  lookPixels(shape, look, hold.image.data, hold.cover);
  context.putImageData(hold.image, 0, 0);
}

let sample: Sound | undefined;
/** A short made-up tune, for showing a look with no file at hand: a beat, a chord and a shimmer. */
export function sampleSound(): { samples: Float32Array; rate: number } {
  if (sample) return sample;
  const rate = 16_000, samples = new Float32Array(rate * 3);
  for (let index = 0; index < samples.length; index++) {
    const time = index / rate, beat = Math.exp(-((time * 2) % 1) * 5), swell = 0.6 + 0.4 * Math.sin(2 * Math.PI * 0.5 * time);
    samples[index] = 0.5 * beat * Math.sin(2 * Math.PI * 82 * time) +
      0.14 * swell * (Math.sin(2 * Math.PI * 220 * time) + Math.sin(2 * Math.PI * 277 * time) + Math.sin(2 * Math.PI * 330 * time)) +
      0.07 * beat * Math.sin(2 * Math.PI * 1760 * time) +
      0.04 * (1 - beat) * Math.sin(2 * Math.PI * 3520 * time);
  }
  return sample = { samples, rate };
}

/** A frame of the made-up tune in this look. */
export function sampleShape(look: Look, time = 1.1): LookShape {
  const sound = sampleSound();
  return lookShape(sound.samples, sound.rate, time, look);
}
