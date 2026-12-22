<script setup lang="ts">
import { initials } from "~/utils/together/model";
import type { TogetherPerson } from "~/utils/together/protocol";
const props = defineProps<{ person: TogetherPerson }>();
// A picture that fails to load, or is not allowed to, falls back to initials.
const broken = ref(false);
watch(() => props.person.avatar, () => (broken.value = false));
</script>
<template>
  <span class="together-face" :style="{ '--colour': person.color }" :title="person.name">
    <img
      v-if="person.avatar && !broken"
      :src="person.avatar"
      alt=""
      width="24"
      height="24"
      referrerpolicy="no-referrer"
      @error="broken = true"
    />
    <template v-else>{{ initials(person.name) }}</template>
  </span>
</template>
