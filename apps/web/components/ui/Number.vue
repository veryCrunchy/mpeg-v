<script setup lang="ts">
import { NumberInput } from "@ark-ui/vue/number-input";
import { ChevronDown, ChevronUp } from "lucide-vue-next";
const model = defineModel<number>({ required: true });
defineProps<{
  label: string;
  min?: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
}>();
</script>
<template>
  <NumberInput.Root
    class="number"
    :model-value="String(model)"
    :min="min ?? 0"
    :step="step ?? 1"
    :disabled="disabled"
    :format-options="{ maximumFractionDigits: 2, useGrouping: false }"
    @value-change="model = Number.isFinite($event.valueAsNumber) ? $event.valueAsNumber : 0"
  >
    <NumberInput.Control class="number-control">
      <NumberInput.Input class="number-input" :aria-label="label" />
      <span v-if="unit" class="number-unit" aria-hidden="true">{{ unit }}</span>
      <span class="number-steps">
        <NumberInput.IncrementTrigger><ChevronUp aria-hidden="true" /></NumberInput.IncrementTrigger>
        <NumberInput.DecrementTrigger><ChevronDown aria-hidden="true" /></NumberInput.DecrementTrigger>
      </span>
    </NumberInput.Control>
  </NumberInput.Root>
</template>
