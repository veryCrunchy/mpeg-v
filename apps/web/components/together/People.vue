<script setup lang="ts">
import { Menu } from "@ark-ui/vue/menu";
import type { RoomItem } from "~/utils/together/model";
import type { TogetherPerson } from "~/utils/together/protocol";
const props = defineProps<{
  people: { user: TogetherPerson; view: string }[];
  items: RoomItem[];
}>();
/** Go to what someone has open. */
const emit = defineEmits<{ go: [id: string] }>();
const SHOWN = 4;
const titleOf = (id: string) => props.items.find((item) => item.id === id)?.title ?? "";
function go(userId: string) {
  const view = props.people.find((entry) => entry.user.id === userId)?.view;
  if (view && titleOf(view)) emit("go", view);
}
</script>
<template>
  <span v-if="!people.length" class="connection together-alone">Only you</span>
  <Menu.Root
    v-else
    :positioning="{ placement: 'bottom-end', gutter: 4 }"
    @select="go($event.value)"
  >
    <Menu.Trigger class="together-people" :aria-label="`${people.length + 1} people here`">
      <TogetherFace v-for="entry in people.slice(0, SHOWN)" :key="entry.user.id" :person="entry.user" />
      <span v-if="people.length > SHOWN" class="together-more">+{{ people.length - SHOWN }}</span>
    </Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner>
        <Menu.Content class="popup together-people-list">
          <Menu.Item
            v-for="entry in people"
            :key="entry.user.id"
            class="popup-item"
            :value="entry.user.id"
            :disabled="!titleOf(entry.view)"
          >
            <TogetherFace :person="entry.user" />
            <span class="together-person">{{ entry.user.name }}</span>
            <small>{{ titleOf(entry.view) }}</small>
          </Menu.Item>
        </Menu.Content>
      </Menu.Positioner>
    </Teleport>
  </Menu.Root>
</template>
