<script setup lang="ts">
useHead({ title: "MPEG-V | Settings" });
type View = "you" | "servers";
type Tab = "auto" | "look" | "stats";
const route = useRoute(), router = useRouter();
const { available, connected, connecting, ready, failure, signIn, signOut, start, api } = useDiscordAccount();
const guilds = ref<{ id: string; name: string; icon: string | null }[]>([]);
const missing = ref(0);
const guildId = ref(""), loading = ref(false), problem = ref("");
const installUrl = useInstallUrl();
// ?view=you, ?view=servers or ?guild=<id>, with &tab=look or &tab=stats for a server.
const view = ref<View>(route.query.view === "servers" || (route.query.guild && route.query.view !== "you") ? "servers" : "you");
const tab = ref<Tab>(route.query.tab === "look" || route.query.tab === "stats" ? route.query.tab : "auto");
const views: [View, string][] = [["you", "You"], ["servers", "Servers"]];
const tabs: [Tab, string][] = [["auto", "Auto-convert"], ["look", "Look"], ["stats", "Stats"]];
async function loadGuilds() {
  loading.value = true; problem.value = "";
  try {
    const result = await api("/api/guilds");
    guilds.value = result.guilds;
    missing.value = result.missing ?? 0;
    const wanted = typeof route.query.guild === "string" ? route.query.guild : "";
    guildId.value = guilds.value.find((guild) => guild.id === wanted)?.id ?? (guilds.value.length === 1 ? guilds.value[0]!.id : "");
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { loading.value = false; }
}
watch(connected, (value) => { if (value) void loadGuilds(); else { guilds.value = []; guildId.value = ""; } });
// Keep the place in the address so the page can be bookmarked or linked from Discord.
watch([view, guildId, tab], () => {
  if (!connected.value) return;
  void router.replace({ query: view.value === "you"
    ? { view: "you" }
    : { ...(guildId.value ? { guild: guildId.value } : { view: "servers" }), ...(tab.value === "auto" ? {} : { tab: tab.value }) } });
});
onMounted(start);
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell page">
      <div class="page-head">
        <h1>Settings</h1>
        <ClientOnly><button v-if="connected" class="button button-quiet" @click="signOut">Sign out</button></ClientOnly>
      </div>
      <ClientOnly>
        <p v-if="!available" class="message">Sign-in is not set up here. Use <code>/settings</code> in Discord.</p>
        <p v-else-if="!ready" class="message" role="status">Loading…</p>
        <div v-else-if="!connected" class="sign-in">
          <button class="button button-primary" :disabled="connecting" @click="signIn"><ToolIcon />{{ connecting ? "Signing in…" : "Sign in with Discord" }}</button>
          <p>Reads your name and server list. This browser stays signed in for 30 days after your last visit.</p>
        </div>
        <template v-else>
          <div class="picker-row">
            <UiSegment v-model="view" label="Whose settings" :options="views" />
            <UiServerPicker v-if="view === 'servers'" v-model="guildId" :servers="guilds" :loading="loading" />
          </div>
          <template v-if="view === 'you'">
            <LookSettings scope="user" :request="api" />
            <StatsOptions scope="user" :request="api" />
          </template>
          <template v-else>
            <p v-if="!loading && !problem && (missing || !guilds.length)" class="message">
              <template v-if="!guilds.length">MPEG-V is not in a server you manage.</template>
              <template v-else>{{ missing }} more of your servers {{ missing === 1 ? "does" : "do" }} not have MPEG-V.</template>
              {{ " " }}<a v-if="installUrl" :href="installUrl">Add it</a>
            </p>
            <template v-if="guildId">
              <div class="picker-row">
                <UiSegment v-model="tab" label="Server settings" :options="tabs" />
                <NuxtLink :to="{ path: '/stats', query: { guild: guildId } }">Stats for this server</NuxtLink>
              </div>
              <ChannelSettings v-if="tab === 'auto'" :guild-id="guildId" :request="api" />
              <LookSettings v-else-if="tab === 'look'" scope="guild" :guild-id="guildId" :request="api" />
              <StatsOptions v-else scope="guild" :guild-id="guildId" :request="api" />
            </template>
          </template>
        </template>
        <p v-if="failure || problem" class="message error" role="alert">{{ failure || problem }}</p>
        <template #fallback><p class="message" role="status">Loading…</p></template>
      </ClientOnly>
    </main>
    <SiteFooter />
  </div>
</template>
