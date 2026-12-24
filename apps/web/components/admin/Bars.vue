<script setup lang="ts">
import { counted } from "~/utils/core/admin";
const props = defineProps<{ title: string; unit: string; items: { key: string; count: number }[] }>();
const number = (value: number) => value.toLocaleString("en-US");
const day = (key: string) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const peak = computed(() => Math.max(...props.items.map((item) => item.count), 1));
const total = computed(() => props.items.reduce((sum, item) => sum + item.count, 0));
const active = ref(-1);
</script>
<template>
  <figure v-if="items.length" class="chart">
    <figcaption>
      <strong>{{ title }}</strong>
      <span>{{ counted(total, unit) }}</span>
      <span class="readout" role="status"><template v-if="active >= 0">{{ day(items[active]!.key) }}: {{ number(items[active]!.count) }}</template></span>
    </figcaption>
    <div class="bars" @mouseleave="active = -1">
      <button v-for="(item, index) in items" :key="item.key" type="button" :aria-label="`${day(item.key)}: ${counted(item.count, unit)}`" @mouseenter="active = index" @focus="active = index" @blur="active = -1">
        <i v-if="item.count" class="bar" :style="{ height: `${(item.count / peak) * 100}%` }" />
      </button>
    </div>
    <div class="axis" aria-hidden="true"><span>{{ day(items[0]!.key) }}</span><span>Busiest day: {{ number(peak) }}</span><span>{{ day(items.at(-1)!.key) }}</span></div>
    <details><summary>Show as a table</summary>
      <table><thead><tr><th scope="col">Day (UTC)</th><th scope="col">{{ unit }}s</th></tr></thead>
        <tbody><tr v-for="item in items" :key="item.key"><td>{{ item.key }}</td><td>{{ number(item.count) }}</td></tr></tbody></table>
    </details>
  </figure>
</template>
