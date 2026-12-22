<script setup lang="ts">
import type { MetricSummary } from "~/utils/core/metrics";
const route = useRoute();
// Discord opens the Activity at the root address; its launch parameters must
// reach the embedded page.
if (route.query.frame_id) {
  await navigateTo({ path: "/activity", query: route.query }, { replace: true });
}
const installUrl = useInstallUrl();
// Shown next to the install button once loaded; the page works without it.
const { data } = useLazyFetch<{ summary: MetricSummary }>("/api/stats", {
  query: { scope: "global" },
  server: false,
});
const servers = computed(() => data.value?.summary.servers);
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main">
      <div class="masthead">
        <SignalLine />
        <h1>Make your files fit.</h1>
        <p>Convert, trim, merge and check files. They never leave this tab.</p>
      </div>
      <div class="shell">
        <ClientOnly>
          <FileWorkspace />
          <template #fallback><div class="toolbox toolbox-loading" role="status">Loading tools…</div></template>
        </ClientOnly>
        <section id="discord" class="discord">
          <h2>In Discord</h2>
          <dl class="reference">
            <div><dt>Post an audio file</dt><dd>It comes back as a video that plays in chat.</dd></div>
            <div><dt>Right-click a message, then Apps</dt><dd>Convert its attachment, or open it in the toolbox.</dd></div>
            <div><dt><code>/generate video</code></dt><dd>Same thing, with your own style and colours.</dd></div>
            <div><dt><code>/file</code></dt><dd>Images, audio, video, PDFs and archives.</dd></div>
            <div><dt><code>/settings</code></dt><dd>Defaults per person, server and channel.</dd></div>
            <div><dt><code>/activity</code></dt><dd>This toolbox, inside Discord.</dd></div>
          </dl>
          <p class="discord-install">
            <a v-if="installUrl" :href="installUrl" class="button button-primary"><ToolIcon />Add to Discord</a>
            <NuxtLink to="/stats"><template v-if="servers">In {{ servers.toLocaleString("en-US") }} servers</template><template v-else>Usage stats</template></NuxtLink>
          </p>
        </section>
      </div>
    </main>
    <SiteFooter />
  </div>
</template>
