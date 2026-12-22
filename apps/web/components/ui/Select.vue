<script setup lang="ts" generic="T extends string | number | boolean">
import { Select, createListCollection } from "@ark-ui/vue/select";
import { Check, ChevronsUpDown } from "lucide-vue-next";
const model = defineModel<T>({ required: true });
const props = defineProps<{
  options: readonly (readonly [T, string])[];
  label: string;
  disabled?: boolean;
  /** Choices that cannot be picked right now. */
  off?: readonly T[];
}>();
const collection = computed(() =>
  createListCollection({
    items: props.options.map(([value, label]) => ({
      value: String(value),
      label,
      disabled: Boolean(props.off?.includes(value)),
    })),
  }),
);
const pick = (values: string[]) => {
  const found = props.options.find(([item]) => String(item) === values[0]);
  if (found) model.value = found[0];
};
</script>
<template>
  <Select.Root
    class="select"
    :collection="collection"
    :model-value="[String(model)]"
    :disabled="disabled"
    :positioning="{ sameWidth: true, gutter: 4 }"
    @update:model-value="pick"
  >
    <Select.Control>
      <Select.Trigger class="select-trigger" :aria-label="label">
        <Select.ValueText />
        <ChevronsUpDown aria-hidden="true" />
      </Select.Trigger>
    </Select.Control>
    <Teleport to="body">
      <Select.Positioner>
        <Select.Content class="popup">
          <Select.Item
            v-for="item in collection.items"
            :key="item.value"
            class="popup-item"
            :item="item"
          >
            <Select.ItemText>{{ item.label }}</Select.ItemText>
            <Select.ItemIndicator><Check aria-hidden="true" /></Select.ItemIndicator>
          </Select.Item>
        </Select.Content>
      </Select.Positioner>
    </Teleport>
    <Select.HiddenSelect />
  </Select.Root>
</template>
