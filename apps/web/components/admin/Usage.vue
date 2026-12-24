<script setup lang="ts">
import { type AdminUsage } from "~/utils/core/admin";
import { formatBytes, formatDuration, sourceLabel, toolLabel, type MetricCount } from "~/utils/core/metrics";
const admin = useAdminWorkspace();
const days = ref(30), usage = shallowRef<AdminUsage>(), loading = ref(false), problem = ref("");
const number = (value: number) => value.toLocaleString("en-US");
let version = 0;
async function load() {
  const current = ++version;
  loading.value = true; problem.value = "";
  try {
    const value = await admin.api(`/api/admin/usage?days=${days.value}`);
    if (current === version) usage.value = value;
  } catch (cause) { if (current === version) problem.value = (cause as Error).message; }
  finally { if (current === version) loading.value = false; }
}
watch(days, load, { immediate: true });
const tiles = computed(() => usage.value ? [
  { label: "Jobs", value: number(usage.value.total), detail: usage.value.total >= usage.value.days.length ? `about ${number(Math.round(usage.value.total / usage.value.days.length))} a day` : "fewer than one a day" },
  { label: "Accounts", value: number(usage.value.people), detail: "that ran a job" },
  { label: "Servers", value: number(usage.value.servers), detail: "direct messages count as one" },
  { label: "Data in", value: formatBytes(usage.value.inputBytes), detail: `${formatBytes(usage.value.outputBytes)} out` },
  { label: "Working time", value: formatDuration(usage.value.ms), detail: "spent on these jobs" },
] : []);
const plain = (key: string) => key;
const lists = computed(() => usage.value ? [
  { title: "Tools", items: usage.value.tools, label: toolLabel },
  { title: "Started by", items: usage.value.sources, label: sourceLabel },
  { title: "Input formats", items: usage.value.formats, label: plain },
].filter((list) => list.items.length) : []);
const share = (items: MetricCount[], count: number) => `${Math.max(2, (count / Math.max(...items.map((item) => item.count), 1)) * 100)}%`;
</script>
<template>
  <section aria-label="Usage">
    <div class="admin-bar">
      <UiSegment v-model="days" label="Days shown" :options="[[7, '7 days'], [30, '30 days'], [90, '90 days']]" />
      <p v-if="loading" class="message" role="status">Loading…</p>
    </div>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <template v-if="usage">
      <p v-if="!usage.total" class="message">Nothing was recorded in these days.</p>
      <template v-else>
        <dl class="figures">
          <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
        </dl>
        <AdminBars title="Recorded jobs per day" unit="job" :items="usage.days" />
        <div class="rankings">
          <div v-for="list in lists" :key="list.title">
            <h3>{{ list.title }}</h3>
            <ol>
              <li v-for="item in list.items" :key="item.key"><span>{{ list.label(item.key) }}</span><b>{{ number(item.count) }}</b><i :style="{ width: share(list.items, item.count) }" /></li>
            </ol>
          </div>
        </div>
      </template>
      <p class="footnote">Only records in the CMS are counted here. The public stats page also fills in the months for which no records were kept, so its totals are higher.</p>
    </template>
  </section>
</template>
