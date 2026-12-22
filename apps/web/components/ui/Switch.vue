<script setup lang="ts">
import { Switch } from "@ark-ui/vue/switch";
const model = defineModel<boolean>({ required: true });
defineProps<{ disabled?: boolean }>();
</script>
<template>
  <Switch.Root v-model:checked="model" class="switch" :disabled="disabled">
    <Switch.Control class="switch-control"><Switch.Thumb class="switch-thumb" /></Switch.Control>
    <Switch.Label class="switch-label"><slot /></Switch.Label>
    <Switch.HiddenInput />
  </Switch.Root>
</template>
