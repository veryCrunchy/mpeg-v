<script setup lang="ts">
import { Slider } from "@ark-ui/vue/slider";
const model = defineModel<number>({ required: true });
const props = defineProps<{
  label: string;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  /** Shown in place of the number, for example a time. */
  text?: string;
  /** The value a double-click goes back to. Left out, double-clicking does nothing. */
  reset?: number;
}>();
// Fires once when a drag or key press is done, for work too heavy to do on every step.
const emit = defineEmits<{ end: [] }>();
function restore() {
  if (props.reset === undefined || props.disabled || model.value === props.reset) return;
  model.value = props.reset;
  emit("end");
}
// Where the resting value sits on the track, as a small mark.
const mark = computed(() =>
  props.reset === undefined || props.reset <= props.min || props.reset >= props.max
    ? undefined
    : `${(props.reset - props.min) / (props.max - props.min) * 100}%`
);
</script>
<template>
  <Slider.Root
    class="slider"
    :model-value="[model]"
    :min="min"
    :max="max"
    :step="step ?? 1"
    :disabled="disabled"
    :aria-label="[label]"
    @update:model-value="model = $event[0] ?? model"
    :title="reset === undefined ? undefined : 'Double-click to reset'"
    @value-change-end="emit('end')"
    @dblclick="restore"
  >
    <Slider.Control class="slider-control">
      <Slider.Track class="slider-track"><Slider.Range class="slider-range" /></Slider.Track>
      <span v-if="mark" class="slider-mark" :style="{ left: mark }" aria-hidden="true" />
      <Slider.Thumb class="slider-thumb" :index="0"><Slider.HiddenInput /></Slider.Thumb>
    </Slider.Control>
    <output class="slider-value">{{ text ?? `${model}${unit ?? ""}` }}</output>
  </Slider.Root>
</template>
