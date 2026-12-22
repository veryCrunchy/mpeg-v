<script setup lang="ts">
// The short address a shared file is downloaded from. No sign-in is needed:
// the link is the secret. Signing in adds what only the sender may do.

useHead({ title: "MPEG-V | Shared file", meta: [{ name: "robots", content: "noindex" }] });
const route = useRoute();
const id = computed(() => String(route.params.id ?? ""));
const session = useShareSession();
const { embedded, launch, ready, connected, available, transport } = session;
// On the website Discord only returns to /share, so signing in continues
// there. Inside the Discord Activity the connection is made in place.
const signIn = () =>
  embedded.value ? session.signIn() : navigateTo({ path: "/share", query: { f: id.value, signin: "1" } });
onMounted(session.start);
</script>
<template>
  <div>
    <SiteHeader v-if="!embedded" />
    <main id="main" class="shell page share-page">
      <div class="page-head">
        <h1>Shared file</h1>
        <ClientOnly>
          <NuxtLink v-if="embedded" class="button button-quiet" :to="{ path: '/activity', query: launch }">Back to the tools</NuxtLink>
        </ClientOnly>
      </div>
      <ClientOnly>
        <p v-if="!ready" class="message" role="status">Loading…</p>
        <ShareDownload
          v-else
          :id="id"
          :transport="transport"
          :connected="connected"
          :can-sign-in="available"
          :embedded="embedded"
          @sign-in="signIn"
        />
        <template #fallback><p class="message" role="status">Loading…</p></template>
      </ClientOnly>
    </main>
    <SiteFooter v-if="!embedded" />
  </div>
</template>
