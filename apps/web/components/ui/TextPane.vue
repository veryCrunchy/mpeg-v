<script setup lang="ts">
import { WrapText } from "lucide-vue-next";
import { hasLongLine, lineCount, placeOf } from "~/utils/textView";

const text = defineModel<string>({ required: true });
const props = defineProps<{
  label: string;
  placeholder?: string;
  /** For reading text rather than writing it. */
  readonly?: boolean;
  disabled?: boolean;
}>();
const area = ref<HTMLTextAreaElement>(), gutter = ref<HTMLElement>();
// Lines wrap when one is too long to scroll along, until the reader picks for themselves.
const chosen = ref<boolean>();
const wrapped = computed(() => chosen.value ?? hasLongLine(text.value));
const lines = computed(() => lineCount(text.value));
const numbers = computed(() => {
  let all = "";
  for (let line = 1; line <= lines.value; line++) all += `${line}\n`;
  return all;
});
// A box for reading is as tall as its text, up to a point; one for writing fills its place.
const rows = computed(() =>
  !props.readonly
    ? undefined
    : wrapped.value
    ? text.value.length > 600 ? 10 : 4
    : Math.min(Math.max(lines.value + 1, 3), 14)
);
const place = ref<{ line: number; column: number }>();
function locate() {
  const box = area.value;
  place.value = box && document.activeElement === box
    ? placeOf(box.value, box.selectionDirection === "backward" ? box.selectionStart : box.selectionEnd)
    : undefined;
}
function follow() {
  if (gutter.value && area.value) gutter.value.scrollTop = area.value.scrollTop;
}
watch(wrapped, () => nextTick(follow));
</script>
<template>
  <div class="text-pane" :class="{ 'text-pane-shown': readonly }">
    <div class="text-pane-box">
      <pre
        v-if="!wrapped"
        ref="gutter"
        class="text-pane-lines"
        :style="{ width: `${String(lines).length}ch` }"
        aria-hidden="true"
      >{{ numbers }}</pre>
      <textarea
        ref="area"
        v-model="text"
        class="text-pane-area"
        :class="{ wrapped }"
        :aria-label="label"
        :placeholder="placeholder"
        :readonly="readonly"
        :disabled="disabled"
        :rows="rows"
        :wrap="wrapped ? 'soft' : 'off'"
        spellcheck="false"
        autocapitalize="off"
        autocomplete="off"
        @scroll="follow"
        @input="locate"
        @keyup="locate"
        @click="locate"
        @select="locate"
        @focus="locate"
        @blur="place = undefined"
      />
    </div>
    <div class="text-pane-foot">
      <span class="text-pane-count">
        <template v-if="text">
          {{ lines.toLocaleString() }} {{ lines === 1 ? "line" : "lines" }} · {{ text.length.toLocaleString() }}
          {{ text.length === 1 ? "character" : "characters" }}
          <template v-if="place"> · line {{ place.line.toLocaleString() }}, column {{ place.column.toLocaleString() }}</template>
        </template>
        <slot v-else name="empty" />
      </span>
      <slot />
      <button
        class="icon-button"
        type="button"
        :aria-pressed="wrapped"
        aria-label="Wrap long lines"
        title="Wrap long lines"
        :disabled="!text"
        @click="chosen = !wrapped"
      >
        <WrapText aria-hidden="true" />
      </button>
    </div>
  </div>
</template>
