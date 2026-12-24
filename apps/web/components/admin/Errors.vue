<script setup lang="ts">
import { ago, counted, type AdminErrorRow, type AdminErrors } from "~/utils/core/admin";
const admin = useAdminWorkspace();
const days = ref(7), errors = shallowRef<AdminErrors>(), loading = ref(false), problem = ref("");
const mark = ref(""), open = ref(""), detail = shallowRef<AdminErrorRow>(), detailProblem = ref("");
const number = (value: number) => value.toLocaleString("en-US");
let version = 0;
async function load() {
  const current = ++version;
  loading.value = true; problem.value = "";
  try {
    const value: AdminErrors = await admin.api(`/api/admin/errors?days=${days.value}`);
    if (current !== version) return;
    errors.value = value; mark.value = "";
    admin.want(value.recent.map((row) => row.userId), value.recent.map((row) => row.guildId));
  } catch (cause) { if (current === version) problem.value = (cause as Error).message; }
  finally { if (current === version) loading.value = false; }
}
watch(days, load, { immediate: true });
const rows = computed(() => (errors.value?.recent ?? []).filter((row) => !mark.value || row.mark === mark.value));
const tiles = computed(() => errors.value ? [
  { label: "Errors", value: number(errors.value.total), detail: counted(errors.value.groups.length, "kind") },
  ...errors.value.apps.map((app) => ({ label: app.key, value: number(app.count), detail: "from this app" })),
] : []);
async function show(row: AdminErrorRow) {
  if (open.value === row.id) { open.value = ""; return; }
  open.value = row.id; detail.value = undefined; detailProblem.value = "";
  try {
    const value = await admin.api(`/api/admin/errors/${row.id}`);
    if (open.value === row.id) detail.value = value;
  } catch { if (open.value === row.id) detailProblem.value = "Its detail could not be loaded."; }
}
</script>
<template>
  <section aria-label="Errors">
    <div class="admin-bar">
      <UiSegment v-model="days" label="Days shown" :options="[[1, '24 hours'], [7, '7 days'], [30, '30 days']]" />
      <p v-if="loading" class="message" role="status">Loading…</p>
    </div>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <template v-if="errors">
      <p v-if="!errors.total" class="message">No error was recorded in this period.</p>
      <template v-else>
        <dl class="figures">
          <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
        </dl>

        <h2 class="admin-heading">Most frequent</h2>
        <div class="table-wrap">
          <table class="admin-table">
            <thead><tr><th scope="col" class="num">Times</th><th scope="col">App</th><th scope="col">Where</th><th scope="col">What</th><th scope="col">First</th><th scope="col">Last</th></tr></thead>
            <tbody>
              <tr v-for="group in errors.groups" :key="group.mark" :class="{ picked: mark === group.mark }">
                <td class="num">{{ number(group.count) }}</td><td>{{ group.app }}</td><td>{{ group.area }}</td>
                <td class="wide"><button type="button" class="row-link" :aria-pressed="mark === group.mark" @click="mark = mark === group.mark ? '' : group.mark"><b>{{ group.name }}</b> {{ group.message }}</button></td>
                <td :title="group.first">{{ ago(group.first) }}</td><td :title="group.last">{{ ago(group.last) }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <h2 class="admin-heading">Latest<template v-if="mark"> of the selected error</template><button v-if="mark" type="button" class="button button-quiet" @click="mark = ''">Show all</button></h2>
        <p v-if="!rows.length" class="message">None among the latest {{ errors.recent.length }}.</p>
        <div v-else class="table-wrap">
          <table class="admin-table">
            <thead><tr><th scope="col">When</th><th scope="col">App</th><th scope="col">Where</th><th scope="col">What</th><th scope="col" class="num">Times</th><th scope="col">Server</th><th scope="col">Account</th></tr></thead>
            <tbody>
              <template v-for="row in rows" :key="row.id">
                <tr>
                  <td :title="row.at">{{ ago(row.at) }}</td><td>{{ row.app }}</td><td>{{ row.area }}</td>
                  <td class="wide"><button type="button" class="row-link" :aria-expanded="open === row.id" @click="show(row)"><b>{{ row.name }}</b> {{ row.message }}</button></td>
                  <td class="num">{{ number(row.count) }}</td><td><AdminWho scope="guild" :id="row.guildId" /></td><td><AdminWho scope="user" :id="row.userId" /></td>
                </tr>
                <tr v-if="open === row.id" class="error-detail">
                  <td colspan="7">
                    <p v-if="detailProblem" class="message error">{{ detailProblem }}</p>
                    <p v-else-if="!detail" class="message" role="status">Loading…</p>
                    <template v-else>
                      <dl>
                        <div><dt>At</dt><dd>{{ detail.at }}</dd></div>
                        <div v-if="detail.code"><dt>Code</dt><dd>{{ detail.code }}</dd></div>
                        <div v-if="detail.host"><dt>Host</dt><dd>{{ detail.host }}</dd></div>
                        <div v-if="detail.channelId"><dt>Channel</dt><dd class="mono">{{ detail.channelId }}</dd></div>
                        <div v-for="(value, name) in detail.context ?? {}" :key="name"><dt>{{ name }}</dt><dd>{{ typeof value === "string" ? value : JSON.stringify(value) }}</dd></div>
                      </dl>
                      <pre v-if="detail.detail">{{ detail.detail }}</pre>
                    </template>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
        <p class="footnote">An error that repeats within ten minutes is one row with a count. Select an error to see where it happened.</p>
      </template>
    </template>
  </section>
</template>
