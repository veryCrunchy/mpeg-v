<script setup lang="ts">
import { opening } from "~/utils/textView";

/** Shows the start of a text file, for reading and copying from. */
const props = defineProps<{ blob: Blob; name: string }>();
const shown = shallowRef<{ text: string; whole: boolean }>();
watch(
  () => props.blob,
  async (blob) => {
    const read = await opening(blob).catch(() => undefined);
    // The last one asked for wins. What was shown stays until it is ready, so the page does not jump.
    if (props.blob === blob) shown.value = read;
  },
  { immediate: true },
);
</script>
<template>
  <UiTextPane v-if="shown" class="text-preview" :model-value="shown.text" :label="`Contents of ${name}`" readonly>
    <span v-if="!shown.whole" class="text-pane-note">This is the start of it. The download has all of it.</span>
  </UiTextPane>
</template>
