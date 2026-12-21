<script setup lang="ts">
useHead({ title: "MPEG-V | Server settings" });
const route = useRoute(), router = useRouter();
const { available, connected, connecting, failure, signIn, signOut, complete, api } = useDiscordAccount("/settings");
const guilds = ref<{ id: string; name: string }[]>([]);
const guildId = ref(""), loading = ref(false), problem = ref("");
const installUrl = computed(() => useRuntimeConfig().public.discordInstallUrl);
async function loadGuilds() {
  loading.value = true; problem.value = "";
  try {
    guilds.value = (await api("/api/guilds")).guilds;
    const wanted = typeof route.query.guild === "string" ? route.query.guild : "";
    guildId.value = guilds.value.find((guild) => guild.id === wanted)?.id ?? (guilds.value.length === 1 ? guilds.value[0]!.id : "");
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { loading.value = false; }
}
watch(connected, (value) => { if (value) void loadGuilds(); else { guilds.value = []; guildId.value = ""; } });
// Keep the chosen server in the address so the page can be bookmarked or linked from Discord.
watch(guildId, (value) => { if (connected.value) void router.replace({ query: value ? { guild: value } : {} }); });
onMounted(complete);
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell settings-page">
      <div class="workspace-heading">
        <div><h1>Server settings.</h1><p>Choose where MPEG-V converts audio on its own, channel by channel.</p></div>
        <button v-if="connected" class="button button-small button-secondary" @click="signOut">Sign out</button>
      </div>
      <ClientOnly>
        <div v-if="!available" class="notice">Discord sign-in is not set up on this site. Use <code>/settings auto-convert</code> in Discord instead.</div>
        <div v-else-if="!connected" class="notice sign-in">
          <strong>Sign in with Discord to manage your servers.</strong>
          <p>MPEG-V asks for your account name and your server list, to check which servers you can manage. Nothing is posted for you, and the sign-in ends when you leave or reload this page.</p>
          <button class="button button-small" :disabled="connecting" @click="signIn">{{ connecting ? "Signing in…" : "Sign in with Discord" }}</button>
        </div>
        <template v-else>
          <div class="server-picker">
            <label>Server<select v-model="guildId" :disabled="loading">
              <option value="" disabled>{{ loading ? "Loading your servers…" : guilds.length ? "Choose a server" : "No servers you can manage" }}</option>
              <option v-for="guild in guilds" :key="guild.id" :value="guild.id">{{ guild.name }}</option>
            </select></label>
            <NuxtLink v-if="guildId" class="text-link" :to="{ path: '/stats', query: { guild: guildId } }">Usage stats for this server <span aria-hidden="true">→</span></NuxtLink>
          </div>
          <p v-if="!loading && !guilds.length && !problem" class="setting-note">Only servers where you are the owner or have Manage Server appear here.</p>
          <ChannelSettings v-if="guildId" :guild-id="guildId" :request="api" />
          <p v-if="guildId && installUrl" class="setting-note">Is MPEG-V missing from this server? <a :href="installUrl" class="text-link">Add it to Discord</a>, then reload.</p>
        </template>
        <p v-if="failure || problem" class="error-message" role="alert">{{ failure || problem }}</p>
        <template #fallback><p class="loading-message" role="status">Loading settings…</p></template>
      </ClientOnly>
      <p class="setting-note">Prefer Discord? <code>/settings auto-convert</code> does the same thing, and the Activity has these settings too. <NuxtLink to="/privacy" class="text-link">Privacy</NuxtLink></p>
    </main>
  </div>
</template>
