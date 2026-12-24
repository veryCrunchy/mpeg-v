<script setup lang="ts">
import { TriangleAlert } from "lucide-vue-next";
import { ago, counted, heavyLimits, type AdminBlock, type AdminHeavy, type AdminUsage } from "~/utils/core/admin";
import { validDiscordId } from "~/utils/core/audioVideo";
import { formatBytes } from "~/utils/core/metrics";
const props = defineProps<{ subject?: { scope: "user" | "guild"; id: string } }>();
const emit = defineEmits<{ close: [] }>();
const admin = useAdminWorkspace();
const usage = shallowRef<AdminUsage>(), blocks = shallowRef<AdminBlock[]>([]);
const loading = ref(false), problem = ref(""), period = ref<"day" | "week">("day");
const scope = ref<"user" | "guild">("user"), wanted = ref(""), busy = ref("");
const number = (value: number) => value.toLocaleString("en-US");
async function load() {
  loading.value = true; problem.value = "";
  try {
    const [first, second] = await Promise.all([admin.api("/api/admin/usage?days=7"), admin.api("/api/admin/blocks")]);
    usage.value = first; blocks.value = second.blocks;
    const heavy: AdminUsage["heavy"] = first.heavy;
    admin.want(
      [...heavy.flatMap((window) => window.users.map((item) => item.id)), ...blocks.value.filter((block) => block.scope === "user").map((block) => block.id)],
      [...heavy.flatMap((window) => window.guilds.map((item) => item.id)), ...blocks.value.filter((block) => block.scope === "guild").map((block) => block.id)],
    );
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { loading.value = false; }
}
onMounted(load);
const shown = computed(() => usage.value?.heavy.find((item) => item.key === period.value));
const lists = computed(() => shown.value ? [
  { title: "Busiest accounts", scope: "user" as const, items: shown.value.users },
  { title: "Busiest servers", scope: "guild" as const, items: shown.value.guilds },
] : []);
const blocked = (kind: "user" | "guild", item: AdminHeavy) => blocks.value.some((block) => block.scope === kind && block.id === item.id);
function lookUp() {
  const id = wanted.value.trim();
  if (validDiscordId(id)) admin.inspect(scope.value, id);
  else problem.value = "An ID is a number of up to 20 digits. Copy it from Discord with Developer Mode on.";
}
async function unblock(block: AdminBlock) {
  busy.value = `${block.scope}:${block.id}`; problem.value = "";
  try {
    await admin.api(`/api/admin/blocks/${block.scope}/${block.id}`, "DELETE");
    await load();
  } catch (cause) { problem.value = (cause as Error).message; }
  finally { busy.value = ""; }
}
const limit = heavyLimits.day, gb = (bytes: number) => Math.round(bytes / 1024 ** 3);
</script>
<template>
  <section aria-label="Misuse">
    <form class="admin-bar lookup" @submit.prevent="lookUp">
      <UiSegment v-model="scope" label="What to look up" :options="[['user', 'Account'], ['guild', 'Server']]" />
      <input v-model="wanted" class="text-input mono" type="text" inputmode="numeric" maxlength="20" aria-label="Discord ID" placeholder="Discord ID" autocomplete="off" />
      <button class="button">Look up</button>
    </form>
    <p v-if="problem" class="message error" role="alert">{{ problem }}</p>
    <AdminSubject v-if="props.subject" :key="`${props.subject.scope}:${props.subject.id}`" :scope="props.subject.scope" :id="props.subject.id" @close="emit('close')" @changed="load" />

    <div class="admin-bar spaced-bar">
      <UiSegment v-model="period" label="Period" :options="[['day', 'Last 24 hours'], ['week', 'Last 7 days']]" />
      <p v-if="loading" class="message" role="status">Loading…</p>
      <p v-else-if="shown" class="message">{{ counted(shown.total, "job") }} in all</p>
    </div>
    <template v-for="list in lists" :key="list.scope">
      <h2 class="admin-heading">{{ list.title }}</h2>
      <p v-if="!list.items.length" class="message">Nothing recorded in this period.</p>
      <div v-else class="table-wrap">
        <table class="admin-table">
          <thead><tr><th scope="col">{{ list.scope === "user" ? "Account" : "Server" }}</th><th scope="col" class="num">Jobs</th><th scope="col" class="num">Of all</th><th scope="col" class="num">Data in</th><th scope="col">Stands out for</th></tr></thead>
          <tbody>
            <tr v-for="item in list.items" :key="item.id">
              <td><AdminWho :scope="list.scope" :id="item.id" /></td>
              <td class="num">{{ number(item.count) }}</td><td class="num">{{ Math.round(item.share * 100) }}%</td><td class="num">{{ formatBytes(item.inputBytes) }}</td>
              <td>
                <span v-if="blocked(list.scope, item)" class="mark">Blocked</span>
                <span v-else-if="item.flags.length" class="mark mark-warn"><TriangleAlert aria-hidden="true" />{{ item.flags.join(", ") }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>

    <h2 class="admin-heading">Blocked</h2>
    <p v-if="!blocks.length" class="message">Nobody is blocked.</p>
    <div v-else class="table-wrap">
      <table class="admin-table">
        <thead><tr><th scope="col">Who</th><th scope="col">Kind</th><th scope="col">Since</th><th scope="col">Reason</th><th scope="col"><span class="sr-only">Change</span></th></tr></thead>
        <tbody>
          <tr v-for="block in blocks" :key="`${block.scope}:${block.id}`">
            <td><AdminWho :scope="block.scope" :id="block.id" /></td><td>{{ block.scope === "user" ? "Account" : "Server" }}</td>
            <td :title="new Date(block.createdAt).toISOString()">{{ ago(block.createdAt) }}</td><td>{{ block.reason || "–" }}</td>
            <td class="num"><AdminConfirm label="Unblock" question="Unblock?" yes="Unblock" :busy="busy === `${block.scope}:${block.id}`" @confirm="unblock(block)" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="footnote">An account stands out from {{ number(limit.jobs) }} jobs or {{ gb(limit.bytes) }} GB in a day, {{ number(heavyLimits.week.jobs) }} jobs or {{ gb(heavyLimits.week.bytes) }} GB in a week, or a tenth of all jobs. For a server the marks are {{ heavyLimits.server }} times as high. Select a name to see its jobs and to block it. A blocked account or server is refused conversions, song lookups, file sharing and shared rooms.</p>
  </section>
</template>
