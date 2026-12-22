<script setup lang="ts">
/**
 * Finds out which song is in one audio or video file. The file is uploaded to
 * the MPEG-V server for this, which the note beside the button says. On the
 * website the stored Discord sign-in is used; inside the Activity the host
 * passes `upload`, a function that posts with the token it already holds.
 */
import {
  AudioLines,
  CircleAlert,
  ExternalLink,
  LogIn,
  Music,
  SearchX,
} from "lucide-vue-next";
import {
  confidenceText,
  coverAddress,
  songFacts,
  songText,
  sourcesText,
  unsure,
} from "~/utils/core/song";
import {
  findSong,
  siteUpload,
  type SongOutcome,
  type SongUpload,
} from "~/utils/songMatch";

const props = defineProps<{
  file: File | null;
  /** Posts the file with the host's own sign-in. Left out, the website's is used. */
  upload?: SongUpload;
  /** Where the website signs people in. */
  signInPath?: string;
}>();
const emit = defineEmits<{
  /** The host's sign-in is needed. Only sent when `upload` was given. */
  connect: [];
}>();

const working = ref(false);
const outcome = shallowRef<SongOutcome>();
let request: AbortController | undefined;

const result = computed(() =>
  outcome.value?.state === "matched" ? outcome.value.result : undefined
);
const match = computed(() => result.value?.matches[0]);
const others = computed(() =>
  (result.value?.matches.slice(1) ?? []).map((item) =>
    item.artists.length ? `${item.title} by ${item.artists.join(", ")}` : item.title
  ).join("; ")
);
const facts = computed(() => match.value ? songFacts(match.value) : []);
const asked = computed(() =>
  outcome.value?.state === "none" ? sourcesText(outcome.value.asked) : ""
);

function reset() {
  request?.abort();
  request = undefined;
  working.value = false;
  outcome.value = undefined;
}
async function find() {
  if (!props.file || working.value) return;
  reset();
  const controller = request = new AbortController();
  working.value = true;
  const answer = await findSong(
    props.file,
    props.upload ?? siteUpload,
    controller.signal,
  );
  // A newer file or request has taken over.
  if (request !== controller) return;
  request = undefined;
  working.value = false;
  outcome.value = answer;
}
// An answer belongs to the file it was made for.
watch(() => props.file, reset);
onBeforeUnmount(reset);
</script>
<template>
  <section class="song" aria-label="Song match" :aria-busy="working">
    <div class="song-ask">
      <button type="button" class="button button-primary" :disabled="!file || working" @click="find">
        <AudioLines aria-hidden="true" />{{ working ? "Listening…" : "Find this song" }}
      </button>
      <p class="song-note">This uploads the file to MPEG-V to listen to it. It is deleted right after.</p>
    </div>
    <template v-if="working">
      <progress class="progress" aria-label="Finding the song" />
      <p class="message" role="status">Uploading and listening. This can take a little while for large files.</p>
    </template>
    <div v-else-if="match && result" class="song-result" role="status">
      <div class="song-head">
        <img v-if="match.cover" class="song-cover" :src="coverAddress(match.cover)" :alt="`Cover of ${match.album ?? match.title}`" width="96" height="96">
        <div>
          <h3 class="song-title">{{ match.title }}</h3>
          <p v-if="match.artists.length" class="song-artists">{{ match.artists.join(", ") }}</p>
        </div>
      </div>
      <dl v-if="facts.length" class="song-facts">
        <div v-for="fact in facts" :key="fact.label">
          <dt>{{ fact.label }}</dt>
          <dd :class="{ 'song-code': fact.code }">{{ fact.value }}</dd>
        </div>
      </dl>
      <p class="song-sure" :class="{ unsure: unsure(match) }"><Music aria-hidden="true" />{{ confidenceText(match) }}</p>
      <ul v-if="match.links.length" class="song-links">
        <li v-for="link in match.links" :key="link.service">
          <a class="button" :href="link.url" target="_blank" rel="noopener noreferrer"><ServiceLogo :service="link.service" />{{ link.label }}<ExternalLink aria-hidden="true" /><span class="sr-only"> (opens in a new tab)</span></a>
        </li>
      </ul>
      <p v-if="others" class="message">Could also be: {{ others }}</p>
    </div>
    <div v-else-if="outcome?.state === 'none'" class="song-empty" role="status">
      <SearchX aria-hidden="true" />
      <p class="message"><strong>{{ songText.noMatch }}</strong><template v-if="asked">{{ asked }} did not know it. </template>{{ songText.noMatchHint }}</p>
    </div>
    <div v-else-if="outcome?.state === 'not_set_up'" class="song-empty" role="status">
      <CircleAlert aria-hidden="true" />
      <p class="message"><strong>{{ songText.notSetUp }}</strong>Your file was not listened to or kept.</p>
    </div>
    <div v-else-if="outcome?.state === 'sign_in'" class="song-empty" role="status">
      <LogIn aria-hidden="true" />
      <div class="message">
        <strong>Sign in with Discord to find songs.</strong>
        Searches are counted for each account.
        <div>
          <button v-if="upload" type="button" class="button" @click="emit('connect')">Connect to Discord</button>
          <NuxtLink v-else class="button" :to="signInPath ?? '/settings'">Sign in</NuxtLink>
        </div>
      </div>
    </div>
    <p v-else-if="outcome?.state === 'failed'" class="message error" role="alert">{{ outcome.message }}</p>
  </section>
</template>
