<script setup lang="ts">
// Discord sends every website sign-in back to this one address. The page
// finishes the sign-in and returns the visitor to where they started.
useHead({ title: "MPEG-V | Signing in", meta: [{ name: "robots", content: "noindex" }] });
const { complete } = useDiscordAccount();
onMounted(complete);
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell">
      <p class="signin-wait" role="status">Signing in…</p>
    </main>
  </div>
</template>
