<script setup lang="ts">
import { Clipboard } from "@ark-ui/vue/clipboard";
import { Check, Copy } from "lucide-vue-next";
defineProps<{ value: string; label: string }>();
</script>
<template>
  <Clipboard.Root class="share-link" :model-value="value">
    <Clipboard.Label class="sr-only">{{ label }}</Clipboard.Label>
    <Clipboard.Control class="share-link-row">
      <Clipboard.Input class="text-input mono" />
      <Clipboard.Trigger class="button">
        <Clipboard.Indicator>
          <Copy aria-hidden="true" />
          <template #copied><Check aria-hidden="true" /></template>
        </Clipboard.Indicator>
        <Clipboard.Context v-slot="clipboard">{{ clipboard.copied ? "Copied" : "Copy" }}</Clipboard.Context>
      </Clipboard.Trigger>
    </Clipboard.Control>
  </Clipboard.Root>
</template>
