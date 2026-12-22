<script setup lang="ts">
import { pageSelection } from "~/utils/pdfPages";
import { openPdf } from "~/utils/pdfOpen";
import { deviceLimits } from "~/utils/tools";

const props = defineProps<{
  file: File;
  /** Keep pages in the order they were clicked, for building a new document. */
  ordered?: boolean;
  /** Show picked pages turned by this many degrees. */
  rotation?: number;
  disabled?: boolean;
}>();
/** Page numbers and ranges such as "1-3, 5". Empty means every page. */
const pages = defineModel<string>({ required: true });

const count = ref(0), problem = ref("");
const thumbs = ref<string[]>([]);
let gone = false;
let task: Awaited<ReturnType<typeof openPdf>> | undefined;

const chosen = computed(() => {
  if (!count.value || !pages.value.trim()) return [];
  try {
    return pageSelection(pages.value, count.value);
  } catch {
    return [];
  }
});
const everything = computed(() => !pages.value.trim());
/** Writes a list of page positions back as numbers and ranges. */
function written(list: number[]) {
  const parts: string[] = [];
  for (let index = 0; index < list.length; index++) {
    let last = index;
    while (last + 1 < list.length && list[last + 1] === list[last]! + 1) last++;
    parts.push(last > index ? `${list[index]! + 1}-${list[last]! + 1}` : `${list[index]! + 1}`);
    index = last;
  }
  return parts.join(", ");
}
function toggle(page: number) {
  if (props.disabled) return;
  const list = chosen.value.includes(page)
    ? chosen.value.filter((item) => item !== page)
    : [...chosen.value, page];
  if (!props.ordered) list.sort((left, right) => left - right);
  pages.value = written(list);
}

// Thumbnails are drawn for the pages in view, one at a time, so a long document opens at once.
const wanted = new Set<number>();
let drawing = false, canvas: HTMLCanvasElement | undefined, watcher: IntersectionObserver | undefined;
let opened: Awaited<NonNullable<typeof task>["promise"]> | undefined;
async function draw() {
  if (drawing || !opened) return;
  drawing = true;
  try {
    canvas ??= window.document.createElement("canvas");
    while (wanted.size && !gone) {
      const number = wanted.values().next().value!;
      wanted.delete(number);
      if (thumbs.value[number - 1]) continue;
      const page = await opened.getPage(number);
      const natural = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 220 / Math.max(natural.width, natural.height)) });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport, background: "rgb(255,255,255)" }).promise;
      if (gone) break;
      thumbs.value[number - 1] = canvas.toDataURL("image/jpeg", 0.7);
      page.cleanup();
    }
  } catch {
    // A page that cannot be drawn keeps its number and can still be picked.
  } finally {
    drawing = false;
  }
}
function observe(tile: unknown, number: number) {
  if (!(tile instanceof HTMLElement) || !watcher) return;
  tile.dataset.page = String(number);
  watcher.observe(tile);
}

onMounted(async () => {
  watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const number = Number((entry.target as HTMLElement).dataset.page);
      if (entry.isIntersecting && !thumbs.value[number - 1]) wanted.add(number);
      else wanted.delete(number);
    }
    void draw();
  }, { rootMargin: "400px" });
  try {
    task = await openPdf(new Uint8Array(await props.file.arrayBuffer()));
    const document = await task.promise;
    if (gone) return;
    if (document.numPages > deviceLimits.pages) {
      problem.value = "This PDF has more pages than this browser can show at once.";
      return;
    }
    opened = document;
    thumbs.value = Array(document.numPages).fill("");
    count.value = document.numPages;
  } catch {
    if (!gone) problem.value = "This PDF could not be read. Use an unencrypted, undamaged PDF.";
  }
});
onBeforeUnmount(() => {
  gone = true;
  watcher?.disconnect();
  if (canvas) canvas.width = canvas.height = 0;
  void task?.destroy().catch(() => {});
});
</script>
<template>
  <div class="pages">
    <div class="pages-head">
      <span v-if="problem" class="message error" role="alert">{{ problem }}</span>
      <span v-else-if="!count" role="status">Opening…</span>
      <span v-else-if="everything">All {{ count }} pages. Click pages to pick some.</span>
      <span v-else>{{ chosen.length }} of {{ count }} pages{{ ordered ? ", in the order clicked" : "" }}</span>
      <button class="button button-quiet" type="button" :disabled="everything || disabled" @click="pages = ''">All pages</button>
    </div>
    <ol class="pages-grid">
      <li v-for="number in count" :key="number">
        <button
          :ref="(tile) => observe(tile, number)"
          type="button"
          class="page-tile"
          :class="{ picked: chosen.includes(number - 1) }"
          :aria-pressed="chosen.includes(number - 1)"
          :aria-label="`Page ${number}`"
          :disabled="disabled"
          @click="toggle(number - 1)"
        >
          <img
            v-if="thumbs[number - 1]"
            :src="thumbs[number - 1]"
            alt=""
            :style="rotation && (everything || chosen.includes(number - 1)) ? { transform: `rotate(${rotation}deg)` } : undefined"
          />
          <span class="page-number">{{ number }}</span>
          <span v-if="ordered && chosen.includes(number - 1)" class="page-order">{{ chosen.indexOf(number - 1) + 1 }}</span>
        </button>
      </li>
    </ol>
  </div>
</template>
