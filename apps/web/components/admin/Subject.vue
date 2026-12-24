<script setup lang="ts">
import { X } from "lucide-vue-next";
import { ago, type AdminSubject } from "~/utils/core/admin";
import { formatBytes, formatDuration, sourceLabel, toolLabel } from "~/utils/core/metrics";
import type { AdminProfile } from "~/composables/useAdminWorkspace";
type Subject = AdminSubject & { profile: AdminProfile | null; known: boolean };
const props = defineProps<{ scope: "user" | "guild"; id: string }>();
const emit = defineEmits<{ close: []; changed: [] }>();
const admin = useAdminWorkspace();
const subject = shallowRef<Subject>(), loading = ref(false), problem = ref(""), note = ref("");
const reason = ref(""), tell = ref(true), words = ref(""), busy = ref(false);
const number = (value: number) => value.toLocaleString("en-US");
const kind = computed(() => (props.scope === "user" ? "account" : "server"));
let version = 0;
async function load() {
  const current = ++version;
  loading.value = true; problem.value = ""; note.value = "";
  try {
    const value: Subject = await admin.api(`/api/admin/subject/${props.scope}/${props.id}`);
    if (current !== version) return;
    subject.value = value;
    admin.want(
      [...value.jobs.map((job) => job.userId), ...value.installs.map((event) => event.userId), value.profile?.ownerId],
      value.jobs.map((job) => job.guildId),
    );
  } catch (cause) { if (current === version) { subject.value = undefined; problem.value = (cause as Error).message; } }
  finally { if (current === version) loading.value = false; }
}
watch(() => [props.scope, props.id], load, { immediate: true });
async function act(work: () => Promise<{ notice?: string } | undefined>, done: string) {
  busy.value = true; problem.value = ""; note.value = "";
  try {
    const answer = await work();
    await load();
    note.value = [done, answer?.notice].filter(Boolean).join(" ");
    emit("changed");
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { busy.value = false; }
}
const block = () => act(() => admin.api(`/api/admin/blocks/${props.scope}/${props.id}`, "PUT", { reason: reason.value.trim(), notify: tell.value, note: words.value.trim() }), `This ${kind.value} is blocked.`);
const unblock = () => act(() => admin.api(`/api/admin/blocks/${props.scope}/${props.id}`, "DELETE"), `This ${kind.value} is no longer blocked.`);
const leave = () => act(() => admin.api(`/api/admin/leave/${props.id}`, "POST"), "The bot left this server.");
const tiles = computed(() => {
  const summary = subject.value?.summary;
  if (!summary) return [];
  return [
    { label: "Jobs", value: number(summary.total), detail: summary.first ? `first ${ago(summary.first)}` : "none recorded" },
    { label: "Data in", value: formatBytes(summary.inputBytes), detail: `${formatBytes(summary.outputBytes)} out` },
    { label: "Audio and video", value: formatDuration(summary.mediaMs), detail: "combined length" },
    ...(summary.members !== undefined ? [{ label: "People", value: number(summary.members), detail: "accounts that ran a job" }] : []),
    ...(subject.value?.profile?.members !== undefined ? [{ label: "Members", value: number(subject.value.profile.members), detail: "as Discord counts" }] : []),
  ];
});
const what = (event: AdminSubject["installs"][number]) =>
  event.user ? (event.install ? "Installed the app" : "Withdrew access") : event.install ? "Bot added" : "Bot removed";
</script>
<template>
  <section class="subject" :aria-label="`One ${kind}`">
    <header>
      <img v-if="subject?.profile?.image" :src="subject.profile.image" alt="" width="40" height="40" />
      <div>
        <h2>{{ subject?.profile?.name ?? (scope === "user" ? "Account" : "Server") }}</h2>
        <p class="mono">{{ id }}<template v-if="subject?.profile?.handle"> · {{ subject.profile.handle }}</template></p>
      </div>
      <button type="button" class="icon-button" aria-label="Close" @click="emit('close')"><X aria-hidden="true" /></button>
    </header>
    <p v-if="loading && !subject" class="message" role="status">Loading…</p>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <p v-if="note" class="message" role="status">{{ note }}</p>
    <template v-if="subject">
      <p v-if="subject.known && !subject.profile" class="message">{{ scope === "guild" ? "The bot is not in this server." : "Discord shows no account with this ID." }}</p>
      <p v-if="subject.profile?.ownerId" class="message subject-owner">Owned by <AdminWho scope="user" :id="subject.profile.ownerId" /></p>

      <div class="subject-actions">
        <template v-if="subject.block">
          <p>Blocked {{ ago(subject.block.createdAt) }}<template v-if="subject.block.reason">: {{ subject.block.reason }}</template></p>
          <AdminConfirm label="Unblock" :question="`Let this ${kind} use MPEG-V again?`" yes="Unblock" :busy="busy" @confirm="unblock" />
        </template>
        <form v-else class="block-form" @submit.prevent="block">
          <input v-model="reason" class="text-input" type="text" maxlength="300" aria-label="Reason for the block" placeholder="Reason, for your own notes" autocomplete="off" />
          <UiSwitch v-model="tell">{{ scope === "user" ? "Tell the account by direct message" : "Tell the server's owner by direct message" }}</UiSwitch>
          <input v-if="tell" v-model="words" class="text-input" type="text" maxlength="300" aria-label="Reason to give them" placeholder="Reason to give them, if any" autocomplete="off" />
          <p v-if="tell" class="message">The message says what was blocked, what stops working and how to ask for a review in the support server.</p>
          <button class="button button-danger" :disabled="busy">Block this {{ kind }}</button>
        </form>
        <AdminConfirm v-if="scope === 'guild' && subject.profile" label="Make the bot leave" question="Take the bot out of this server?" yes="Leave" :busy="busy" @confirm="leave" />
      </div>

      <dl class="figures">
        <div v-for="tile in tiles" :key="tile.label"><dt>{{ tile.label }}</dt><dd>{{ tile.value }}</dd><small>{{ tile.detail }}</small></div>
      </dl>

      <h3 class="admin-heading">Latest jobs</h3>
      <p v-if="!subject.jobs.length" class="message">None recorded.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">When</th><th scope="col">Tool</th><th scope="col">Started by</th><th scope="col">Format</th><th scope="col" class="num">In</th><th scope="col" class="num">Took</th><th scope="col">{{ scope === "user" ? "Server" : "Account" }}</th></tr></thead>
          <tbody>
            <tr v-for="(job, index) in subject.jobs" :key="index">
              <td :title="job.at">{{ ago(job.at) }}</td><td>{{ toolLabel(job.tool) }}</td><td>{{ sourceLabel(job.type) }}</td><td>{{ job.format }}</td>
              <td class="num">{{ formatBytes(job.inputBytes) }}</td><td class="num">{{ (job.ms / 1000).toFixed(1) }} s</td>
              <td><AdminWho v-if="scope === 'user'" scope="guild" :id="job.guildId" /><AdminWho v-else scope="user" :id="job.userId" /></td>
            </tr>
          </tbody>
        </table>
      </div>

      <template v-if="subject.installs.length">
        <h3 class="admin-heading">Installs</h3>
        <ul class="plain-list"><li v-for="(event, index) in subject.installs" :key="index"><span :title="event.at">{{ ago(event.at) }}</span>{{ what(event) }}</li></ul>
      </template>
      <template v-if="subject.errors.length">
        <h3 class="admin-heading">Errors it ran into</h3>
        <ul class="plain-list"><li v-for="error in subject.errors" :key="error.id"><span :title="error.at">{{ ago(error.at) }}</span>{{ error.app }} · {{ error.area }} · {{ error.name }}: {{ error.message }}</li></ul>
      </template>
    </template>
  </section>
</template>
