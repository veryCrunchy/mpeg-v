<script setup lang="ts">
import type { AdminBalanceItem } from "~/utils/core/admin";
const props = defineProps<{ title: string; up: string; down: string; items: AdminBalanceItem[] }>();
const number = (value: number) => value.toLocaleString("en-US");
// A key is a day, or a month as YYYY-MM.
const day = (key: string) => key.length === 7
  ? new Date(`${key}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })
  : new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const monthly = computed(() => props.items[0]?.key.length === 7);
const each = computed(() => (monthly.value ? "month" : props.items.some((item) => item.until) ? "week" : "day"));
const span = (item: AdminBalanceItem) => (item.until ? `${day(item.key)} to ${day(item.until)}` : day(item.key));
const most = computed(() => ({
  up: Math.max(...props.items.map((item) => item.up), 0),
  down: Math.max(...props.items.map((item) => item.down), 0),
}));
const active = ref(-1);
// Both halves share one scale: a bar's height is its part of the tallest in its half, and each half gets room for its tallest.
const part = (value: number, of: number) => `${of ? (value / of) * 100 : 0}%`;
</script>
<template>
  <figure v-if="items.length" class="chart">
    <figcaption>
      <strong>{{ title }}</strong>
      <span class="legend"><span><i class="swatch swatch-up" />{{ up }}</span><span><i class="swatch swatch-down" />{{ down }}</span></span>
      <span class="readout" role="status"><template v-if="active >= 0">{{ span(items[active]!) }}: {{ number(items[active]!.up) }} {{ up.toLowerCase() }}, {{ number(items[active]!.down) }} {{ down.toLowerCase() }}</template></span>
    </figcaption>
    <p v-if="!most.up && !most.down" class="message balance-empty">Nothing recorded in this period.</p>
    <div v-else class="balance" @mouseleave="active = -1">
      <button
        v-for="(item, index) in items"
        :key="item.key"
        type="button"
        :aria-label="`${span(item)}: ${number(item.up)} ${up.toLowerCase()}, ${number(item.down)} ${down.toLowerCase()}`"
        @mouseenter="active = index"
        @focus="active = index"
        @blur="active = -1"
      >
        <span class="balance-up" :style="{ flexGrow: most.up }"><i v-if="item.up" :style="{ height: part(item.up, most.up) }" /></span>
        <span class="balance-down" :style="{ flexGrow: most.down }"><i v-if="item.down" :style="{ height: part(item.down, most.down) }" /></span>
      </button>
    </div>
    <div class="axis" aria-hidden="true"><span>{{ day(items[0]!.key) }}</span><span>One bar a {{ each }}</span><span>{{ day(items.at(-1)!.until ?? items.at(-1)!.key) }}</span></div>
    <details><summary>Show as a table</summary>
      <table><thead><tr><th scope="col">{{ each === "month" ? "Month" : each === "week" ? "Week from (UTC)" : "Day (UTC)" }}</th><th scope="col">{{ up }}</th><th scope="col">{{ down }}</th><th scope="col">Net</th></tr></thead>
        <tbody><tr v-for="item in items" :key="item.key"><td>{{ item.key }}</td><td>{{ number(item.up) }}</td><td>{{ number(item.down) }}</td><td>{{ item.up - item.down > 0 ? "+" : "" }}{{ number(item.up - item.down) }}</td></tr></tbody></table>
    </details>
  </figure>
</template>
