<script setup lang="ts">
// One page for the links the bot hands out: an upload link from /share
// (?t=), an upload to someone's request (?r=), the requester's own view of a
// request (?m=) and a stored file seen while signed in (?f=).
import { keepText, shareText, type UploadOffer } from "~/utils/core/share";
import { ShareFailure, type UploadTarget } from "~/utils/shareUpload";

useHead({ title: "MPEG-V | Share a file", meta: [{ name: "robots", content: "noindex" }] });
const route = useRoute(), router = useRouter();
// On the website this is the browser's own sign-in. Inside the Discord
// Activity, reached with "Open in MPEG-V", it is the Activity's connection.
const { embedded, launch, available, connected, connecting, ready, failure, signIn, signOut, start, transport } = useShareSession();
const signInLabel = computed(() => (connecting.value ? "Connecting…" : embedded.value ? "Connect to Discord" : "Sign in with Discord"));
const signInNote = computed(() =>
  embedded.value
    ? "Reads your name and server list, as the rest of MPEG-V in Discord does."
    : "Reads your name and server list. This browser stays signed in for 30 days after your last visit.",
);
const one = (value: unknown) => (typeof value === "string" ? value : "");
const mode = computed(() =>
  one(route.query.t) ? "share" : one(route.query.r) ? "request" : one(route.query.m) ? "manage" : one(route.query.f) ? "file" : "none",
);
const target = computed<UploadTarget | undefined>(() =>
  mode.value === "share" ? { t: one(route.query.t) } : mode.value === "request" ? { r: one(route.query.r) } : undefined,
);
const heading = computed(
  () => ({ share: "Share a file", request: "Send a file", manage: "Your request", file: "Shared file", none: "Share a file" })[mode.value],
);
const offer = shallowRef<UploadOffer>(), problem = shallowRef<ShareFailure>(), loading = ref(false), done = ref(false);
let version = 0;
async function loadOffer() {
  const wanted = target.value;
  // An upload link from /share says nothing until its own account has signed in.
  if (!wanted || done.value || (mode.value === "share" && !connected.value)) return;
  const current = ++version;
  loading.value = true;
  problem.value = undefined;
  try {
    const found = await transport.json<UploadOffer>(`/api/share/upload?${new URLSearchParams(wanted)}`);
    if (current === version) offer.value = found;
  } catch (cause) {
    if (current !== version) return;
    offer.value = undefined;
    problem.value = cause instanceof ShareFailure ? cause : new ShareFailure(shareText.unavailable);
  } finally {
    if (current === version) loading.value = false;
  }
}
// Refusals that end this link: the picker goes and the words stay.
function refused(cause: ShareFailure) {
  if (["link_gone", "link_used", "wrong_account", "request_closed", "request_gone", "request_other", "request_full", "sign_in", "blocked"].includes(cause.code)) {
    offer.value = undefined;
    problem.value = cause;
  }
}
const signedOut = computed(() => !connected.value || problem.value?.code === "sign_in");
watch(connected, () => void loadOffer());
onMounted(async () => {
  // The download page sends people here to sign in, since Discord only
  // returns to this address. The mark is dropped first so it cannot repeat.
  const wantsSignIn = route.query.signin !== undefined;
  if (wantsSignIn) {
    const { signin: _signin, ...query } = route.query;
    await router.replace({ query });
  }
  await start();
  if (!connected.value) {
    if (wantsSignIn && available && !failure.value && !embedded.value) return signIn();
    await loadOffer();
  }
});
</script>
<template>
  <div>
    <SiteHeader v-if="!embedded" />
    <main id="main" class="shell page share-page">
      <div class="page-head">
        <h1>{{ heading }}</h1>
        <ClientOnly>
          <NuxtLink v-if="embedded" class="button button-quiet" :to="{ path: '/activity', query: launch }">Back to the tools</NuxtLink>
          <button v-else-if="connected" class="button button-quiet" @click="signOut">Sign out</button>
        </ClientOnly>
      </div>
      <ClientOnly>
        <p v-if="!ready" class="message" role="status">Loading…</p>
        <p v-else-if="mode === 'none'" class="message">
          Run <code>/share</code> in Discord to send a file that is too large to attach, or <code>/request</code> to ask someone for one.
        </p>
        <ShareDownload
          v-else-if="mode === 'file'"
          :id="one(route.query.f)"
          :transport="transport"
          :connected="connected"
          :can-sign-in="available"
          :embedded="embedded"
          @sign-in="signIn"
        />
        <template v-else-if="mode === 'manage'">
          <ShareRequest v-if="connected" :id="one(route.query.m)" :transport="transport" />
          <div v-else-if="available" class="sign-in">
            <p>Sign in with the Discord account that ran <code>/request</code> to see what was uploaded.</p>
            <button class="button button-primary" :disabled="connecting" @click="signIn"><ToolIcon />{{ signInLabel }}</button>
            <p>{{ signInNote }}</p>
          </div>
        </template>
        <template v-else>
          <div v-if="offer?.kind === 'request'" class="share-intro">
            <p class="share-ask">
              <strong>{{ offer.requestedBy }}</strong> asked {{ offer.askedOf ? `${offer.askedOf} for a file` : "for a file" }} on Discord<template v-if="offer.note">: “{{ offer.note }}”</template><template v-else>.</template>
            </p>
            <p class="message">
              Your file goes to {{ offer.requestedBy }} through MPEG-V, a Discord app for files too large to attach.
              It is kept for up to {{ keepText(offer.keepSeconds) }}{{ offer.once ? ", or until it is downloaded" : "" }}, then deleted from our servers.
              {{ offer.restricted ? `Only ${offer.requestedBy} can download it.` : "Anyone who has its link can download it." }}
            </p>
          </div>
          <p v-if="loading && !offer" class="message" role="status">Loading…</p>
          <p v-if="problem" class="message error" role="alert">{{ problem.message }}</p>
          <div v-if="signedOut && available && !['link_gone', 'request_gone', 'request_closed', 'request_full'].includes(problem?.code ?? '')" class="sign-in">
            <p v-if="mode === 'request'">Sign in with Discord so {{ offer?.requestedBy ?? "they" }} can see who the file is from.</p>
            <p v-else>Sign in with the Discord account that ran <code>/share</code>, so nobody else can use this link.</p>
            <button class="button button-primary" :disabled="connecting" @click="signIn"><ToolIcon />{{ signInLabel }}</button>
            <p>{{ signInNote }}</p>
          </div>
          <template v-else-if="connected && offer && target">
            <p v-if="offer.allowed === false" class="message error" role="alert">{{ shareText.requestOther }}</p>
            <ShareUpload v-else :target="target" :offer="offer" :transport="transport" @done="done = true" @failed="refused" />
          </template>
        </template>
        <p v-if="!available && mode !== 'none' && mode !== 'file'" class="message">Sign-in is not set up here, so files cannot be uploaded.</p>
        <p v-if="failure" class="message error" role="alert">{{ failure }}</p>
        <template #fallback><p class="message" role="status">Loading…</p></template>
      </ClientOnly>
    </main>
    <SiteFooter v-if="!embedded" />
  </div>
</template>
