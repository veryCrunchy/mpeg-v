<script setup lang="ts">
import type { AdminTab } from "~/composables/useAdminWorkspace";
import { validDiscordId } from "~/utils/core/audioVideo";
useHead({ title: "MPEG-V | Admin", meta: [{ name: "robots", content: "noindex, nofollow" }] });
const route = useRoute(), router = useRouter();
const { available, connected, connecting, failure, signIn, signOut, start, api } = useDiscordAccount();
// Unknown until the server has said whether this account is an admin.
const admin = ref<boolean>(), started = ref(false);
const tabs: [AdminTab, string][] = [["overview", "Overview"], ["usage", "Usage"], ["growth", "Growth"], ["misuse", "Misuse"], ["files", "Files"], ["errors", "Errors"]];
const named = (value: unknown): AdminTab => tabs.find(([key]) => key === value)?.[0] ?? "overview";
const tab = ref<AdminTab>(named(route.query.view));
const subject = computed(() => {
  for (const scope of ["user", "guild"] as const) {
    const id = route.query[scope];
    if (typeof id === "string" && validDiscordId(id)) return { scope, id };
  }
  return undefined;
});
const show = (view: AdminTab, query: Record<string, string> = {}) =>
  router.replace({ query: { ...(view === "overview" ? {} : { view }), ...query } });
function go(view: AdminTab) { tab.value = view; }
function inspect(scope: "user" | "guild", id: string) {
  tab.value = "misuse";
  void show("misuse", { [scope]: id });
  window.scrollTo({ top: 0 });
}
provideAdminWorkspace(api, inspect, go);
watch(tab, (view) => { if (named(route.query.view) !== view) void show(view, view === "misuse" && subject.value ? { [subject.value.scope]: subject.value.id } : {}); });
async function check() {
  if (!connected.value) { admin.value = undefined; return; }
  try { admin.value = (await api("/api/admin/me")).admin === true; } catch { admin.value = false; }
}
watch(connected, check);
onMounted(async () => {
  await start();
  await check();
  started.value = true;
});
</script>
<template>
  <div>
    <SiteHeader />
    <main id="main" class="shell page admin">
      <ClientOnly>
        <template v-if="admin">
          <div class="page-head">
            <h1>Admin</h1>
            <button class="button button-quiet" @click="signOut">Sign out</button>
          </div>
          <div class="picker-row"><UiSegment v-model="tab" label="Section" :options="tabs" /></div>
          <AdminOverview v-if="tab === 'overview'" />
          <AdminUsage v-else-if="tab === 'usage'" />
          <AdminGrowth v-else-if="tab === 'growth'" />
          <AdminMisuse v-else-if="tab === 'misuse'" :subject="subject" @close="show('misuse')" />
          <AdminFiles v-else-if="tab === 'files'" />
          <AdminErrors v-else />
        </template>
        <template v-else-if="started">
          <div class="page-head"><h1>Page not found</h1></div>
          <p v-if="connected" class="message">There is nothing at this address.</p>
          <div v-else-if="available" class="sign-in">
            <p>There is nothing at this address for visitors who are not signed in.</p>
            <button class="button button-primary" :disabled="connecting" @click="signIn"><ToolIcon />{{ connecting ? "Signing in…" : "Sign in with Discord" }}</button>
          </div>
          <p v-else class="message">There is nothing at this address.</p>
          <p v-if="failure" class="message error" role="alert">{{ failure }}</p>
        </template>
        <p v-else class="message" role="status">Loading…</p>
        <template #fallback><p class="message" role="status">Loading…</p></template>
      </ClientOnly>
    </main>
    <SiteFooter />
  </div>
</template>
