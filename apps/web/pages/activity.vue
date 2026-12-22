<script setup lang="ts">
useHead({ title: "MPEG-V | File workspace" });
</script>
<template>
  <main id="main" class="activity-page">
    <ClientOnly
      ><FileWorkspace embedded /><template #fallback
        ><p class="toolbox toolbox-loading" role="status">
          Loading tools…
        </p></template
      ></ClientOnly
    >
  </main>
</template>
