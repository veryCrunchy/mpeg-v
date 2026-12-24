<script setup lang="ts">
import { ago, balanceBars, type AdminInstallDay, type AdminInstalls } from "~/utils/core/admin";
const admin = useAdminWorkspace();
// 0 stands for every month since the first record.
const days = ref(90), all = ref(false), installs = shallowRef<AdminInstalls>(), loading = ref(false), problem = ref("");
const installed = shallowRef<{ servers: number | null; accounts: number | null } | null>(null);
const number = (value: number | null | undefined) => (typeof value === "number" ? value.toLocaleString("en-US") : "–");
const signed = (value: number) => `${value > 0 ? "+" : ""}${number(value)}`;
let version = 0;
async function load() {
  const current = ++version;
  loading.value = true; problem.value = "";
  try {
    const value: AdminInstalls = await admin.api(`/api/admin/installs?days=${days.value || 30}`);
    if (current !== version) return;
    installs.value = value; all.value = false;
    admin.want(value.recent.map((event) => event.userId), value.recent.map((event) => event.guildId));
  } catch (cause) { if (current === version) problem.value = (cause as Error).message; }
  finally { if (current === version) loading.value = false; }
}
watch(days, load, { immediate: true });
onMounted(async () => {
  try { installed.value = (await admin.api("/api/admin/status")).installed; } catch { /* Shown as unknown. */ }
});
const shown = computed<AdminInstallDay[]>(() => (days.value ? installs.value?.days : installs.value?.months) ?? []);
const tiles = computed(() => {
  if (!installs.value) return [];
  const sum = (name: "added" | "removed" | "userAdded" | "userRemoved") => shown.value.reduce((total, item) => total + item[name], 0);
  const totals = { added: sum("added"), removed: sum("removed"), userAdded: sum("userAdded"), userRemoved: sum("userRemoved") };
  return [
    { label: "Servers now", value: number(installed.value?.servers), detail: "as Discord counts" },
    { label: "Servers, net", value: signed(totals.added - totals.removed), detail: `${number(totals.added)} added, ${number(totals.removed)} removed` },
    { label: "Account installs now", value: number(installed.value?.accounts), detail: "as Discord counts" },
    { label: "Accounts, net", value: signed(totals.userAdded - totals.userRemoved), detail: `${number(totals.userAdded)} installed, ${number(totals.userRemoved)} withdrew access` },
  ];
});
const since = (value: string) => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const what = (event: AdminInstalls["recent"][number]) =>
  event.user ? (event.install ? "Account installed the app" : "Account withdrew access") : event.install ? "Added to a server" : "Removed from a server";
</script>
<template>
  <section aria-label="Growth">
    <div class="admin-bar">
      <UiSegment v-model="days" label="Days shown" :options="[[30, '30 days'], [90, '90 days'], [365, 'A year'], [0, 'All time']]" />
      <p v-if="loading" class="message" role="status">Loading…</p>
    </div>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <template v-if="installs">
      <dl class="figures">
        <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
      </dl>
      <AdminBalance title="Servers" up="Added" down="Removed" :items="balanceBars(shown, 'servers')" />
      <AdminBalance title="Accounts" up="Installed" down="Withdrew access" :items="balanceBars(shown, 'accounts')" />

      <h2 class="admin-heading">Latest<button v-if="!all && installs.recent.length > 20" type="button" class="button button-quiet" @click="all = true">Show all {{ installs.recent.length }}</button></h2>
      <p v-if="!installs.recent.length" class="message">No record yet.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Who</th></tr></thead>
          <tbody>
            <tr v-for="(event, index) in all ? installs.recent : installs.recent.slice(0, 20)" :key="index">
              <td :title="event.at">{{ ago(event.at) }}</td><td>{{ what(event) }}</td>
              <td><AdminWho v-if="event.guildId" scope="guild" :id="event.guildId" /><AdminWho v-else scope="user" :id="event.userId" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="footnote">Servers are recorded by the bot as it joins and leaves. Accounts are recorded from the events Discord sends: an install, and an account withdrawing the app's access, which is how removing it shows up.<template v-if="installs.first"> Records go back to {{ since(installs.first) }}.</template></p>
    </template>
  </section>
</template>
