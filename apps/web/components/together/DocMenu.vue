<script setup lang="ts">
import { Menu } from "@ark-ui/vue/menu";
import { Check, ChevronRight } from "lucide-vue-next";
import type { DocEntry } from "~/utils/together/docEditor";

// A menu of editor choices. A choice with choices of its own opens beside it.
const props = defineProps<{ entry: DocEntry; nested?: boolean }>();
const chosen = (id: string) => props.entry.items?.find((item) => item.id === id)?.run?.();
</script>

<template>
  <Menu.Root
    :positioning="nested
      // On a narrow screen there is no room beside a menu, so the next one may lie over it.
      ? { placement: 'right-start', gutter: 2, overlap: true, fitViewport: true }
      : { placement: 'bottom-end', gutter: 4, fitViewport: true }"
    @select="chosen($event.value)"
  >
    <Menu.TriggerItem v-if="nested" class="popup-item">
      <component :is="entry.icon" v-if="entry.icon" aria-hidden="true" />
      <span>{{ entry.label }}</span>
      <ChevronRight aria-hidden="true" />
    </Menu.TriggerItem>
    <Menu.Trigger
      v-else
      class="icon-button"
      :aria-label="entry.label"
      :title="entry.label"
      :disabled="entry.off"
      :data-on="entry.on ? '' : undefined"
    >
      <component :is="entry.icon" aria-hidden="true" />
    </Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner>
        <Menu.Content class="popup doc-menu" :class="{ 'doc-swatches': entry.grid }">
          <template v-for="item in entry.items" :key="item.id">
            <Menu.Separator v-if="item.rule" class="doc-menu-rule" />
            <DocMenu v-if="item.items" :entry="item" nested />
            <Menu.Item
              v-else-if="item.colour"
              class="doc-swatch"
              :value="item.id"
              :aria-label="item.label"
              :title="item.label"
              :data-on="item.on ? '' : undefined"
              :style="{ '--colour': item.colour }"
            />
            <Menu.Item
              v-else
              class="popup-item"
              :value="item.id"
              :disabled="item.off"
              :data-on="item.on ? '' : undefined"
            >
              <component :is="item.icon" v-if="item.icon" aria-hidden="true" />
              <span>{{ item.label }}</span>
              <span v-if="item.keys || item.on" class="doc-menu-end">
                <kbd v-if="item.keys">{{ item.keys }}</kbd>
                <Check v-if="item.on" aria-hidden="true" />
              </span>
            </Menu.Item>
          </template>
        </Menu.Content>
      </Menu.Positioner>
    </Teleport>
  </Menu.Root>
</template>
