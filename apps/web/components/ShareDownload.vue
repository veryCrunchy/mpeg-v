<script setup lang="ts">
// One stored file: what it is, who it is from, when it goes, and the buttons
// to download, delete or report it.
import { Download, FileX, Flag, Trash2 } from "lucide-vue-next";
import {
  reportReasons,
  SHARE_REPORT_DETAIL_LENGTH,
  shareSize,
  shareText,
  type ReportReason,
  type ShareFile,
} from "~/utils/core/share";
import { linkOrigin } from "~/utils/shareSession";
import { downloadAddress, ShareFailure, type ShareTransport } from "~/utils/shareUpload";

const props = defineProps<{
  id: string;
  transport: ShareTransport;
  connected: boolean;
  canSignIn: boolean;
  /** Shown inside the Discord Activity. */
  embedded?: boolean;
}>();
// Inside Discord a download may not start, so the page's own address in a browser is offered too.
const browserLink = computed(() => `${linkOrigin(location, useRuntimeConfig().public.siteUrl)}/f/${props.id}`);
defineEmits<{ signIn: [] }>();
const file = shallowRef<ShareFile>(), gone = ref(""), loading = ref(true), problem = ref("");
const confirming = ref(false), working = ref(false);
const reporting = ref(false), reason = ref<ReportReason>("illegal"), detail = ref(""), reported = ref("");
const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (cause: unknown) => (cause instanceof ShareFailure ? cause.message : "This did not work. Try again shortly.");
let version = 0;
async function load() {
  const current = ++version;
  problem.value = "";
  try {
    const found = await props.transport.json<ShareFile>(`/api/share/file/${props.id}`);
    if (current === version) file.value = found;
  } catch (cause) {
    if (current !== version) return;
    file.value = undefined;
    // Anything that is not there any more reads the same: it is gone.
    if (cause instanceof ShareFailure && (cause.status === 410 || cause.status === 404)) gone.value = cause.message;
    else problem.value = message(cause);
  } finally {
    if (current === version) loading.value = false;
  }
}
/** A file only its requester may have is downloaded with a pass asked for just now. */
async function fetchRestricted() {
  if (!file.value || working.value) return;
  working.value = true;
  problem.value = "";
  try {
    location.assign(await downloadAddress(file.value, props.transport));
  } catch (cause) {
    problem.value = message(cause);
  } finally {
    working.value = false;
  }
}
async function remove() {
  if (working.value) return;
  working.value = true;
  problem.value = "";
  try {
    await props.transport.json(`/api/share/file/${props.id}`, "DELETE");
    file.value = undefined;
    gone.value = "Deleted. The file is off our servers.";
  } catch (cause) {
    problem.value = message(cause);
  } finally {
    working.value = false;
    confirming.value = false;
  }
}
async function report() {
  if (working.value) return;
  working.value = true;
  problem.value = "";
  try {
    await props.transport.json(`/api/share/file/${props.id}/report`, "POST", {
      reason: reason.value,
      detail: detail.value.trim() || undefined,
    });
    reported.value = "Reported. The people who run MPEG-V will look at it.";
    reporting.value = false;
  } catch (cause) {
    if (cause instanceof ShareFailure && cause.code === "reported") {
      reported.value = cause.message;
      reporting.value = false;
    } else problem.value = message(cause);
  } finally {
    working.value = false;
  }
}
onMounted(load);
// Signed in, the answer also says whether the file is the viewer's.
watch(() => [props.id, props.connected], load);
</script>
<template>
  <section class="share-download" aria-label="Shared file">
    <p v-if="loading" class="message" role="status">Loading…</p>
    <div v-else-if="gone" class="share-card share-gone">
      <FileX aria-hidden="true" />
      <p role="status">{{ gone }}</p>
    </div>
    <div v-else-if="file" class="share-card">
      <h2 class="share-name">{{ file.name }}</h2>
      <dl class="share-facts">
        <div><dt>Size</dt><dd>{{ shareSize(file.size) }}</dd></div>
        <div><dt>From</dt><dd>{{ file.from }}</dd></div>
        <div v-if="file.requestedBy"><dt>For</dt><dd>{{ file.requestedBy }}</dd></div>
        <div><dt>Deleted</dt><dd>{{ when(file.expiresAt) }}{{ file.once ? ", or after the first download" : "" }}</dd></div>
      </dl>
      <div v-if="file.restricted && !file.allowed" class="sign-in">
        <p>{{ shareText.ownerOnly }}</p>
        <button v-if="!connected && canSignIn" class="button button-primary" @click="$emit('signIn')"><ToolIcon />{{ embedded ? "Connect to Discord" : "Sign in with Discord" }}</button>
      </div>
      <div v-else class="run">
        <button v-if="file.restricted" class="button button-primary" :disabled="working" @click="fetchRestricted"><Download aria-hidden="true" />Download</button>
        <a v-else class="button button-primary" :href="`/api/share/file/${file.id}/download`" download><Download aria-hidden="true" />Download</a>
        <button v-if="file.mine && !confirming" class="button" @click="confirming = true"><Trash2 aria-hidden="true" />Delete now</button>
      </div>
      <template v-if="embedded && (!file.restricted || file.allowed)">
        <p class="message">If the download does not start inside Discord, open this page in your browser:</p>
        <ShareLink :value="browserLink" label="This page" />
      </template>
      <div v-if="confirming" class="share-confirm" role="group" aria-label="Delete this file">
        <span>Delete this file for everyone?</span>
        <button class="button" :disabled="working" @click="remove">Delete</button>
        <button class="button button-quiet" :disabled="working" @click="confirming = false">Keep</button>
      </div>
      <p class="limits">
        Anyone with this link can {{ file.restricted ? "see this page" : "download the file" }}. MPEG-V does not check what is in a file: only open files from people you trust.
        <template v-if="!file.mine && !connected && canSignIn && !file.restricted">
          Your own file? <button class="share-inline" @click="$emit('signIn')">Sign in</button> to delete it.
        </template>
      </p>
      <p v-if="reported" class="message" role="status">{{ reported }}</p>
      <button v-else-if="!reporting" class="button button-quiet share-report" @click="reporting = true"><Flag aria-hidden="true" />Report this file</button>
      <form v-else class="share-report-form" @submit.prevent="report">
        <UiSelect v-model="reason" label="What is wrong with it" :options="reportReasons" />
        <input v-model="detail" class="text-input" type="text" :maxlength="SHARE_REPORT_DETAIL_LENGTH" aria-label="Details, if any" placeholder="Details, if any" autocomplete="off" />
        <button class="button" type="submit" :disabled="working">Send report</button>
        <button class="button button-quiet" type="button" :disabled="working" @click="reporting = false">Cancel</button>
      </form>
    </div>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
  </section>
</template>
