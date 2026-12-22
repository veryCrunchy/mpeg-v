<script setup lang="ts">
import { videoSizes } from "~/utils/core/audioVideo";
import { type Look, paintLook, sampleShape } from "~/utils/lookPreview";
/**
 * One frame of a made-up tune in a look, drawn by the same code that shows
 * the look beside a real file, at the size the video will have.
 */
const props = defineProps<{ look: Look; label?: string }>();
const canvas = useTemplateRef<HTMLCanvasElement>("canvas");
const size = computed(() => videoSizes[props.look.size]);
function draw() {
  const context = canvas.value?.getContext("2d");
  if (context) paintLook(context, sampleShape(props.look), props.look);
}
onMounted(draw);
// After the canvas has its new size: resizing a canvas clears it.
watch(() => [props.look.visualization, props.look.color, props.look.background, props.look.size, props.look.fps], draw, { flush: "post" });
</script>
<template>
  <canvas ref="canvas" class="look-sample" role="img" :aria-label="label ?? 'Preview'" :width="size[0]" :height="size[1]" :style="{ background: look.background }" />
</template>
