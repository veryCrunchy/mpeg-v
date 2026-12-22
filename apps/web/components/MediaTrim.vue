<script setup lang="ts">
import { Pause, Play } from "lucide-vue-next";
import { videoSizes, type AudioVideoSettings } from "~/utils/core/audioVideo";
import { peaks, quietCopy, type Sound } from "~/utils/audioPeek";
import { lookShape, paintLook } from "~/utils/lookPreview";

const props = defineProps<{
  file: File;
  /** Pick one moment instead of a stretch. */
  frame?: boolean;
  /** Show what the waveform video will look like with these settings. */
  look?: AudioVideoSettings;
  disabled?: boolean;
}>();
const start = defineModel<number>("start", { required: true });
/** 0 keeps everything up to the end. */
const duration = defineModel<number>("duration", { required: true });

type Edge = "start" | "end";
type Grip = Edge | "head";

const pictured = /\.(mp4|webm|mov|mkv|avi|m4v)$/i.test(props.file.name) || props.file.type.startsWith("video/");
const url = URL.createObjectURL(props.file);
const player = ref<HTMLMediaElement>(), strip = ref<HTMLCanvasElement>(), preview = ref<HTMLCanvasElement>();
const control = ref<HTMLElement>(), track = ref<HTMLElement>(), head = ref<HTMLElement>();
const length = ref(0), time = ref(0), playing = ref(false), playable = ref(true);
const sound = shallowRef<Sound>();
const silence = new Float32Array(1);
let request = 0, gone = false, drawn = "";
// A seek asked for while the player is still busy with the last one.
let waiting: number | undefined;
// The playhead was put after the kept stretch on purpose, so playing on from there is allowed.
let past = false;
let held: { grip: Grip; pointer: number; offset: number; from: number; handle: boolean; moved: boolean } | undefined;
let tapped: { edge: Edge; stamp: number } | undefined;
let speaker: AudioContext | undefined, heard = 0;

const tenth = (value: number) => Math.round(value * 10) / 10;
const within = (value: number, low: number, high: number) => Math.min(Math.max(low, value), Math.max(low, high));
const from = computed(() => Math.min(start.value, length.value));
const end = computed(() => duration.value > 0 ? Math.min(length.value, start.value + duration.value) : length.value);
const clock = (seconds: number) => {
  const whole = Math.max(0, seconds);
  return `${Math.floor(whole / 60)}:${(whole % 60).toFixed(1).padStart(4, "0")}`;
};
const share = (seconds: number) => length.value ? within(seconds / length.value, 0, 1) : 0;
const lookSize = computed(() => props.look ? videoSizes[props.look.size] : undefined);
const edges = computed(() =>
  props.frame
    ? [{ name: "start" as Edge, label: "Frame time", at: from.value, low: 0, high: length.value }]
    : [
      { name: "start" as Edge, label: "Start", at: from.value, low: 0, high: Math.max(0, end.value - 0.1) },
      { name: "end" as Edge, label: "End", at: end.value, low: Math.min(length.value, from.value + 0.1), high: length.value },
    ]
);

/** Moves the playhead. The readout and the look follow at once; the player catches up when it can. */
function seek(to: number) {
  const element = player.value;
  if (!element) return;
  const at = within(to, 0, length.value - 0.01);
  time.value = at;
  past = !props.frame && at >= end.value;
  if (element.seeking) waiting = at;
  else element.currentTime = at;
  repaint();
}
function sought() {
  const element = player.value;
  if (element && waiting !== undefined) {
    const next = waiting;
    waiting = undefined;
    element.currentTime = next;
  }
  repaint();
}
function toggle() {
  const element = player.value;
  if (!element) return;
  if (!element.paused) return element.pause();
  // Outside the kept stretch, or at its end, there is nothing to play: begin at its start.
  if (!props.frame && (time.value < from.value - 0.01 || time.value >= end.value - 0.05)) seek(from.value);
  void element.play().catch(() => {});
}
function ready() {
  const element = player.value!;
  length.value = Number.isFinite(element.duration) ? element.duration : 0;
  if (!length.value) playable.value = false;
  else if (start.value >= length.value) start.value = 0;
  seek(start.value);
}

/** A short burst of the sound under the playhead, so a paused scrub can be heard. */
function blip() {
  const copy = sound.value, stamp = performance.now();
  if (!copy || !player.value?.paused || stamp - heard < 70) return;
  heard = stamp;
  try {
    speaker ??= new AudioContext();
    const first = Math.floor(time.value * copy.rate);
    const count = Math.min(Math.round(copy.rate * 0.09), copy.samples.length - first);
    if (count < 32) return;
    const burst = speaker.createBuffer(1, count, copy.rate), data = burst.getChannelData(0);
    // Faded at both ends, or every burst would click.
    const fade = Math.round(copy.rate * 0.012);
    for (let index = 0; index < count; index++) {
      data[index] = copy.samples[first + index]! * Math.min(1, index / fade, (count - 1 - index) / fade);
    }
    const source = speaker.createBufferSource();
    source.buffer = burst;
    source.connect(speaker.destination);
    source.start();
  } catch { /* Scrubbing stays silent where the browser will not play this. */ }
}

/** Moves one edge of the kept stretch, never past the other. */
function setEdge(edge: Edge, to: number) {
  if (props.frame) {
    start.value = tenth(within(to, 0, length.value));
    return seek(start.value);
  }
  if (edge === "start") {
    const stop = end.value;
    start.value = Math.max(0, tenth(within(to, 0, stop - 0.1)));
    if (duration.value > 0) duration.value = tenth(stop - start.value);
  } else {
    const stop = within(to, from.value + 0.1, length.value);
    duration.value = stop >= length.value - 0.05 ? 0 : tenth(stop - from.value);
  }
  // Show the edge being moved, so the cut can be placed by eye and ear.
  if (player.value?.paused) seek(edge === "start" ? start.value : end.value);
}

const secondsAt = (x: number) => {
  const box = track.value!.getBoundingClientRect();
  return box.width ? (x - box.left) / box.width * length.value : 0;
};
function press(event: PointerEvent) {
  if (event.button !== 0 || !length.value || held) return;
  const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-edge]");
  // With one handle, the whole strip moves it. Otherwise the strip is for the playhead only.
  const grip: Grip = props.frame ? "start" : (handle?.dataset.edge as Edge | undefined) ?? "head";
  if (grip !== "head" && props.disabled) return;
  event.preventDefault();
  const at = secondsAt(event.clientX);
  const value = grip === "end" ? end.value : from.value;
  held = { grip, pointer: event.pointerId, offset: handle ? at - value : 0, from: event.clientX, handle: !!handle, moved: false };
  control.value!.setPointerCapture(event.pointerId);
  (handle ?? (grip === "head" ? head.value : control.value!.querySelector<HTMLElement>("[data-edge]")))
    ?.focus({ preventScroll: true });
  if (!handle) drag(event);
}
function drag(event: PointerEvent) {
  if (!held || event.pointerId !== held.pointer) return;
  if (Math.abs(event.clientX - held.from) > 3) held.moved = true;
  const at = secondsAt(event.clientX) - held.offset;
  if (held.grip !== "head") {
    // A press on a handle only becomes a move once the pointer has travelled.
    if (!held.handle || held.moved) setEdge(held.grip, at);
    return;
  }
  seek(at);
  blip();
}
function release(event: PointerEvent) {
  if (!held || event.pointerId !== held.pointer) return;
  const { grip, handle, moved } = held;
  held = undefined;
  if (grip === "head" || !handle || moved || event.type !== "pointerup") return void (tapped = undefined);
  // Two presses in a row on a handle put that edge back at the end of the file it started from.
  if (tapped?.edge === grip && event.timeStamp - tapped.stamp < 400) {
    tapped = undefined;
    if (grip === "end") {
      duration.value = 0;
      if (player.value?.paused) seek(length.value);
    } else setEdge("start", 0);
  } else tapped = { edge: grip, stamp: event.timeStamp };
}
function keys(event: KeyboardEvent, grip: Grip) {
  if (grip !== "head" && props.disabled) return;
  const small = event.shiftKey ? 1 : 0.1;
  const steps: Record<string, number> = { ArrowRight: small, ArrowUp: small, ArrowLeft: -small, ArrowDown: -small, PageUp: 1, PageDown: -1 };
  const step = steps[event.key];
  if (grip === "head") {
    if (event.key === " ") toggle();
    else if (event.key === "Home") seek(props.frame ? 0 : from.value);
    else if (event.key === "End") seek(props.frame ? length.value : end.value);
    else if (step) {
      seek(time.value + step);
      blip();
    } else return;
  } else if (event.key === "Home") setEdge(grip, 0);
  else if (event.key === "End") setEdge(grip, length.value);
  else if (step) setEdge(grip, (grip === "end" ? end.value : from.value) + step);
  else return;
  event.preventDefault();
}

function tick() {
  request = 0;
  const element = player.value;
  if (element && !element.seeking && waiting === undefined) {
    const now = element.currentTime;
    if (now < end.value) past = false;
    // Playback stops where the kept stretch ends, unless the playhead was put beyond it.
    if (!props.frame && !element.paused && !past && now >= end.value) {
      element.pause();
      seek(end.value);
    } else time.value = now;
  }
  drawLook();
  if (playing.value && !gone) request = requestAnimationFrame(tick);
}
const repaint = () => {
  if (!request && !gone) request = requestAnimationFrame(tick);
};

/** One frame of the waveform video, drawn the way the converter will draw it. */
function drawLook() {
  const target = preview.value, look = props.look;
  if (!target || !look) return;
  const copy = sound.value;
  // The video changes far less often than the screen refreshes.
  const frame = Math.floor((time.value - from.value) * look.fps + 1e-6);
  const mark = [look.visualization, look.size, look.fps, look.color, look.background, from.value, frame, !!copy].join();
  if (mark === drawn) return;
  drawn = mark;
  paintLook(
    target.getContext("2d")!,
    lookShape(copy?.samples ?? silence, copy?.rate ?? 16_000, time.value, look, from.value),
    look,
  );
}
/** The whole sound as a strip behind the range, brighter where it is kept. */
function drawStrip() {
  const target = strip.value, copy = sound.value;
  if (!target || !copy || !length.value) return;
  const dense = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(target.clientWidth * dense), height = Math.round(target.clientHeight * dense);
  if (!width || !height) return;
  target.width = width;
  target.height = height;
  const paint = target.getContext("2d")!, bars = Math.floor(width / (2 * dense));
  const levels = peaks(copy.samples, bars), top = Math.max(0.05, ...levels);
  const style = getComputedStyle(target);
  for (const [index, level] of levels.entries()) {
    const second = (index + 0.5) / bars * length.value;
    const kept = props.frame || (second >= start.value && second <= end.value);
    paint.fillStyle = style.getPropertyValue(kept ? "--cream" : "--dim") || "#888";
    const tall = Math.max(dense, level / top * height);
    paint.fillRect(index * 2 * dense, (height - tall) / 2, dense, tall);
  }
}
watch([sound, start, end, length, () => props.frame], () => void nextTick(drawStrip));
watch(() => props.look, repaint, { deep: true });
watch(playing, repaint);
// Typed times move the player too.
watch(start, (value) => {
  if (player.value?.paused && Math.abs(time.value - value) > 0.05) seek(value);
  repaint();
});

let observer: ResizeObserver | undefined;
onMounted(() => {
  observer = new ResizeObserver(drawStrip);
  watch(strip, (element) => {
    observer!.disconnect();
    if (element) observer!.observe(element);
  }, { immediate: true });
  quietCopy(props.file).then((copy) => {
    if (gone) return;
    sound.value = copy;
    repaint();
  }).catch(() => { /* No strip or look preview for sound this browser cannot decode. */ });
  repaint();
});
onBeforeUnmount(() => {
  gone = true;
  cancelAnimationFrame(request);
  observer?.disconnect();
  player.value?.pause();
  void speaker?.close();
  URL.revokeObjectURL(url);
});
</script>
<template>
  <div class="trim">
    <div v-if="playable" class="trim-screen" :class="{ 'trim-sound': !pictured }">
      <component
        :is="pictured ? 'video' : 'audio'"
        ref="player"
        :src="url"
        preload="metadata"
        playsinline
        @loadedmetadata="ready"
        @play="playing = true"
        @pause="playing = false"
        @seeked="sought"
        @error="playable = false"
      />
      <canvas
        v-if="lookSize"
        ref="preview"
        class="trim-look"
        role="img"
        aria-label="Preview of the video"
        :width="lookSize[0]"
        :height="lookSize[1]"
      />
    </div>
    <p v-if="!playable" class="message">No preview for this format. Set the times on the right.</p>
    <template v-else>
      <div class="trim-bar">
        <button class="icon-button" type="button" :aria-label="playing ? 'Pause' : 'Play'" :disabled="!length" @click="toggle">
          <component :is="playing ? Pause : Play" aria-hidden="true" />
        </button>
        <span class="trim-time">{{ clock(time) }} / {{ clock(length) }}</span>
        <span v-if="length && !frame" class="trim-kept">Keeps {{ clock(end - from) }}</span>
        <span v-else-if="length" class="trim-kept">Frame at {{ clock(start) }}</span>
      </div>
      <div
        v-if="length"
        ref="control"
        class="trim-control"
        :class="{ 'trim-frame': frame, 'trim-locked': disabled }"
        @pointerdown="press"
        @pointermove="drag"
        @pointerup="release"
        @pointercancel="release"
        @lostpointercapture="release"
      >
        <div ref="track" class="trim-track">
          <canvas ref="strip" class="trim-peaks" aria-hidden="true" />
          <span
            v-if="!frame"
            class="trim-kept-range"
            :style="{ left: `${share(from) * 100}%`, right: `${(1 - share(end)) * 100}%` }"
          />
        </div>
        <span
          ref="head"
          class="trim-head"
          role="slider"
          tabindex="0"
          aria-label="Playhead"
          aria-orientation="horizontal"
          aria-valuemin="0"
          :aria-valuemax="tenth(length)"
          :aria-valuenow="tenth(time)"
          :aria-valuetext="clock(time)"
          :style="{ '--at': share(time) }"
          @keydown="keys($event, 'head')"
        />
        <span
          v-for="edge in edges"
          :key="edge.name"
          class="trim-thumb"
          :class="`trim-${edge.name}`"
          :data-edge="edge.name"
          role="slider"
          :tabindex="disabled ? -1 : 0"
          :aria-label="edge.label"
          :aria-disabled="disabled || undefined"
          aria-orientation="horizontal"
          :aria-valuemin="tenth(edge.low)"
          :aria-valuemax="tenth(edge.high)"
          :aria-valuenow="tenth(edge.at)"
          :aria-valuetext="clock(edge.at)"
          :style="{ '--at': share(edge.at) }"
          @keydown="keys($event, edge.name)"
        />
      </div>
    </template>
  </div>
</template>
