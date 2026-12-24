<script setup lang="ts">
defineProps<{ label: string; question: string; yes?: string; busy?: boolean }>();
const emit = defineEmits<{ confirm: [] }>();
const asking = ref(false);
</script>
<template>
  <span class="confirm">
    <button v-if="!asking" type="button" class="button" :disabled="busy" @click="asking = true">{{ label }}</button>
    <template v-else>
      <span role="status">{{ question }}</span>
      <button type="button" class="button button-danger" :disabled="busy" @click="asking = false; emit('confirm')">{{ yes ?? "Yes" }}</button>
      <button type="button" class="button button-quiet" @click="asking = false">Cancel</button>
    </template>
  </span>
</template>
