<script setup lang="ts">
import { CircleAlert, CircleCheck, RefreshCw } from "lucide-vue-next";
import { ago, moment, type AdminStatus, type AdminUsage } from "~/utils/core/admin";
import { formatBytes } from "~/utils/core/metrics";
type Status = AdminStatus & { installed: { servers: number | null; accounts: number | null } | null };
const admin = useAdminWorkspace();
const status = shallowRef<Status>(), usage = shallowRef<AdminUsage>();
const loading = ref(false), problem = ref("");
const number = (value: number | null | undefined) => (typeof value === "number" ? value.toLocaleString("en-US") : "–");
async function load() {
  loading.value = true; problem.value = "";
  try {
    // The busiest accounts come with the usage view; a failure there leaves the rest standing.
    const [first, second] = await Promise.all([
      admin.api("/api/admin/status"),
      admin.api("/api/admin/usage?days=7").catch(() => undefined),
    ]);
    status.value = first; usage.value = second;
    admin.want(first.sessions.map((session: Status["sessions"][number]) => session.startedBy), first.sessions.map((session: Status["sessions"][number]) => session.guildId));
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { loading.value = false; }
}
onMounted(load);
const services = computed(() => {
  const value = status.value;
  if (!value) return [];
  const shares = value.shares;
  return [
    { name: "Worker", ok: true, detail: `Running since ${moment(value.worker.started)} UTC, using ${number(value.worker.memoryMb)} MB of memory. Settings are kept in: ${value.worker.settings}.` },
    { name: "Usage recording", ok: value.worker.usage.on, detail: value.worker.usage.note },
    { name: "CMS", ok: value.cms.ok, detail: value.cms.ok ? `Answered in ${number(value.cms.ms)} ms.` : "Did not answer the worker." },
    shares
      ? { name: "File storage", ok: shares.storedBytes < shares.maxStoredBytes * 0.9, detail: `${formatBytes(shares.storedBytes)} of ${formatBytes(shares.maxStoredBytes)} in use: ${number(shares.files)} ${shares.files === 1 ? "file" : "files"}, ${number(shares.requests)} ${shares.requests === 1 ? "request" : "requests"}.` }
      : { name: "File storage", ok: false, detail: "Could not be read." },
  ];
});
const tiles = computed(() => {
  const value = status.value;
  if (!value) return [];
  return [
    { label: "Servers", value: number(value.installed?.servers), detail: value.installed ? "with the bot, as Discord counts" : "needs the bot token here" },
    { label: "Account installs", value: number(value.installed?.accounts), detail: "as Discord counts" },
    { label: "Jobs today", value: number(value.today.jobs), detail: `${number(value.today.people)} ${value.today.people === 1 ? "account" : "accounts"}, since 00:00 UTC` },
    { label: "Errors, 24 hours", value: number(value.errors.day), detail: `${number(value.errors.week)} in 7 days` },
  ];
});
// What an operator should look at first, each with the tab that shows it.
const attention = computed(() => {
  const list: { text: string; tab: "misuse" | "files" | "errors" }[] = [];
  const marked = (usage.value?.heavy ?? []).map((window) => ({
    label: window.label.toLowerCase(),
    count: [...window.users, ...window.guilds].filter((item) => item.flags.length && !item.blocked).length,
  })).find((window) => window.count);
  if (marked) list.push({ text: `${marked.count} ${marked.count === 1 ? "account or server stands" : "accounts or servers stand"} out in the ${marked.label}`, tab: "misuse" });
  const reports = status.value?.shares?.reports ?? 0;
  if (reports) list.push({ text: `${number(reports)} ${reports === 1 ? "report" : "reports"} about shared files`, tab: "files" });
  if (status.value?.errors.day) list.push({ text: `${number(status.value.errors.day)} ${status.value.errors.day === 1 ? "error" : "errors"} in the last 24 hours`, tab: "errors" });
  return list;
});
</script>
<template>
  <section aria-label="Overview">
    <div class="admin-bar">
      <p v-if="loading && !status" class="message" role="status">Loading…</p>
      <button class="button button-quiet admin-refresh" :disabled="loading" @click="load"><RefreshCw aria-hidden="true" />Refresh</button>
    </div>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <template v-if="status">
      <dl class="figures">
        <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
      </dl>

      <h2 class="admin-heading">Needs a look</h2>
      <p v-if="!attention.length" class="message">Nothing right now.</p>
      <ul v-else class="attention">
        <li v-for="item in attention" :key="item.tab"><CircleAlert aria-hidden="true" /><button type="button" @click="admin.go(item.tab)">{{ item.text }}</button></li>
      </ul>

      <h2 class="admin-heading">Services</h2>
      <ul class="services">
        <li v-for="service in services" :key="service.name" :class="{ off: !service.ok }">
          <component :is="service.ok ? CircleCheck : CircleAlert" aria-hidden="true" />
          <b>{{ service.name }}</b>
          <span class="state">{{ service.ok ? "Fine" : "Check" }}</span>
          <span>{{ service.detail }}</span>
        </li>
      </ul>

      <h2 class="admin-heading">Voice translation</h2>
      <p v-if="!status.sessions.length" class="message">No session is running.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">Server</th><th scope="col">State</th><th scope="col">Started</th><th scope="col">By</th></tr></thead>
          <tbody>
            <tr v-for="session in status.sessions" :key="session.guildId">
              <td><AdminWho scope="guild" :id="session.guildId" /></td><td>{{ session.status }}</td><td :title="session.started ?? ''">{{ ago(session.started) }}</td><td><AdminWho scope="user" :id="session.startedBy" /></td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
