<script setup lang="ts">
import { RotateCcw } from "lucide-vue-next";
import { defaultAudioVideo, resolveAudioVideo, videoSizes, type AudioVideoSettings, type PreferenceRecord } from "~/utils/core/audioVideo";
/**
 * The saved audio-to-video look of one account (`scope="user"`) or one server
 * (`scope="guild"`, with `guildId`). A value that is not set here follows the
 * layer below: the server's look for an account, the built-in look for a server.
 */
interface Saved { personal: PreferenceRecord; server: PreferenceRecord | null; canManageServer: boolean; effective: AudioVideoSettings }
type Key = keyof AudioVideoSettings;
type Value = string | number;
const props = defineProps<{
  scope: "user" | "guild";
  /** Required for `guild`. With `user`, the server whose look sits below the account's. */
  guildId?: string;
  request: (path: string, method?: string, body?: unknown) => Promise<any>;
}>();
const emit = defineEmits<{ saved: [value: Saved] }>();
const loaded = shallowRef<Saved>();
const draft = ref<Partial<AudioVideoSettings>>({});
const pending = ref(false), notice = ref(""), failure = ref("");
let alive = true, version = 0;
onBeforeUnmount(() => { alive = false; });
const path = computed(() => `/api/preferences${props.guildId ? `?guildId=${encodeURIComponent(props.guildId)}` : ""}`);
const record = computed(() => (props.scope === "user" ? loaded.value?.personal : loaded.value?.server));
const saved = computed<Partial<AudioVideoSettings>>(() => record.value?.values ?? {});
const below = computed<AudioVideoSettings>(() => {
  if (props.scope === "guild") return defaultAudioVideo;
  try { return resolveAudioVideo(loaded.value?.server?.values); } catch { return defaultAudioVideo; }
});
const look = computed<AudioVideoSettings>(() => ({ ...below.value, ...draft.value }));
const keys = Object.keys(defaultAudioVideo) as Key[];
const changed = computed(() => keys.filter((key) => draft.value[key] !== saved.value[key]));
const editable = computed(() => props.scope === "user" || Boolean(loaded.value?.canManageServer));
const locked = computed(() => !editable.value || pending.value);
const rows: { key: Key; name: string; unit?: () => string; options?: readonly (readonly [Value, string])[]; swatches?: string[] }[] = [
  { key: "visualization", name: "Style", options: [["wave", "Wave"], ["filled", "Filled"], ["dots", "Dots"], ["bars", "Bars"], ["classic", "Classic"]] },
  { key: "color", name: "Colour", swatches: ["#ff7810", "#ff66e0", "#7a7dff", "#f0f0e9", "#3ddc97", "#4cc9f0", "#ffd166", "#ef476f"] },
  { key: "background", name: "Background", swatches: ["#101313", "#171919", "#000000", "#1c1e52", "#3a1240", "#42200a", "#f4f3ee", "#ffffff"] },
  { key: "size", name: "Size", unit: () => videoSizes[look.value.size].join(" × "), options: [["compact", "Compact"], ["standard", "Standard"], ["wide", "Wide"]] },
  { key: "fps", name: "Frame rate", unit: () => "fps", options: [[15, "15"], [24, "24"], [30, "30"]] },
  { key: "bitrate", name: "Bitrate", unit: () => "kbps", options: [[64, "64"], [128, "128"], [192, "192"], [256, "256"]] },
];
function set(key: Key, value: Value) {
  // Picking what the layer below already gives leaves the value unset.
  if (draft.value[key] === value || (draft.value[key] === undefined && below.value[key] === value)) return;
  draft.value = { ...draft.value, [key]: value };
  notice.value = "";
}
function clear(key: Key) {
  const { [key]: _removed, ...rest } = draft.value;
  draft.value = rest;
  notice.value = "";
}
function show(value: Saved) {
  loaded.value = value;
  draft.value = { ...(props.scope === "user" ? value.personal : value.server)?.values };
}
async function load() {
  if (props.scope === "guild" && !props.guildId) return;
  const current = ++version;
  pending.value = true; failure.value = ""; notice.value = "";
  try { const value = await props.request(path.value); if (alive && current === version) show(value); }
  catch (error) { if (alive && current === version) failure.value = (error as Error).message; }
  finally { if (alive && current === version) pending.value = false; }
}
async function save() {
  if (!loaded.value || !changed.value.length || pending.value) return;
  const current = ++version;
  pending.value = true; failure.value = ""; notice.value = "";
  try {
    // An unset value is sent as null, which removes it from the saved look.
    const changes = Object.fromEntries(changed.value.map((key) => [key, draft.value[key] ?? null]));
    const value: Saved = await props.request(path.value, "PATCH", { scope: props.scope, revision: record.value?.revision ?? null, changes });
    if (!alive || current !== version) return;
    show(value);
    notice.value = "Saved.";
    emit("saved", value);
  } catch (error) { if (alive && current === version) failure.value = (error as Error).message; }
  finally { if (alive && current === version) pending.value = false; }
}
function discard() { draft.value = { ...saved.value }; notice.value = ""; }
function reset() { draft.value = {}; notice.value = ""; }
watch(() => [props.scope, props.guildId], () => { loaded.value = undefined; void load(); }, { immediate: true });
</script>
<template>
  <section class="look-settings" :aria-label="scope === 'user' ? 'Your look' : 'Server look'" :aria-busy="pending">
    <div class="panel-head">
      <h2>{{ scope === "user" ? "Your look" : "Server look" }}</h2>
      <button v-if="loaded && editable" type="button" class="button button-quiet" :disabled="pending || !Object.keys(draft).length" @click="reset">Reset all</button>
    </div>
    <p v-if="pending && !loaded" class="message" role="status">Loading…</p>
    <div v-if="loaded" class="look-body">
      <p class="message">
        <template v-if="!editable">You need Manage Server to change this.</template>
        <template v-else-if="scope === 'guild'">Audio-to-video starts from this for everyone here. A member's own look wins.</template>
        <template v-else>For audio you turn into video. Unset values follow the server, then the built-in look.</template>
      </p>
      <LookSample :look="look" />
      <div v-for="row in rows" :key="row.key" class="row">
        <span>{{ row.name }}<small v-if="row.unit">{{ row.unit() }}</small></span>
        <UiSegment v-if="row.options" :model-value="look[row.key] as Value" :label="row.name" :options="row.options" :disabled="locked" @update:model-value="set(row.key, $event)" />
        <UiColor v-else :model-value="String(look[row.key])" :label="row.name" :swatches="row.swatches ?? []" :disabled="locked" @update:model-value="set(row.key, $event)" />
        <button v-if="draft[row.key] !== undefined && editable" type="button" class="icon-button" :aria-label="`${row.name}: use the default`" title="Use the default" :disabled="pending" @click="clear(row.key)"><RotateCcw aria-hidden="true" /></button>
      </div>
      <div v-if="editable" class="save-bar">
        <button type="button" class="button button-primary" :disabled="!changed.length || pending" @click="save">{{ pending ? "Saving…" : "Save" }}</button>
        <button type="button" class="button button-quiet" :disabled="!changed.length || pending" @click="discard">Discard</button>
        <span v-if="notice" class="message" role="status">{{ notice }}</span>
      </div>
    </div>
    <p v-if="failure" class="message error" role="alert">{{ failure }} <button type="button" class="button button-quiet" :disabled="pending" @click="load">Reload</button></p>
  </section>
</template>
