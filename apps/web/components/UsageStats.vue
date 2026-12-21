<script setup lang="ts">
import { formatBytes, formatDuration, type MetricCount, type MetricSummary } from "~/utils/core/metrics";
const props = defineProps<{ title: string; summary: MetricSummary }>();
const number = (value: number) => value.toLocaleString("en-US");
const compact = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const date = (value: string | null) => (value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "–");
const tiles = computed(() => [
  { label: "Jobs", value: compact(props.summary.total), detail: number(props.summary.total) },
  ...(props.summary.servers !== undefined ? [{ label: "Servers", value: compact(props.summary.servers), detail: number(props.summary.servers) }] : []),
  ...(props.summary.members !== undefined ? [{ label: "People", value: compact(props.summary.members), detail: number(props.summary.members) }] : []),
  { label: "Audio and video handled", value: formatDuration(props.summary.mediaMs), detail: "combined length" },
  { label: "Data in", value: formatBytes(props.summary.inputBytes), detail: `${formatBytes(props.summary.outputBytes)} out` },
]);
const names: Record<string, string> = { auto: "Automatic", menu: "Message menu", slash: "Slash command", button: "Button", "audio-to-video": "Audio to video" };
const label = (key: string) => names[key] ?? key;
const lists = computed(() => [
  { title: "Tools", items: props.summary.tools },
  { title: "Started by", items: props.summary.sources },
  { title: "Input formats", items: props.summary.formats },
  ...(props.summary.channels?.length ? [{ title: "Busiest channels", items: props.summary.channels }] : []),
].filter((list) => list.items.length));
const share = (items: MetricCount[], count: number) => `${Math.max(2, (count / Math.max(...items.map((item) => item.count), 1)) * 100)}%`;
const peak = computed(() => Math.max(...props.summary.days.map((day) => day.count), 1));
const recent = computed(() => props.summary.days.reduce((sum, day) => sum + day.count, 0));
const shortDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const active = ref(-1);
</script>
<template>
  <section class="usage-stats" :aria-label="title">
    <div class="style-heading"><h3>{{ title }}</h3><span v-if="summary.total">{{ date(summary.first) }} to {{ date(summary.last) }}</span></div>
    <p v-if="!summary.total" class="setting-note">Nothing has been recorded yet.</p>
    <template v-else>
      <dl class="stat-tiles">
        <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
      </dl>
      <figure v-if="summary.days.length" class="day-chart">
        <figcaption><strong>{{ number(recent) }} jobs</strong> in the 30 days up to {{ date(summary.last) }}<span v-if="active >= 0" role="status"> · {{ shortDay(summary.days[active]!.key) }}: {{ number(summary.days[active]!.count) }}</span></figcaption>
        <div class="day-bars" @mouseleave="active = -1">
          <button v-for="(day, index) in summary.days" :key="day.key" type="button" :aria-label="`${shortDay(day.key)}: ${number(day.count)} jobs`" :title="`${shortDay(day.key)}: ${number(day.count)} jobs`" @mouseenter="active = index" @focus="active = index" @blur="active = -1">
            <i :style="{ height: day.count ? `${Math.max(3, (day.count / peak) * 100)}%` : '0' }" />
          </button>
        </div>
        <div class="day-axis" aria-hidden="true"><span>{{ shortDay(summary.days[0]!.key) }}</span><span>Busiest day: {{ number(peak) }}</span><span>{{ shortDay(summary.days.at(-1)!.key) }}</span></div>
        <details><summary>Show as a table</summary>
          <table><thead><tr><th scope="col">Day (UTC)</th><th scope="col">Jobs</th></tr></thead>
            <tbody><tr v-for="day in summary.days" :key="day.key"><td>{{ day.key }}</td><td>{{ number(day.count) }}</td></tr></tbody></table>
        </details>
      </figure>
      <div class="stat-lists">
        <div v-for="list in lists" :key="list.title">
          <h4>{{ list.title }}</h4>
          <ol>
            <li v-for="item in list.items" :key="item.key">
              <span>{{ label(item.key) }}</span><b>{{ number(item.count) }}</b>
              <i :style="{ width: share(list.items, item.count) }" />
            </li>
          </ol>
        </div>
      </div>
    </template>
  </section>
</template>
