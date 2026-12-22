<script setup lang="ts" generic="T extends string | number | boolean">
import type { Component } from "vue";
import { SegmentGroup } from "@ark-ui/vue/segment-group";
const model = defineModel<T>({ required: true });
const props = defineProps<{
  options: readonly (readonly [T, string])[];
  label: string;
  disabled?: boolean;
  /** Choices that cannot be picked right now. */
  off?: readonly T[];
  /** An icon per choice, keyed by its value as text. With icons, the text is kept for screen readers and as a tooltip. */
  icons?: Record<string, Component>;
}>();
// The control works with strings; options keep their own type.
const pick = (value: string | null) => {
  const found = props.options.find(([item]) => String(item) === value);
  if (found) model.value = found[0];
};
</script>
<template>
  <SegmentGroup.Root
    class="segment"
    :class="{ 'segment-icons': icons }"
    :model-value="String(model)"
    :disabled="disabled"
    :aria-label="label"
    @update:model-value="pick"
  >
    <SegmentGroup.Indicator class="segment-indicator" />
    <SegmentGroup.Item
      v-for="[value, text] in options"
      :key="String(value)"
      class="segment-item"
      :value="String(value)"
      :disabled="off?.includes(value)"
      :title="icons ? text : undefined"
    >
      <component :is="icons[String(value)]" v-if="icons?.[String(value)]" aria-hidden="true" />
      <SegmentGroup.ItemText :class="{ 'sr-only': icons }">{{ text }}</SegmentGroup.ItemText>
      <SegmentGroup.ItemControl />
      <SegmentGroup.ItemHiddenInput />
    </SegmentGroup.Item>
  </SegmentGroup.Root>
</template>
