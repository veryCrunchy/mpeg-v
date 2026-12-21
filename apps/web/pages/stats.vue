<script setup lang="ts">
import type { MetricOptions, MetricSummary } from "~/utils/core/metrics";
useHead({ title: "MPEG-V | Usage stats" });
interface View { summary: MetricSummary; options?: MetricOptions; own?: boolean; name?: string }
const route = useRoute(), router = useRouter();
const { available, connected, connecting, failure, signIn, signOut, complete, api } = useDiscordAccount("/stats");
const tab = ref<"global" | "user" | "guild">("global");
const guilds = ref<{ id: string; name: string }[]>([]), guildId = ref("");
const view = shallowRef<View>(), loading = ref(false), problem = ref(""), notice = ref("");
// A shared link names one account or server; it works without signing in when its owner made it public.
const sharedUser = computed(() => (typeof route.query.user === "string" ? route.query.user : ""));
const sharedGuild = computed(() => (typeof route.query.guild === "string" ? route.query.guild : ""));
let version = 0;
const title = computed(() => tab.value === "global" ? "Everyone's usage" : tab.value === "user"
  ? (view.value?.own === false ? "Shared account stats" : "Your usage")
  : view.value?.name ? `${view.value.name}` : "Server usage");
const link = computed(() => {
  if (!import.meta.client || !view.value?.options?.public) return "";
  return `${location.origin}/stats?${tab.value === "guild" ? `guild=${guildId.value}` : `user=${sharedUser.value || "me"}`}`;
});
async function load() {
  const current = ++version;
  loading.value = true; problem.value = ""; notice.value = "";
  try {
    const path = tab.value === "global" ? "/api/stats?scope=global"
      : tab.value === "user" ? `/api/stats?scope=user${sharedUser.value ? `&id=${encodeURIComponent(sharedUser.value)}` : ""}`
      : `/api/stats?scope=guild&id=${encodeURIComponent(guildId.value)}`;
    if (tab.value === "guild" && !guildId.value) { view.value = undefined; return; }
    if (tab.value === "user" && !sharedUser.value && !connected.value) { view.value = undefined; return; }
    const value = await api(path);
    if (current === version) view.value = value;
  } catch (cause) { if (current === version) { view.value = undefined; problem.value = (cause as Error).message; } }
  finally { if (current === version) loading.value = false; }
}
async function setOption(key: keyof MetricOptions, value: boolean) {
  if (!view.value?.options) return;
  problem.value = ""; notice.value = "";
  try {
    const result = await api("/api/stats", "PATCH", { scope: tab.value, guildId: guildId.value || undefined, options: { [key]: value } });
    view.value = { ...view.value, options: result.options };
    notice.value = "Saved.";
  } catch (cause) { problem.value = (cause as Error).message; }
}
watch(connected, async (value) => {
  if (value) {
    try { guilds.value = (await api("/api/guilds")).guilds; } catch { guilds.value = []; }
    if (sharedGuild.value) { guildId.value = sharedGuild.value; tab.value = "guild"; }
    else if (!sharedUser.value) tab.value = "user";
  } else guilds.value = [];
  void load();
});
watch([tab, guildId], () => {
  if (tab.value === "guild" && connected.value) void router.replace({ query: guildId.value ? { guild: guildId.value } : {} });
  void load();
});
onMounted(async () => {
  await complete();
  if (sharedGuild.value) { guildId.value = sharedGuild.value; tab.value = "guild"; }
  else if (sharedUser.value) tab.value = "user";
  if (!connected.value) void load();
});
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell settings-page">
      <div class="workspace-heading">
        <div><h1>Usage stats.</h1><p>What the bot has been used for. Browser and Activity conversions are never counted.</p></div>
        <ClientOnly>
          <button v-if="connected" class="button button-small button-secondary" @click="signOut">Sign out</button>
          <button v-else-if="available" class="button button-small" :disabled="connecting" @click="signIn">{{ connecting ? "Signing in…" : "Sign in for your stats" }}</button>
        </ClientOnly>
      </div>
      <ClientOnly>
        <div class="example-tabs stats-tabs" role="group" aria-label="Which stats to show">
          <button :aria-pressed="tab === 'global'" @click="tab = 'global'">Everyone</button>
          <button :aria-pressed="tab === 'user'" :disabled="!connected && !sharedUser" @click="tab = 'user'">{{ sharedUser && !connected ? "Shared account" : "You" }}</button>
          <button :aria-pressed="tab === 'guild'" :disabled="!connected && !sharedGuild" @click="tab = 'guild'">A server</button>
        </div>
        <div v-if="tab === 'guild' && connected" class="server-picker">
          <label>Server<select v-model="guildId">
            <option value="" disabled>{{ guilds.length ? "Choose a server" : "No servers you can manage" }}</option>
            <option v-if="guildId && !guilds.some((guild) => guild.id === guildId)" :value="guildId">Shared server</option>
            <option v-for="guild in guilds" :key="guild.id" :value="guild.id">{{ guild.name }}</option>
          </select></label>
        </div>
        <p v-if="loading" class="setting-note" role="status">Loading stats…</p>
        <UsageStats v-if="view" :title="title" :summary="view.summary" />
        <section v-if="view?.own && view.options" class="audio-style-panel" aria-label="Stats options">
          <div class="style-heading"><h3>{{ tab === "guild" ? "This server's choices" : "Your choices" }}</h3></div>
          <label class="switch-row"><input type="checkbox" :checked="view.options.recording" @change="setOption('recording', ($event.target as HTMLInputElement).checked)" />
            <span><strong>Record usage</strong><small>{{ tab === "guild" ? "When off, jobs in this server are not recorded at all." : "When off, your jobs are not recorded at all, in any server." }}</small></span></label>
          <label class="switch-row"><input type="checkbox" :checked="view.options.public" @change="setOption('public', ($event.target as HTMLInputElement).checked)" />
            <span><strong>Share these totals</strong><small>Anyone with the link can see the numbers above. {{ tab === "guild" ? "Channel names and member names are never shown." : "Your name is never shown." }}</small></span></label>
          <p v-if="tab === 'guild' && link" class="setting-note">Shareable link: <code>{{ link }}</code></p>
          <p class="setting-note">Turning recording off does not remove earlier records. The <NuxtLink to="/privacy" class="text-link">privacy page</NuxtLink> explains how to have them deleted.</p>
        </section>
        <p v-if="notice" class="setting-note" role="status">{{ notice }}</p>
        <p v-if="failure || problem" class="error-message" role="alert">{{ failure || problem }}</p>
        <template #fallback><p class="loading-message" role="status">Loading stats…</p></template>
      </ClientOnly>
    </main>
  </div>
</template>
