<script setup lang="ts">
const installUrl = useInstallUrl();
</script>
<template>
  <a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <NuxtLink to="/" class="brand" aria-label="MPEG-V home"
      ><img src="/logo.svg" width="115" height="32" alt=""
    /></NuxtLink>
    <nav aria-label="Main">
      <NuxtLink to="/">Tools</NuxtLink>
      <NuxtLink to="/settings">Settings</NuxtLink>
      <NuxtLink to="/stats">Stats</NuxtLink>
      <a href="https://github.com/veryCrunchy/mpeg-v">GitHub</a>
    </nav>
    <a v-if="installUrl" :href="installUrl" class="button"
      ><ToolIcon />Add to Discord</a
    >
  </header>
</template>
