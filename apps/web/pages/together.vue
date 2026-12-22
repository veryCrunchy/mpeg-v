<script setup lang="ts">
useHead({ title: "MPEG-V | Together" });
const route = useRoute();
// Discord opens an Activity with its own launch query; `frame_id` is always part of it.
const inDiscord = computed(() => Boolean(route.query.frame_id));
// A room by name works only where the server allows it, for trying this without Discord.
const named = computed(() => typeof route.query.room === "string" ? route.query.room : "");
const guestTicket = useGuestTicket();
// A kept room that the server opened again from its last save is mounted afresh.
const opening = ref(0);
</script>
<template>
  <main id="main" class="together-page">
    <ClientOnly>
      <TogetherActivity v-if="inDiscord" />
      <TogetherRoom
        v-else-if="named"
        :key="opening"
        :ticket="guestTicket"
        :reopened="opening > 0"
        @reset="opening++"
      />
      <p v-else class="together together-wait">Open this from a Discord call.</p>
      <template #fallback><p class="together together-wait" role="status">Loading…</p></template>
    </ClientOnly>
  </main>
</template>
