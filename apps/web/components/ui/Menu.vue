<script setup lang="ts">
import { Menu } from "@ark-ui/vue/menu";
import { ChevronDown } from "lucide-vue-next";
defineProps<{
  label: string;
  items: readonly { id: string; label: string }[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ select: [id: string] }>();
</script>
<template>
  <Menu.Root :positioning="{ placement: 'bottom-end', gutter: 4 }" @select="emit('select', $event.value)">
    <Menu.Trigger class="button button-quiet" :disabled="disabled">
      {{ label }}<ChevronDown aria-hidden="true" />
    </Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner>
        <Menu.Content class="popup">
          <Menu.Item v-for="item in items" :key="item.id" class="popup-item" :value="item.id">
            {{ item.label }}
          </Menu.Item>
        </Menu.Content>
      </Menu.Positioner>
    </Teleport>
  </Menu.Root>
</template>
