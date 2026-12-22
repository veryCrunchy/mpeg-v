<script setup lang="ts">
import { ColorPicker, parseColor } from "@ark-ui/vue/color-picker";
const model = defineModel<string>({ required: true });
defineProps<{ label: string; swatches: string[]; disabled?: boolean }>();
const colour = computed(() => {
  try {
    return parseColor(model.value);
  } catch {
    return parseColor("#000000");
  }
});
</script>
<template>
  <ColorPicker.Root
    class="colour"
    :model-value="colour"
    :disabled="disabled"
    format="rgba"
    :positioning="{ placement: 'bottom-start', gutter: 6 }"
    @value-change="model = $event.value.toString('hex').slice(0, 7).toLowerCase()"
  >
    <ColorPicker.Control class="colour-control">
      <ColorPicker.Trigger class="colour-trigger" :aria-label="label">
        <ColorPicker.ValueSwatch class="colour-swatch" />
      </ColorPicker.Trigger>
      <ColorPicker.ChannelInput class="colour-hex" channel="hex" :aria-label="`${label} hex value`" />
    </ColorPicker.Control>
    <Teleport to="body">
      <ColorPicker.Positioner>
        <ColorPicker.Content class="popup colour-popup">
          <ColorPicker.Area class="colour-area">
            <ColorPicker.AreaBackground class="colour-area-bg" />
            <ColorPicker.AreaThumb class="colour-thumb" />
          </ColorPicker.Area>
          <ColorPicker.ChannelSlider class="colour-hue" channel="hue">
            <ColorPicker.ChannelSliderTrack class="colour-hue-track" />
            <ColorPicker.ChannelSliderThumb class="colour-thumb" />
          </ColorPicker.ChannelSlider>
          <ColorPicker.SwatchGroup class="colour-presets">
            <ColorPicker.SwatchTrigger v-for="value in swatches" :key="value" :value="value" :aria-label="value">
              <ColorPicker.Swatch class="colour-swatch" :value="value" />
            </ColorPicker.SwatchTrigger>
          </ColorPicker.SwatchGroup>
        </ColorPicker.Content>
      </ColorPicker.Positioner>
    </Teleport>
    <ColorPicker.HiddenInput />
  </ColorPicker.Root>
</template>
