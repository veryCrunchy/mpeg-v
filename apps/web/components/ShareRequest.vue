<script setup lang="ts">
// A request as the person who made it sees it: whether it is still open, the
// link to pass on, and what has been uploaded.
import { Download, Trash2 } from "lucide-vue-next";
import { shareSize, type RequestView, type ShareFile } from "~/utils/core/share";
import { linkOrigin } from "~/utils/shareSession";
import { downloadAddress, ShareFailure, type ShareTransport } from "~/utils/shareUpload";

const props = defineProps<{ id: string; transport: ShareTransport }>();
const view = shallowRef<RequestView>(), loading = ref(true), gone = ref(""), problem = ref("");
const working = ref(false), confirming = ref("");
// The site's own address, also when this page is shown inside Discord.
const link = computed(() => `${linkOrigin(location, useRuntimeConfig().public.siteUrl)}/share?r=${props.id}`);
const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (cause: unknown) => (cause instanceof ShareFailure ? cause.message : "This did not work. Try again shortly.");
let timer: ReturnType<typeof setInterval> | undefined;
async function load(quiet = false) {
  try {
    view.value = await props.transport.json<RequestView>(`/api/share/request/${props.id}`);
    if (!quiet) problem.value = "";
  } catch (cause) {
    if (cause instanceof ShareFailure && (cause.status === 410 || cause.status === 404 || cause.status === 403)) {
      view.value = undefined;
      gone.value = cause.message;
      clearInterval(timer);
    } else if (!quiet) problem.value = message(cause);
  } finally {
    loading.value = false;
  }
}
/** Runs one change, then reads the request again. */
async function change(action: () => Promise<unknown>) {
  if (working.value) return;
  working.value = true;
  problem.value = "";
  try {
    await action();
    await load();
  } catch (cause) {
    problem.value = message(cause);
  } finally {
    working.value = false;
    confirming.value = "";
  }
}
const close = () => change(() => props.transport.json(`/api/share/request/${props.id}/close`, "POST", {}));
const remove = (file: ShareFile) => change(() => props.transport.json(`/api/share/file/${file.id}`, "DELETE"));
const download = (file: ShareFile) =>
  change(async () => location.assign(await downloadAddress(file, props.transport)));
onMounted(async () => {
  await load();
  // A file shows up here by itself while the page is open and in view.
  timer = setInterval(() => {
    if (!document.hidden && !working.value && view.value) void load(true);
  }, 15_000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>
<template>
  <section class="share-request" aria-label="Your request">
    <p v-if="loading" class="message" role="status">Loading…</p>
    <p v-else-if="gone" class="message" role="status">{{ gone }}</p>
    <template v-else-if="view">
      <div class="share-card">
        <h2 class="share-name">{{ view.note || "File request" }}</h2>
        <p class="share-state">{{ view.open ? `Open until ${when(view.closesAt)}.` : "Closed. It takes no more files." }}</p>
        <p class="message">
          {{ view.askedOf ? `Only ${view.askedOf} can upload.` : "Anyone with the link can upload." }}
          {{ view.restricted ? "Only you can download what arrives." : "Anyone with a file's link can download it." }}
        </p>
        <template v-if="view.open">
          <p class="message">The upload link, to pass on yourself:</p>
          <ShareLink :value="link" label="Upload link" />
          <div class="run"><button class="button" :disabled="working" @click="close">Close request</button></div>
        </template>
      </div>
      <h2 class="share-heading">Uploaded</h2>
      <p v-if="!view.files.length" class="message">{{ view.open ? "Nothing yet. A file shows up here when it arrives." : "Nothing." }}</p>
      <ul v-else class="share-files">
        <li v-for="file in view.files" :key="file.id">
          <div class="share-file-text">
            <span class="file-name">{{ file.name }}</span>
            <span class="file-size">{{ shareSize(file.size) }} · from {{ file.from }} · deleted on {{ when(file.expiresAt) }}{{ file.once ? ", or after the first download" : "" }}</span>
          </div>
          <template v-if="confirming === file.id">
            <button class="button" :disabled="working" @click="remove(file)">Delete</button>
            <button class="button button-quiet" :disabled="working" @click="confirming = ''">Keep</button>
          </template>
          <template v-else>
            <button class="button button-primary" :disabled="working" @click="download(file)"><Download aria-hidden="true" />Download</button>
            <button class="icon-button" :disabled="working" :aria-label="`Delete ${file.name}`" title="Delete" @click="confirming = file.id"><Trash2 aria-hidden="true" /></button>
          </template>
        </li>
      </ul>
    </template>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
  </section>
</template>
