<script setup lang="ts">
import { Combobox, createListCollection } from "@ark-ui/vue/combobox";
import { Check, ChevronsUpDown } from "lucide-vue-next";
export interface Server {
  id: string;
  name: string;
  icon?: string | null;
}
const model = defineModel<string>({ required: true });
const props = defineProps<{ servers: Server[]; loading?: boolean }>();
const search = ref("");
const shown = computed(() => {
  const text = search.value.trim().toLowerCase();
  return text
    ? props.servers.filter((server) => server.name.toLowerCase().includes(text))
    : props.servers;
});
const collection = computed(() =>
  createListCollection({
    items: shown.value,
    itemToValue: (server) => server.id,
    itemToString: (server) => server.name,
  }),
);
const current = computed(() =>
  props.servers.find((server) => server.id === model.value),
);
const initials = (name: string) =>
  name.split(/\s+/).map((word) => word[0]).join("").slice(0, 2).toUpperCase();
</script>
<template>
  <Combobox.Root
    class="server-picker"
    :collection="collection"
    :model-value="model ? [model] : []"
    :disabled="loading || !servers.length"
    :positioning="{ sameWidth: true, gutter: 4 }"
    open-on-click
    selection-behavior="replace"
    @update:model-value="model = $event[0] ?? ''"
    @input-value-change="search = $event.reason === 'input-change' ? $event.inputValue : ''"
    @open-change="$event.open && (search = '')"
  >
    <Combobox.Control class="server-control">
      <span class="server-icon" aria-hidden="true">
        <img v-if="current?.icon" :src="current.icon" alt="" width="24" height="24" />
        <template v-else-if="current">{{ initials(current.name) }}</template>
      </span>
      <Combobox.Input
        class="server-input"
        aria-label="Server"
        :placeholder="loading ? 'Loading servers…' : servers.length ? 'Choose a server' : 'No servers'"
      />
      <Combobox.Trigger class="server-trigger" aria-label="Show servers">
        <ChevronsUpDown aria-hidden="true" />
      </Combobox.Trigger>
    </Combobox.Control>
    <Teleport to="body">
      <Combobox.Positioner>
        <Combobox.Content class="popup">
          <Combobox.Empty class="popup-empty">No server by that name</Combobox.Empty>
          <Combobox.Item
            v-for="server in shown"
            :key="server.id"
            class="popup-item"
            :item="server"
          >
            <span class="server-icon" aria-hidden="true">
              <img v-if="server.icon" :src="server.icon" alt="" width="24" height="24" loading="lazy" />
              <template v-else>{{ initials(server.name) }}</template>
            </span>
            <Combobox.ItemText>{{ server.name }}</Combobox.ItemText>
            <Combobox.ItemIndicator><Check aria-hidden="true" /></Combobox.ItemIndicator>
          </Combobox.Item>
        </Combobox.Content>
      </Combobox.Positioner>
    </Teleport>
  </Combobox.Root>
</template>
