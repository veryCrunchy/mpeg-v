<script setup lang="ts">
/**
 * Whether the usage totals of one account (`scope="user"`) or one server
 * (`scope="guild"`, with `guildId`) can be viewed by anyone with the link,
 * and, for an account, whether tools run on its own device are counted.
 */
import { writeUsageChoice } from "~/utils/usageChoice";
interface Sharing { public: boolean; deviceTools?: boolean }
const props = defineProps<{
  scope: "user" | "guild";
  guildId?: string;
  request: (path: string, method?: string, body?: unknown) => Promise<any>;
  /** Options the host has already loaded. Left out, the component loads them. */
  options?: Sharing;
  heading?: string;
  /** Start of the shared link. Defaults to the address this page is on. */
  origin?: string;
  /** Show the sharing choice only, where the page is about who sees the totals. */
  sharingOnly?: boolean;
}>();
const emit = defineEmits<{ change: [options: Sharing] }>();
const own = shallowRef<Sharing>();
const pending = ref(false), denied = ref(false), notice = ref(""), failure = ref("");
let alive = true, version = 0;
onBeforeUnmount(() => { alive = false; });
const current = computed(() => own.value ?? props.options);
// The toolbox on this browser goes by what the account chose last.
function remember(options: Sharing) {
  if (props.scope !== "user" || typeof options.deviceTools !== "boolean") return;
  try { writeUsageChoice(localStorage, options.deviceTools); } catch { /* Storage is off: the toolbox asks the server instead. */ }
}
const picked = (options: any): Sharing => ({
  public: Boolean(options?.public),
  ...(typeof options?.deviceTools === "boolean" ? { deviceTools: options.deviceTools } : {}),
});
const link = computed(() =>
  props.scope === "guild" && props.guildId && current.value?.public
    ? `${props.origin ?? (import.meta.client ? location.origin : "")}/stats?guild=${props.guildId}`
    : "");
async function load() {
  own.value = undefined; denied.value = false; failure.value = ""; notice.value = "";
  const run = ++version;
  if (props.options) remember(props.options);
  if (props.options || (props.scope === "guild" && !props.guildId)) { pending.value = false; return; }
  pending.value = true;
  try {
    const value = await props.request(props.scope === "user" ? "/api/stats?scope=user" : `/api/stats?scope=guild&id=${encodeURIComponent(props.guildId!)}`);
    if (!alive || run !== version) return;
    // Someone who cannot manage the server gets its public totals without options.
    if (value?.own && typeof value.options?.public === "boolean") { own.value = picked(value.options); remember(own.value); }
    else denied.value = true;
  } catch (error) { if (alive && run === version) failure.value = (error as Error).message; }
  finally { if (alive && run === version) pending.value = false; }
}
const share = (value: boolean) => change({ public: value });
const count = (value: boolean) => change({ deviceTools: value });
async function change(options: Partial<Sharing>) {
  if (!current.value || pending.value) return;
  const run = ++version;
  pending.value = true; failure.value = ""; notice.value = "";
  try {
    const result = await props.request("/api/stats", "PATCH", { scope: props.scope, guildId: props.scope === "guild" ? props.guildId : undefined, options });
    if (!alive || run !== version) return;
    own.value = picked(result?.options);
    remember(own.value);
    notice.value = "Saved.";
    emit("change", own.value);
  } catch (error) { if (alive && run === version) failure.value = (error as Error).message; }
  finally { if (alive && run === version) pending.value = false; }
}
watch(() => [props.scope, props.guildId, Boolean(props.options)], load, { immediate: true });
</script>
<template>
  <section class="stats-options" :aria-label="heading ?? 'Stats'" :aria-busy="pending">
    <div class="panel-head"><h2>{{ heading ?? "Stats" }}</h2></div>
    <p v-if="pending && !current" class="message" role="status">Loading…</p>
    <p v-if="denied" class="message">You need Manage Server to change this.</p>
    <div v-if="current" class="stats-body">
      <UiSwitch :model-value="current.public" :disabled="pending" @update:model-value="share">
        Share totals<small>Anyone with the link sees the numbers. {{ scope === "guild" ? "Never channel or member names." : "Never your name." }}</small>
      </UiSwitch>
      <p v-if="link" class="message">Link: <code>{{ link }}</code></p>
      <UiSwitch
        v-if="scope === 'user' && !sharingOnly && typeof current.deviceTools === 'boolean'"
        :model-value="current.deviceTools"
        :disabled="pending"
        @update:model-value="count"
      >
        Count tools on my device<small>The toolbox on this site and in the Activity works on your device. While you are signed in, each run is counted: the tool, the kind of file, sizes and how long it took. Never file names or content. On unless you turn it off.</small>
      </UiSwitch>
      <p v-if="notice" class="message" role="status">{{ notice }}</p>
    </div>
    <p v-if="failure" class="message error" role="alert">{{ failure }} <button v-if="!current" type="button" class="button button-quiet" :disabled="pending" @click="load">Try again</button></p>
  </section>
</template>
