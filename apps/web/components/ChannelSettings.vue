<script setup lang="ts">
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
const symbol = (type: number) => (type === 2 || type === 13 ? "🔊" : type === 15 || type === 16 ? "💬" : "#");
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
    notice.value = "Saved. The bot uses the new settings right away.";
  } catch (error) { if (alive) failure.value = (error as Error).message; }
  finally { if (alive) pending.value = false; }
}
function discard() { if (loaded.value) show(loaded.value); notice.value = ""; }
watch(() => props.guildId, () => { loaded.value = undefined; void load(); }, { immediate: true });
</script>
<template>
  <section class="audio-style-panel channel-settings" aria-label="Automatic conversion settings" :aria-busy="pending">
    <div class="style-heading"><h3>Automatic conversion</h3><span v-if="loaded">{{ loaded.guild.name }}</span></div>
    <p class="setting-note">When someone posts an audio file, MPEG-V replies with a video. Choose where that happens. <code>/generate video</code> and the Generate Video message menu work everywhere, whatever you choose here.</p>
    <p v-if="pending && !loaded" class="setting-note" role="status">Loading this server's channels…</p>
    <template v-if="loaded">
      <label class="switch-row">
        <input v-model="server" type="checkbox" :disabled="!loaded.canManage || pending" />
        <span><strong>Convert audio automatically</strong><small>The server default, used by every channel without its own setting.</small></span>
      </label>
      <p v-if="!loaded.canManage" class="setting-note">Changing these settings requires the Manage Server permission.</p>
      <template v-else>
        <div class="channel-tools">
          <label>Find a channel<input v-model="filter" type="search" placeholder="Channel name" /></label>
          <label class="check"><input v-model="onlyChanged" type="checkbox" /> Only channels with their own setting ({{ overrides }})</label>
        </div>
        <ul class="channel-list">
          <template v-for="group in groups" :key="group.name">
            <li v-if="group.name" class="channel-category">{{ group.name }}</li>
            <li v-for="channel in group.channels" :key="channel.id" :class="{ changed: choices[channel.id] !== savedChoice(channel.id) }">
              <span class="channel-name"><span aria-hidden="true">{{ symbol(channel.type) }}</span>{{ channel.name }}<small v-if="channel.id === currentChannelId">This channel</small></span>
              <select v-model="choices[channel.id]" :disabled="pending" :aria-label="`Automatic conversion in ${channel.name}`">
                <option value="inherit">Server default ({{ server ? "on" : "off" }})</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </li>
          </template>
          <li v-if="!groups.length" class="channel-empty">{{ loaded.channels.length ? "No channels match." : "You cannot see any channels in this server." }}</li>
        </ul>
        <p class="setting-note">Threads and forum posts follow their channel. Only channels you can see are listed.</p>
        <div class="preference-controls">
          <button class="button button-small" :disabled="!dirty || pending" @click="save">{{ pending ? "Please wait…" : "Save changes" }}</button>
          <button class="text-button" :disabled="!dirty || pending" @click="discard">Discard changes</button>
          <button class="text-button" :disabled="pending" @click="load">Reload</button>
        </div>
      </template>
    </template>
    <p v-if="notice" class="setting-note" role="status">{{ notice }}</p>
    <p v-if="failure" class="error-message" role="alert">{{ failure }} <button v-if="!loaded" class="text-button" :disabled="pending" @click="load">Try again</button></p>
  </section>
</template>
