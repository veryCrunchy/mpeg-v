<script setup lang="ts">
import { Hash, Megaphone, MessagesSquare, Search, Volume2 } from "lucide-vue-next";
import type { GuildChannelSettings } from "~/utils/core/channelSettings";
interface Channel { id: string; name: string; type: number; category: string | null }
interface Loaded { guild: { id: string; name: string }; canManage: boolean; channels: Channel[]; settings: GuildChannelSettings }
type Choice = "inherit" | "on" | "off";
const props = defineProps<{
  guildId: string;
  currentChannelId?: string;
  request: (path: string, method?: string, body?: unknown) => Promise<Loaded>;
}>();
const loaded = shallowRef<Loaded>();
const server = ref(true), choices = ref<Record<string, Choice>>({});
const filter = ref(""), onlyChanged = ref(false);
const pending = ref(false), notice = ref(""), failure = ref("");
let alive = true, version = 0;
onBeforeUnmount(() => { alive = false; });
const path = computed(() => `/api/channel-settings?guildId=${encodeURIComponent(props.guildId)}`);
const savedChoice = (id: string): Choice => {
  const value = loaded.value?.settings.channels[id]?.autoConvert;
  return value === undefined ? "inherit" : value ? "on" : "off";
};
const savedServer = computed(() => loaded.value?.settings.server.autoConvert ?? true);
function show(value: Loaded) {
  loaded.value = value;
  server.value = value.settings.server.autoConvert ?? true;
  choices.value = Object.fromEntries(value.channels.map((channel) => [channel.id, savedChoice(channel.id)]));
}
const changed = computed(() => (loaded.value?.channels ?? []).filter((channel) => choices.value[channel.id] !== savedChoice(channel.id)));
const dirty = computed(() => server.value !== savedServer.value || changed.value.length > 0);
const groups = computed(() => {
  const text = filter.value.trim().toLowerCase(), result: { name: string; channels: Channel[] }[] = [];
  for (const channel of loaded.value?.channels ?? []) {
    if (text && !channel.name.toLowerCase().includes(text)) continue;
    if (onlyChanged.value && choices.value[channel.id] === "inherit") continue;
    const name = channel.category ?? "";
    const group = result.at(-1)?.name === name ? result.at(-1)! : result[result.push({ name, channels: [] }) - 1]!;
    group.channels.push(channel);
  }
  return result;
});
const overrides = computed(() => Object.values(choices.value).filter((value) => value !== "inherit").length);
const symbol = (type: number) => (type === 2 || type === 13 ? Volume2 : type === 15 || type === 16 ? MessagesSquare : type === 5 ? Megaphone : Hash);
const modes: [Choice, string][] = [["inherit", "Default"], ["on", "On"], ["off", "Off"]];
const scopes = computed<[boolean, string][]>(() => [[false, "All channels"], [true, `Overridden (${overrides.value})`]]);
async function load() {
  if (!props.guildId || pending.value) return;
  const current = ++version;
  pending.value = true; failure.value = ""; notice.value = "";
  try { const value = await props.request(path.value); if (alive && current === version) show(value); }
  catch (error) { if (alive && current === version) { loaded.value = undefined; failure.value = (error as Error).message; } }
  finally { if (alive) pending.value = false; }
}
async function save() {
  if (!loaded.value || !dirty.value || pending.value) return;
  const current = ++version;
  pending.value = true; failure.value = ""; notice.value = "";
  try {
    const entries = changed.value.map((channel) => [channel.id, { autoConvert: choices.value[channel.id] === "inherit" ? null : choices.value[channel.id] === "on" }] as const);
    let value: Loaded | undefined;
    // The service accepts 100 channels per request.
    for (let index = 0; index < Math.max(entries.length, 1); index += 100) {
      value = await props.request(path.value, "PATCH", { changes: {
        ...(index === 0 && server.value !== savedServer.value ? { server: { autoConvert: server.value } } : {}),
        channels: Object.fromEntries(entries.slice(index, index + 100)),
      } });
    }
    if (!alive || current !== version || !value) return;
    show(value);
    notice.value = "Saved.";
  } catch (error) { if (alive) failure.value = (error as Error).message; }
  finally { if (alive) pending.value = false; }
}
function discard() { if (loaded.value) show(loaded.value); notice.value = ""; }
watch(() => props.guildId, () => { loaded.value = undefined; void load(); }, { immediate: true });
</script>
<template>
  <section class="channel-settings" aria-label="Automatic conversion" :aria-busy="pending">
    <p v-if="pending && !loaded" class="message" role="status">Loading channels…</p>
    <template v-if="loaded">
      <div class="panel-head">
        <h2>{{ loaded.guild.name }}</h2>
        <UiSwitch v-model="server" :disabled="!loaded.canManage || pending">Convert posted audio to video</UiSwitch>
      </div>
      <p v-if="!loaded.canManage" class="message">You need Manage Server to change this.</p>
      <template v-else>
        <div class="channel-tools">
          <label class="search"><Search aria-hidden="true" /><input v-model="filter" type="search" aria-label="Find a channel" placeholder="Find a channel" /></label>
          <UiSegment v-model="onlyChanged" label="Which channels to list" :options="scopes" />
        </div>
        <ul class="channel-list">
          <template v-for="group in groups" :key="group.name">
            <li v-if="group.name" class="channel-category">{{ group.name }}</li>
            <li v-for="channel in group.channels" :key="channel.id" :class="{ changed: choices[channel.id] !== savedChoice(channel.id) }">
              <span class="channel-name"><component :is="symbol(channel.type)" aria-hidden="true" />{{ channel.name }}<small v-if="channel.id === currentChannelId">here</small></span>
              <UiSegment
                :model-value="choices[channel.id] ?? 'inherit'"
                :label="`Automatic conversion in ${channel.name}`"
                :options="modes"
                :disabled="pending"
                @update:model-value="choices[channel.id] = $event"
              />
            </li>
          </template>
          <li v-if="!groups.length" class="channel-empty">{{ loaded.channels.length ? "No channels match." : "No channels you can see." }}</li>
        </ul>
        <div class="save-bar">
          <button class="button button-primary" :disabled="!dirty || pending" @click="save">{{ pending ? "Saving…" : "Save" }}</button>
          <button class="button button-quiet" :disabled="!dirty || pending" @click="discard">Discard</button>
          <span v-if="notice" class="message" role="status">{{ notice }}</span>
          <span class="save-note">Default follows the switch above ({{ server ? "on" : "off" }}). Commands work in every channel.</span>
        </div>
      </template>
    </template>
    <p v-if="failure" class="message error" role="alert">{{ failure }} <button v-if="!loaded" class="button button-quiet" :disabled="pending" @click="load">Try again</button></p>
  </section>
</template>
