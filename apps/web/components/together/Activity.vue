<script setup lang="ts">
/**
 * The shared room of the Discord call this Activity runs in. Signs the person
 * in with Discord, then joins the room of this Activity instance.
 */
const workspace = useDiscordWorkspace();
const { connected, connecting } = workspace;
const ticket = useTogetherTicket(workspace.api);
const problem = ref("");
async function connect() {
  problem.value = "";
  try {
    await workspace.prepare();
    await workspace.connect();
  } catch (error) {
    problem.value = error instanceof Error ? error.message : "Could not connect to Discord.";
  }
}
onMounted(connect);
</script>
<template>
  <TogetherRoom v-if="connected" :ticket="ticket" :send="workspace.send" :invite="workspace.invite" />
  <p v-else class="together together-wait" :class="{ error: problem }" role="status">
    <template v-if="problem">
      {{ problem }}
      <button type="button" class="button" :disabled="connecting" @click="connect">Try again</button>
    </template>
    <template v-else>Connecting…</template>
  </p>
</template>
