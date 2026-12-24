<script setup lang="ts">
import { ago, type AdminShares } from "~/utils/core/admin";
import { formatBytes } from "~/utils/core/metrics";
import { reportReasons } from "~/utils/core/share";
const admin = useAdminWorkspace();
const shares = shallowRef<AdminShares>(), loading = ref(false), problem = ref(""), note = ref(""), busy = ref("");
const number = (value: number) => value.toLocaleString("en-US");
async function load() {
  loading.value = true; problem.value = "";
  try {
    const value: AdminShares = await admin.api("/api/admin/shares");
    shares.value = value;
    admin.want(
      [...value.files.flatMap((file) => [file.ownerId, file.uploaderId]), ...value.requests.map((request) => request.ownerId), ...value.reports.flatMap((report) => [report.reporterId, report.uploaderId ?? report.ownerId])],
      [...value.files.map((file) => file.guildId), ...value.requests.map((request) => request.guildId)],
    );
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { loading.value = false; }
}
onMounted(load);
async function remove(id: string, what: string) {
  busy.value = id; problem.value = ""; note.value = "";
  try {
    const answer = await admin.api(`/api/admin/shares/${id}`, "DELETE");
    note.value = answer.removed ? `The ${what} was removed.` : `That ${what} was already gone.`;
    await load();
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { busy.value = ""; }
}
const used = computed(() => (shares.value?.maxStoredBytes ? Math.min(1, shares.value.storedBytes / shares.value.maxStoredBytes) : 0));
const state = (value: string) => ({ ready: "Stored", uploading: "Uploading", waiting: "Waiting for a file" })[value] ?? value;
const reasons: Record<string, string> = Object.fromEntries(reportReasons);
const more = (shown: number, all: number) => (all > shown ? `The newest ${number(shown)} of ${number(all)}.` : "");
</script>
<template>
  <section aria-label="Shared files">
    <p v-if="loading && !shares" class="message" role="status">Loading…</p>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <p v-if="note" class="message" role="status">{{ note }}</p>
    <template v-if="shares">
      <div class="meter-row">
        <strong>{{ formatBytes(shares.storedBytes) }}</strong><span>of {{ formatBytes(shares.maxStoredBytes) }} in use</span>
        <div class="meter" role="meter" aria-label="Storage in use" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="Math.round(used * 100)"><i v-if="used" :style="{ width: `${used * 100}%` }" /></div>
      </div>

      <h2 class="admin-heading">Reports</h2>
      <p v-if="!shares.reports.length" class="message">Nothing was reported.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">When</th><th scope="col">Reason</th><th scope="col">Details</th><th scope="col">Uploaded by</th><th scope="col">Reported by</th><th scope="col" class="num">Size</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody>
            <tr v-for="(report, index) in shares.reports" :key="index">
              <td :title="report.at">{{ ago(report.at) }}</td><td class="wrap">{{ reasons[report.reason] ?? report.reason }}</td><td class="wrap">{{ report.detail || "–" }}</td>
              <td><AdminWho scope="user" :id="report.uploaderId ?? report.ownerId" /></td><td><AdminWho v-if="report.reporterId" scope="user" :id="report.reporterId" /><template v-else>Not signed in</template></td>
              <td class="num">{{ formatBytes(report.size) }}</td>
              <td class="num"><AdminConfirm v-if="report.stored" label="Remove file" question="Remove it for everyone?" yes="Remove" :busy="busy === report.shareId" @confirm="remove(report.shareId, 'file')" /><span v-else class="mark">No longer stored</span></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="more(shares.reports.length, shares.counts.reports)" class="message">{{ more(shares.reports.length, shares.counts.reports) }}</p>

      <h2 class="admin-heading">Files</h2>
      <p v-if="!shares.files.length" class="message">Nothing is stored.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">Name</th><th scope="col" class="num">Size</th><th scope="col">State</th><th scope="col">From</th><th scope="col">Server</th><th scope="col">Made</th><th scope="col">Kept until</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody>
            <tr v-for="file in shares.files" :key="file.id">
              <td class="wide" :title="file.id">{{ file.name || "–" }}</td><td class="num">{{ formatBytes(file.size) }}</td><td>{{ state(file.state) }}</td>
              <td><AdminWho scope="user" :id="file.uploaderId ?? file.ownerId" /></td><td><AdminWho v-if="file.guildId" scope="guild" :id="file.guildId" /><template v-else>Direct message</template></td>
              <td :title="new Date(file.createdAt).toISOString()">{{ ago(file.createdAt) }}</td><td>{{ file.expiresAt ? new Date(file.expiresAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) : "–" }}</td>
              <td class="num"><AdminConfirm label="Remove" question="Remove it for everyone?" yes="Remove" :busy="busy === file.id" @confirm="remove(file.id, 'file')" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="more(shares.files.length, shares.counts.files)" class="message">{{ more(shares.files.length, shares.counts.files) }}</p>

      <h2 class="admin-heading">Requests</h2>
      <p v-if="!shares.requests.length" class="message">No request is open.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">Asked by</th><th scope="col">Server</th><th scope="col">Made</th><th scope="col">State</th><th scope="col" class="num">Files</th><th scope="col"><span class="sr-only">Remove</span></th></tr></thead>
          <tbody>
            <tr v-for="request in shares.requests" :key="request.id">
              <td><AdminWho scope="user" :id="request.ownerId" /></td><td><AdminWho v-if="request.guildId" scope="guild" :id="request.guildId" /><template v-else>Direct message</template></td>
              <td :title="new Date(request.createdAt).toISOString()">{{ ago(request.createdAt) }}</td><td>{{ request.closed ? "Closed" : "Open" }}</td><td class="num">{{ number(request.files) }}</td>
              <td class="num"><AdminConfirm label="Remove" question="Remove it and its files?" yes="Remove" :busy="busy === request.id" @confirm="remove(request.id, 'request')" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="footnote">Times are in UTC. Removing a file takes it away for everyone at once; its link then says the file is gone.</p>
    </template>
  </section>
</template>
