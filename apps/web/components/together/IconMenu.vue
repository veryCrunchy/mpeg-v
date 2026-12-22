<script setup lang="ts">
import type { Component } from "vue";
import { Menu } from "@ark-ui/vue/menu";
defineProps<{
  label: string;
  icon: Component;
  items: readonly { id: string; label: string; icon?: Component; disabled?: boolean }[];
  disabled?: boolean;
}>();
const emit = defineEmits<{ select: [id: string] }>();
</script>
<template>
  <Menu.Root :positioning="{ placement: 'bottom-end', gutter: 4 }" @select="emit('select', $event.value)">
    <Menu.Trigger class="icon-button" :aria-label="label" :title="label" :disabled="disabled">
      <component :is="icon" aria-hidden="true" />
    </Menu.Trigger>
    <Teleport to="body">
      <Menu.Positioner>
        <Menu.Content class="popup">
          <Menu.Item
            v-for="item in items"
            :key="item.id"
            class="popup-item"
            :value="item.id"
            :disabled="item.disabled"
          >
            <component :is="item.icon" v-if="item.icon" aria-hidden="true" />{{ item.label }}
          </Menu.Item>
        </Menu.Content>
      </Menu.Positioner>
    </Teleport>
  </Menu.Root>
</template>
