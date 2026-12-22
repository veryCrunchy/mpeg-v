<script setup lang="ts">
// Takes one file and sends it in pieces. The page around it decides what the
// file is for: an upload link from /share, or someone's request.
import { FileUpload, type FileUploadFileChangeDetails } from "@ark-ui/vue/file-upload";
import { Upload } from "lucide-vue-next";
import { keepText, shareSize, type UploadOffer, type UploadResult } from "~/utils/core/share";
import { linkOrigin } from "~/utils/shareSession";
import {
  fileProblem,
  progressParts,
  ShareFailure,
  uploadFile,
  type ShareTransport,
  type UploadProgress,
  type UploadTarget,
} from "~/utils/shareUpload";

const props = defineProps<{ target: UploadTarget; offer: UploadOffer; transport: ShareTransport }>();
const emit = defineEmits<{
  done: [result: UploadResult];
  /** The server refused; the page may know better what to say about the code. */
  failed: [failure: ShareFailure];
}>();
const file = shallowRef<File>(), problem = ref(""), progress = shallowRef<UploadProgress>();
const result = shallowRef<UploadResult>(), sent = shallowRef<{ name: string; size: number }>();
// Counted up to start the picker afresh after a file is put aside.
const picker = ref(0);
let run: AbortController | undefined;
const busy = computed(() => Boolean(progress.value));
const who = computed(() => props.offer.requestedBy ?? "");
const rules = computed(() => [
  `One file, up to ${shareSize(props.offer.maxFileBytes)}.`,
  props.offer.once
    ? `Deleted after the first download, or after ${keepText(props.offer.keepSeconds)}.`
    : `Kept for ${keepText(props.offer.keepSeconds)}, then deleted.`,
]);
// The site's own address, also when this page is shown inside Discord.
const link = computed(() => (result.value ? `${linkOrigin(location, useRuntimeConfig().public.siteUrl)}/f/${result.value.id}` : ""));
const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
// Read out now and then, not on every step of the bar.
const spoken = computed(() => {
  const state = progress.value;
  return state ? `${Math.floor((state.sent / state.size) * 10) * 10} percent uploaded` : "";
});

function pick(details: FileUploadFileChangeDetails) {
  const chosen = details.acceptedFiles[0];
  problem.value = "";
  if (!chosen) {
    if (details.rejectedFiles.length) problem.value = "Choose one file.";
    return;
  }
  // Checked here, before anything is sent. The server checks again.
  const refused = fileProblem(chosen, props.offer);
  if (refused) {
    problem.value = refused;
    picker.value++;
    return;
  }
  file.value = chosen;
}
function clear() {
  file.value = undefined;
  problem.value = "";
  picker.value++;
}
async function send() {
  const chosen = file.value;
  if (!chosen || busy.value) return;
  problem.value = "";
  run = new AbortController();
  progress.value = { sent: 0, size: chosen.size, retrying: false };
  try {
    result.value = await uploadFile(chosen, props.target, props.transport, {
      signal: run.signal,
      progress: (state) => (progress.value = state),
    });
    sent.value = { name: chosen.name, size: chosen.size };
    emit("done", result.value);
  } catch (cause) {
    const failure = cause instanceof ShareFailure ? cause : new ShareFailure("The upload failed. Try again.");
    if (failure.code !== "cancelled") {
      problem.value = failure.message;
      emit("failed", failure);
    }
  } finally {
    progress.value = undefined;
    run = undefined;
  }
}
const cancel = () => run?.abort();
// Closing the tab ends the upload, so the browser asks first.
function leaving(event: BeforeUnloadEvent) {
  if (busy.value) event.preventDefault();
}
onMounted(() => addEventListener("beforeunload", leaving));
onBeforeUnmount(() => {
  removeEventListener("beforeunload", leaving);
  run?.abort();
});
</script>
<template>
  <section class="share-upload" aria-label="Upload">
    <div v-if="result && sent" class="share-card">
      <h2 class="share-name">{{ sent.name }}</h2>
      <p class="share-state" role="status">
        <template v-if="offer.kind === 'request'">
          {{ result.announced ? `Sent. ${who} has been told on Discord.` : `Uploaded. ${who} will find it on their request page.` }}
        </template>
        <template v-else>
          {{ result.announced ? "Sent. It is posted where you ran /share." : "Uploaded. It could not be posted in Discord, so send this link yourself." }}
        </template>
      </p>
      <p v-if="offer.kind === 'request' && offer.restricted" class="message">Only {{ who }} can download it.</p>
      <template v-else>
        <p v-if="result.announced || offer.kind === 'request'" class="message">You can also pass this link on:</p>
        <ShareLink :value="link" label="Download link" />
      </template>
      <p class="limits">
        {{ shareSize(sent.size) }}. Deleted on {{ when(result.expiresAt) }}{{ result.once ? ", or after the first download" : "" }}.
        <NuxtLink :to="{ path: '/share', query: { f: result.id } }">Delete it sooner</NuxtLink>
      </p>
    </div>
    <template v-else>
      <FileUpload.Root v-if="!file" :key="picker" :max-files="1" @file-change="pick">
        <FileUpload.Label class="sr-only">File to upload</FileUpload.Label>
        <FileUpload.Dropzone class="drop share-drop">
          <Upload aria-hidden="true" />
          <strong>Drop a file here</strong>
          <span>or click to browse</span>
          <code>Up to {{ shareSize(offer.maxFileBytes) }}</code>
        </FileUpload.Dropzone>
        <FileUpload.HiddenInput />
      </FileUpload.Root>
      <div v-else class="share-card">
        <h2 class="share-name">{{ file.name }}</h2>
        <p class="file-size">{{ shareSize(file.size) }}</p>
        <div class="run">
          <template v-if="!busy">
            <button class="button button-primary" @click="send"><Upload aria-hidden="true" />Upload</button>
            <button class="button button-quiet" @click="clear">Choose another</button>
          </template>
          <button v-else class="button" @click="cancel">Cancel</button>
        </div>
        <template v-if="progress">
          <progress class="progress" max="1" :value="progress.sent / progress.size" aria-label="Uploading" />
          <p class="progress-detail" aria-hidden="true">
            <span v-for="part in progressParts(progress)" :key="part">{{ part }}</span>
          </p>
          <p class="run-note">Keep this tab open until the upload is done.</p>
          <span class="sr-only" role="status" aria-live="polite">{{ spoken }}</span>
        </template>
      </div>
      <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
      <ul class="limits">
        <li v-for="line in rules" :key="line">{{ line }}</li>
        <li>Do not upload anything illegal or anything you may not share. See the <NuxtLink to="/terms">terms</NuxtLink>.</li>
      </ul>
    </template>
  </section>
</template>
