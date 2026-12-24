<script setup lang="ts">
import { formatBytes, formatDuration, sourceLabel, toolLabel, type MetricCount, type MetricSummary } from "~/utils/core/metrics";
const props = defineProps<{ title: string; summary: MetricSummary }>();
const number = (value: number) => value.toLocaleString("en-US");
const compact = (value: number) => new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const date = (value: string | null) => (value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "–");
// Under a shortened figure goes the exact one. Where the two would read the same, the date of the first job says more.
const exact = computed(() => {
  const full = number(props.summary.total);
  return full !== compact(props.summary.total) ? full : props.summary.first ? `since ${date(props.summary.first)}` : "in total";
});
const visits = computed(() => props.summary.tools.find((item) => item.key === "together")?.count ?? 0);
const sessions = computed(() => props.summary.tools.find((item) => item.key === "translate")?.count ?? 0);
const tiles = computed(() => [
  { label: "Jobs", value: compact(props.summary.total), detail: exact.value },
  ...(props.summary.servers !== undefined ? [{ label: "Servers", value: number(props.summary.servers), detail: props.summary.installs ? `installed, ${date(props.summary.installs.on)}` : "with at least one job" }] : []),
  ...(props.summary.members !== undefined ? [{ label: "People", value: compact(props.summary.members), detail: "accounts that ran a job" }] : []),
  { label: "Audio and video", value: formatDuration(props.summary.mediaMs), detail: "combined length" },
  { label: "Data in", value: formatBytes(props.summary.inputBytes), detail: `${formatBytes(props.summary.outputBytes)} out` },
  // Time in shared rooms is its own figure, never part of the audio and video length.
  ...(props.summary.roomMs > 0 ? [{ label: "Time in shared rooms", value: formatDuration(props.summary.roomMs), detail: `${number(visits.value)} ${visits.value === 1 ? "visit" : "visits"}` }] : []),
  ...(props.summary.translateMs > 0 ? [{ label: "Voice translation", value: formatDuration(props.summary.translateMs), detail: `${number(sessions.value)} ${sessions.value === 1 ? "session" : "sessions"}` }] : []),
]);
const plain = (key: string) => key;
const lists = computed(() => [
  { title: "Tools", items: props.summary.tools, label: toolLabel },
  { title: "Started by", items: props.summary.sources, label: sourceLabel },
  { title: "Input formats", items: props.summary.formats, label: plain },
  ...(props.summary.channels?.length ? [{ title: "Busiest channels", items: props.summary.channels, label: plain }] : []),
].filter((list) => list.items.length));
const share = (items: MetricCount[], count: number) => `${Math.max(2, (count / Math.max(...items.map((item) => item.count), 1)) * 100)}%`;

const peak = computed(() => Math.max(...props.summary.days.map((day) => day.count), 1));
const recent = computed(() => props.summary.days.reduce((sum, day) => sum + day.count, 0));
const shortDay = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const active = ref(-1);

const months = computed(() => props.summary.months ?? []);
const monthPeak = computed(() => Math.max(...months.value.map((month) => month.count), 1));
const monthName = (key: string, long = false) => new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-GB", long ? { month: "long", year: "numeric", timeZone: "UTC" } : { month: "short", timeZone: "UTC" });
const activeMonth = ref(-1);
const percent = (value: number, of: number) => `${(value / of) * 100}%`;
</script>
<template>
  <section class="usage" :aria-label="title">
    <p v-if="!summary.total" class="message">Nothing recorded yet.</p>
    <template v-else>
      <dl class="figures">
        <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
      </dl>

      <figure v-if="months.length > 1" class="chart">
        <figcaption>
          <strong>Jobs per month</strong>
          <span class="readout" role="status"><template v-if="activeMonth >= 0">{{ monthName(months[activeMonth]!.key, true) }}: {{ number(months[activeMonth]!.count) }}</template></span>
        </figcaption>
        <div class="bars bars-months" @mouseleave="activeMonth = -1">
          <button
            v-for="(month, index) in months"
            :key="month.key"
            type="button"
            :aria-label="`${monthName(month.key, true)}: ${number(month.count)} jobs`"
            @mouseenter="activeMonth = index"
            @focus="activeMonth = index"
            @blur="activeMonth = -1"
          >
            <i v-if="month.count" class="bar" :style="{ height: percent(month.count, monthPeak) }" />
            <span aria-hidden="true">{{ monthName(month.key) }}<b v-if="index === 0 || month.key.endsWith('-01')">{{ month.key.slice(0, 4) }}</b></span>
          </button>
        </div>
        <details><summary>Show as a table</summary>
          <table><thead><tr><th scope="col">Month</th><th scope="col">Jobs</th></tr></thead>
            <tbody><tr v-for="month in months" :key="month.key"><td>{{ month.key }}</td><td>{{ number(month.count) }}</td></tr></tbody></table>
        </details>
      </figure>

      <figure v-if="summary.days.length" class="chart">
        <figcaption>
          <strong>Last 30 days</strong>
          <span>{{ number(recent) }} jobs up to {{ date(summary.days.at(-1)!.key) }}</span>
          <span class="readout" role="status"><template v-if="active >= 0">{{ shortDay(summary.days[active]!.key) }}: {{ number(summary.days[active]!.count) }}</template></span>
        </figcaption>
        <div class="bars" @mouseleave="active = -1">
          <button v-for="(day, index) in summary.days" :key="day.key" type="button" :aria-label="`${shortDay(day.key)}: ${number(day.count)} jobs`" @mouseenter="active = index" @focus="active = index" @blur="active = -1">
            <i v-if="day.count" class="bar" :style="{ height: percent(day.count, peak) }" />
          </button>
        </div>
        <div class="axis" aria-hidden="true"><span>{{ shortDay(summary.days[0]!.key) }}</span><span>Busiest day: {{ number(peak) }}</span><span>{{ shortDay(summary.days.at(-1)!.key) }}</span></div>
        <details><summary>Show as a table</summary>
          <table><thead><tr><th scope="col">Day (UTC)</th><th scope="col">Jobs</th></tr></thead>
            <tbody><tr v-for="day in summary.days" :key="day.key"><td>{{ day.key }}</td><td>{{ number(day.count) }}</td></tr></tbody></table>
        </details>
      </figure>

      <div class="rankings">
        <div v-for="list in lists" :key="list.title">
          <h3>{{ list.title }}</h3>
          <ol>
            <li v-for="item in list.items" :key="item.key">
              <span>{{ list.label(item.key) }}</span><b>{{ number(item.count) }}</b>
              <i :style="{ width: share(list.items, item.count) }" />
            </li>
          </ol>
        </div>
      </div>
    </template>
  </section>
</template>
