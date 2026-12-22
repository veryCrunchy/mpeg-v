<script setup lang="ts">
import { resolveAudioVideo, videoSizes, type AudioVideoSettings, type PreferenceRecord } from "~/utils/core/audioVideo";
interface SavedPreferences { personal: PreferenceRecord; server: PreferenceRecord | null; canManageServer: boolean; effective: AudioVideoSettings }
const model = defineModel<AudioVideoSettings>({ required: true });
const props = defineProps<{ connected: boolean; disabled: boolean; guildId: string; /** Set when the look is already shown live elsewhere. */ plain?: boolean; request: (method?: string, body?: unknown) => Promise<SavedPreferences> }>();
const target = ref<"device" | "user" | "guild">("device"), pending = ref(false), notice = ref(""), failure = ref("");
const saved = shallowRef<SavedPreferences>();
const storageKey = "mpeg-v.audio-video.v1";
let alive = true;
let connectionVersion = 0;
onBeforeUnmount(() => { alive = false; });
function deviceSettings() {
  const raw = localStorage.getItem(storageKey);
  return resolveAudioVideo(raw ? JSON.parse(raw) : undefined);
}
function useSaved() {
  failure.value = ""; notice.value = "";
  try {
    if (target.value === "device") model.value = deviceSettings();
    else if (saved.value) model.value = target.value === "guild" ? resolveAudioVideo(saved.value.server?.values) : resolveAudioVideo(saved.value.server?.values, saved.value.personal.values);
  } catch { failure.value = "Saved settings could not be read. Reset to start fresh."; }
}
async function reload() {
  if (!props.connected || pending.value) return;
  pending.value = true; failure.value = "";
  const version = connectionVersion;
  try { const value = await props.request(); if (alive && version === connectionVersion && props.connected) { saved.value = value; if (target.value !== "device") useSaved(); } }
  catch (error) { if (alive) failure.value = (error as Error).message; }
  finally { if (alive) pending.value = false; }
}
async function persist(reset = false) {
  failure.value = ""; notice.value = "";
  if (pending.value || props.disabled) return;
  pending.value = true;
  const version = connectionVersion;
  try {
    if (target.value === "device") {
      if (reset) { localStorage.removeItem(storageKey); model.value = resolveAudioVideo(); }
      else localStorage.setItem(storageKey, JSON.stringify(resolveAudioVideo(model.value)));
    } else {
      if (!saved.value) throw new Error("Reload saved settings before making changes.");
      const record = target.value === "user" ? saved.value.personal : saved.value.server;
      const result = await props.request(reset ? "DELETE" : "PATCH", { scope: target.value, revision: record?.revision ?? null, changes: model.value });
      if (!alive || version !== connectionVersion || !props.connected) return;
      saved.value = result;
      useSaved();
    }
    notice.value = reset ? "Reset." : "Saved.";
  } catch (error) { if (alive) failure.value = (error as Error).message; }
  finally { if (alive) pending.value = false; }
}
onMounted(() => { useSaved(); if (props.connected) { target.value = "user"; void reload(); } });
watch(() => props.connected, connected => { connectionVersion++; saved.value = undefined; target.value = connected ? "user" : "device"; if (connected) void reload(); else useSaved(); });
watch(target, useSaved);
const styles: [AudioVideoSettings["visualization"], string][] = [["wave", "Wave"], ["filled", "Filled"], ["dots", "Dots"], ["bars", "Bars"], ["classic", "Classic"]];
const sizes: [AudioVideoSettings["size"], string][] = [["compact", "Compact"], ["standard", "Standard"], ["wide", "Wide"]];
const rates: [AudioVideoSettings["fps"], string][] = [[15, "15"], [24, "24"], [30, "30"]];
const bitrates: [AudioVideoSettings["bitrate"], string][] = [[64, "64"], [128, "128"], [192, "192"], [256, "256"]];
const colours = ["#ff7810", "#ff66e0", "#7a7dff", "#f0f0e9", "#3ddc97", "#4cc9f0", "#ffd166", "#ef476f"];
const grounds = ["#101313", "#171919", "#000000", "#1c1e52", "#3a1240", "#42200a", "#f4f3ee", "#ffffff"];
const targets = computed(() => [
  ["device", "This device"] as ["device", string],
  ...(props.connected ? [["user", "My Discord account"] as ["user", string]] : []),
  ...(props.connected && props.guildId && saved.value?.canManageServer ? [["guild", "This server"] as ["guild", string]] : []),
]);
</script>
<template>
  <fieldset class="style-options" :disabled="disabled || pending">
    <legend class="sr-only">Video look</legend>
    <LookSample v-if="!plain" :look="model" label="Preview of the video look" />
    <div class="row"><span>Style</span><UiSegment v-model="model.visualization" label="Style" :options="styles" /></div>
    <div class="row"><span>Colour</span><UiColor v-model="model.color" label="Colour" :swatches="colours" /></div>
    <div class="row"><span>Background</span><UiColor v-model="model.background" label="Background" :swatches="grounds" /></div>
    <div class="row"><span>Size</span><UiSegment v-model="model.size" label="Video size" :options="sizes" /><small>{{ videoSizes[model.size].join(" × ") }}</small></div>
    <div class="row"><span>Frame rate</span><UiSegment v-model="model.fps" label="Frames per second" :options="rates" /><small>fps</small></div>
    <div class="row"><span>Bitrate</span><UiSegment v-model="model.bitrate" label="Audio bitrate in kbps" :options="bitrates" /><small>kbps</small></div>
    <div class="row defaults">
      <span>Defaults</span>
      <UiSelect v-model="target" label="Where to save defaults" :options="targets" />
      <button type="button" class="button button-quiet" :disabled="target !== 'device' && !saved" @click="persist()">{{ pending ? "Saving…" : "Save" }}</button>
      <button type="button" class="button button-quiet" :disabled="target !== 'device' && !saved" @click="persist(true)">Reset</button>
    </div>
    <p v-if="notice" class="message" role="status">{{ notice }}</p>
    <p v-if="failure" class="message error" role="alert">{{ failure }}</p>
  </fieldset>
</template>
