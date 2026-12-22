<script setup lang="ts">
// The toolbox lives on the home page; old links keep working.
const route = useRoute();
await navigateTo({ path: "/", query: route.query }, { redirectCode: 301 });
</script>
<template><div /></template>
