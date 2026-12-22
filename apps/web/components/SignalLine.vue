<script setup lang="ts">
import { startSignalLine } from "~/utils/signalLine";
const frame = ref<HTMLElement>(), canvas = ref<HTMLCanvasElement>();
const live = ref(false);
let stop: (() => void) | undefined, gone = false;
onMounted(async () => {
  // The still image stays for people who ask for less motion.
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  try {
    const end = await startSignalLine(frame.value!, canvas.value!, "/signal.svg");
    if (gone) return end();
    stop = end;
    live.value = true;
  } catch {
    // The still image is already showing.
  }
});
onBeforeUnmount(() => {
  gone = true;
  stop?.();
});
</script>
<template>
  <div ref="frame" class="signal" :class="{ live }">
    <img src="/signal.svg" width="1500" height="384" alt="" />
    <canvas ref="canvas" aria-hidden="true" />
  </div>
</template>
