<script setup lang="ts">
import type { MetricOptions, MetricSummary } from "~/utils/core/metrics";
useHead({ title: "MPEG-V | Stats" });
interface View { summary: MetricSummary; options?: MetricOptions; own?: boolean; name?: string }
const route = useRoute(), router = useRouter();
const { available, connected, connecting, failure, signIn, signOut, start, api } = useDiscordAccount();
const tab = ref<"global" | "user" | "guild">("global");
const guilds = ref<{ id: string; name: string; icon: string | null }[]>([]), guildId = ref("");
const view = shallowRef<View>(), loading = ref(false), problem = ref("");
// A shared link names one account or server; it works without signing in when its owner made it public.
const sharedUser = computed(() => (typeof route.query.user === "string" ? route.query.user : ""));
const sharedGuild = computed(() => (typeof route.query.guild === "string" ? route.query.guild : ""));
const tabs = computed<["global" | "user" | "guild", string][]>(() => [
  ["global", "Everyone"],
  ["user", sharedUser.value && !connected.value ? "Shared account" : "You"],
  ["guild", sharedGuild.value && !connected.value ? "Shared server" : "A server"],
]);
// A shared server that is not one of the viewer's own still needs an entry in the picker.
const servers = computed(() =>
  guildId.value && !guilds.value.some((guild) => guild.id === guildId.value)
    ? [{ id: guildId.value, name: view.value?.name || "Shared server", icon: null }, ...guilds.value]
    : guilds.value,
);
const needsSignIn = computed(() =>
  !connected.value &&
  ((tab.value === "user" && !sharedUser.value) || (tab.value === "guild" && !sharedGuild.value)),
);
let version = 0;
const title = computed(() => tab.value === "global" ? "Everyone's usage" : tab.value === "user"
  ? (view.value?.own === false ? "Shared account stats" : "Your usage")
  : view.value?.name ? `${view.value.name}` : "Server usage");
async function load() {
  const current = ++version;
  loading.value = true; problem.value = "";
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
  await start();
  if (sharedGuild.value) { guildId.value = sharedGuild.value; tab.value = "guild"; }
  else if (sharedUser.value) tab.value = "user";
  if (!connected.value) void load();
});
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell page">
      <div class="page-head">
        <h1>Stats</h1>
        <ClientOnly><button v-if="connected" class="button button-quiet" @click="signOut">Sign out</button></ClientOnly>
      </div>
      <ClientOnly>
        <div class="picker-row">
          <UiSegment v-model="tab" label="Whose stats" :options="tabs" />
          <UiServerPicker v-if="tab === 'guild' && connected" v-model="guildId" :servers="servers" />
        </div>
        <div v-if="needsSignIn && available" class="sign-in">
          <button class="button button-primary" :disabled="connecting" @click="signIn"><ToolIcon />{{ connecting ? "Signing in…" : "Sign in with Discord" }}</button>
          <p>Reads your name and server list. This browser stays signed in for 30 days after your last visit.</p>
        </div>
        <p v-else-if="needsSignIn" class="message">Sign-in is not set up here. Use <code>/stats</code> in Discord.</p>
        <p v-if="loading && !view" class="message" role="status">Loading…</p>
        <UsageStats v-if="view && !needsSignIn" :title="title" :summary="view.summary" />
        <StatsOptions
          v-if="view?.own && view.options && !needsSignIn"
          class="spaced"
          heading="Sharing"
          sharing-only
          :scope="tab === 'guild' ? 'guild' : 'user'"
          :guild-id="guildId || undefined"
          :options="view.options"
          :request="api"
          @change="view = { ...view!, options: { ...view!.options!, ...$event } }"
        />
        <p v-if="failure || problem" class="message error" role="alert">{{ failure || problem }}</p>
        <template #fallback><p class="message" role="status">Loading…</p></template>
      </ClientOnly>
      <p class="footnote">Counted: what the bot and its servers do for you, such as conversions, file tools, song lookups, files sent to chat and time in shared rooms. Tools that run on your own device are counted while you are signed in, unless you turn that off in <NuxtLink to="/settings?view=you">Settings</NuxtLink>.</p>
    </main>
    <SiteFooter />
  </div>
</template>
