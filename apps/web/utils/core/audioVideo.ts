export const visualizationStyles = ["wave", "filled", "dots", "bars", "classic"] as const;
export const videoSizes = {
  compact: [500, 100],
  standard: [500, 200],
  wide: [960, 360],
} as const;
export interface AudioVideoSettings {
  visualization: typeof visualizationStyles[number];
  color: string;
  background: string;
  size: keyof typeof videoSizes;
  fps: 15 | 24 | 30;
  bitrate: 64 | 128 | 192 | 256;
}
export type AudioVideoPatch = {
  [K in keyof AudioVideoSettings]?: AudioVideoSettings[K] | null;
};
export type PreferenceScope = "user" | "guild";
export interface PreferenceRecord {
  values: Partial<AudioVideoSettings>;
  revision: string | null;
}
export const defaultAudioVideo: Readonly<AudioVideoSettings> = Object.freeze({
  visualization: "wave",
  color: "#ff893a",
  background: "#101313",
  size: "compact",
  fps: 15,
  bitrate: 128,
});
export function validateAudioVideoPatch(
  value: unknown,
  allowNull = true,
): AudioVideoPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid audio-to-video settings.");
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!Object.hasOwn(defaultAudioVideo, key)) {
      throw new Error("Unknown audio-to-video setting.");
    }
    if (item === null && allowNull) {
      result[key] = null;
      continue;
    }
    if (key === "color" || key === "background") {
      if (typeof item !== "string" || !/^#?[a-f\d]{6}$/i.test(item)) {
        throw new Error("Use a six-digit hex color, such as #ff893a.");
      }
      result[key] = `#${item.replace(/^#/, "").toLowerCase()}`;
    } else {
      const choices: Record<string, readonly unknown[]> = {
        visualization: visualizationStyles,
        size: Object.keys(videoSizes),
        fps: [15, 24, 30],
        bitrate: [64, 128, 192, 256],
      };
      if (!choices[key]?.includes(item)) {
        throw new Error(`Choose a supported ${key} setting.`);
      }
      result[key] = item;
    }
  }
  return result as AudioVideoPatch;
}
export function mergeAudioVideoPatch(
  current: Partial<AudioVideoSettings>,
  patch: AudioVideoPatch,
): Partial<AudioVideoSettings> {
  const next = { ...current };
  for (const [key, value] of Object.entries(validateAudioVideoPatch(patch))) {
    if (value === null) delete next[key as keyof AudioVideoSettings];
    else Object.assign(next, { [key]: value });
  }
  return next;
}
export function resolveAudioVideo(
  ...layers: (Partial<AudioVideoSettings> | undefined)[]
): AudioVideoSettings {
  return Object.assign(
    {},
    defaultAudioVideo,
    ...layers.map((layer) => validateAudioVideoPatch(layer ?? {}, false)),
  );
}
export function validDiscordId(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value);
}
/** BT.601 video-range Y, Cb and Cr of a validated #rrggbb colour. */
function videoColor(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((index) =>
    parseInt(hex.slice(index, index + 2), 16) / 255
  ) as [number, number, number];
  return [
    16 + 65.481 * r + 128.553 * g + 24.966 * b,
    128 - 37.797 * r - 74.203 * g + 112 * b,
    128 + 112 * r - 93.786 * g - 18.214 * b,
  ];
}
/**
 * The colour of the line on the classic look, worked out from the main colour:
 * the same shade a little further round the colour wheel, as green sat beside
 * orange on the first MPEG-V videos, and brighter. A grey has no hue to turn,
 * so its line is only lighter or darker.
 */
export function lineColor(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((index) =>
    parseInt(hex.slice(index, index + 2), 16) / 255
  ) as [number, number, number];
  const most = Math.max(r, g, b), least = Math.min(r, g, b);
  const spread = most - least;
  let light = (most + least) / 2;
  const depth = spread ? spread / (1 - Math.abs(2 * light - 1)) : 0;
  let hue = 0;
  if (depth < 0.1) light += light > 0.5 ? -0.3 : 0.3;
  else {
    const turn = most === r
      ? (g - b) / spread
      : most === g
      ? 2 + (b - r) / spread
      : 4 + (r - g) / spread;
    hue = (turn * 60 + 64 + 360) % 360;
    // A thin line keeps little of its colour in a video, so it is also brighter.
    light += (1 - light) * 0.3;
  }
  const reach = depth * Math.min(light, 1 - light);
  return "#" + [0, 8, 4].map((offset) => {
    const step = (offset + hue / 30) % 12;
    const value = light -
      reach * Math.max(-1, Math.min(step - 3, 9 - step, 1));
    return Math.round(value * 255).toString(16).padStart(2, "0");
  }).join("");
}
/**
 * Every interpolated value is validated; no caller can supply raw FFmpeg expressions.
 * The picture follows a level-normalised copy of the sound so quiet files still fill
 * the frame. The audio that is encoded is mapped separately and stays untouched.
 * Each look is drawn as a grey mask and tinted once at the end, which keeps the
 * work per frame small enough for the in-browser encoder. Only filters that
 * draw the same on every FFmpeg from 5 onwards are used.
 */
export function visualizationFilter(
  value: Partial<AudioVideoSettings> = {},
): string {
  const settings = resolveAudioVideo(value);
  const [width, height] = videoSizes[settings.size];
  const { fps, visualization } = settings;
  // A slow pass sets the overall level, a quick one lifts the softer moments.
  const level =
    "dynaudnorm=f=500:g=11:p=0.9:m=40:b=1,dynaudnorm=f=100:g=3:p=0.9:m=8:b=1";
  // Square cells for the two blocky looks; every size divides evenly.
  const cell = settings.size === "wide" ? 12 : 10;
  const columns = width / cell;
  // The grid is drawn in video black, which is not quite zero in a grey mask.
  const solid = "lut=y='255*gt(val,127)'";
  let mask: string;
  if (visualization === "bars") {
    // FFmpeg 5 cannot raise the floor of the log scale, so the full 120 dB is
    // drawn at twice the height and only the 60 dB below -8 dB are kept.
    const top = Math.round(height * 2 * 8 / 120);
    mask =
      `aresample=16000,${level},showfreqs=s=${columns}x${height * 2}:mode=bar:ascale=log:fscale=log:win_size=512:rate=${fps}:averaging=2:colors=white,extractplanes=r,crop=${columns}:${height}:0:${top},scale=${width}:${height}:flags=neighbor,drawgrid=x=-1:y=-2:w=${cell}:h=${height + 2}:t=2:c=black,${solid}`;
  } else if (visualization === "dots") {
    // One sample per column across roughly 20 ms keeps the trace a readable
    // line at every frame rate instead of a scatter.
    const step = Math.round(45 / fps), rate = columns * fps * step;
    mask =
      `lowpass=f=${Math.round(rate / 6)},aresample=${rate},${level},showwaves=s=${columns}x${height / cell}:mode=p2p:n=1:draw=full:colors=white,format=gray,framestep=${step},scale=${width}:${height}:flags=neighbor,drawgrid=x=-1:y=-1:w=${cell}:h=${cell}:t=2:c=black,${solid}`;
  } else {
    // Drawn at twice the size and scaled down for smooth edges. The line is
    // then widened; the filled shapes are already solid.
    const sound = `lowpass=f=${40 * fps},aresample=${width * 2 * fps},${level}`;
    const drawn = (mode: string) =>
      `showwaves=s=${width * 2}x${height * 2}:mode=${mode}:n=1:draw=full:colors=white,format=gray,scale=${width}:${height}:flags=area`;
    const line = `${drawn("p2p")},gblur=sigma=1:steps=1,lut=y='min(255,val*4.5)'`;
    mask = visualization === "wave"
      ? `${sound},${line}`
      : visualization === "filled"
      ? `${sound},${drawn("cline")}`
      // The wave filled in from the middle at half strength, with the line
      // over it at full: the lower half of the mask is the body, the upper the line.
      : `${sound},asplit[body][edge];[body]${
        drawn("line")
      },lut=y='val*0.5'[under];[edge]${line}[over];[under][over]blend=all_mode=lighten`;
  }
  const from = videoColor(settings.background), to = videoColor(settings.color);
  const over = videoColor(lineColor(settings.color));
  const [y, u, v] = from.map((start, index) => {
    const main = to[index]!;
    return visualization === "classic"
      ? `'if(lte(val,127),${start.toFixed(2)}+val*(${
        ((main - start) / 127).toFixed(5)
      }),${main.toFixed(2)}+(val-127)*(${
        ((over[index]! - main) / 128).toFixed(5)
      }))'`
      : `'${start.toFixed(2)}+val*(${((main - start) / 255).toFixed(5)})'`;
  });
  const half = `scale=${width / 2}:${height / 2}:flags=area`;
  return `[0:a:0]aformat=channel_layouts=mono,${mask},split[luma][chroma];[chroma]${half},split[cb][cr];[luma][cb][cr]mergeplanes=0x001020:yuv420p,lutyuv=y=${y}:u=${u}:v=${v}[v]`;
}
