<script setup lang="ts">
const props = defineProps<{ scope: "user" | "guild"; id?: string }>();
const admin = useAdminWorkspace();
const profile = computed(() =>
  props.id ? admin.names[props.scope === "user" ? "users" : "guilds"][props.id] : undefined,
);
</script>
<template>
  <span v-if="!id" class="who-none">–</span>
  <button v-else type="button" class="who" :title="`${scope === 'user' ? 'Account' : 'Server'} ${id}`" @click="admin.inspect(scope, id)">
    <img v-if="profile?.image" :src="profile.image" alt="" width="20" height="20" loading="lazy" />
    <span :class="{ mono: !profile }">{{ profile?.name ?? id }}</span>
  </button>
</template>
