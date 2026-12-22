<script setup lang="ts">
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { CharacterCount, Placeholder } from "@tiptap/extensions";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, useEditor, VueNodeViewRenderer } from "@tiptap/vue-3";
import { BubbleMenu } from "@tiptap/vue-3/menus";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Ban,
  Baseline,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Bold,
  Check,
  Code,
  Ellipsis,
  Highlighter,
  Image,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Plus,
  Redo2,
  RemoveFormatting,
  Rows3,
  SquareCode,
  Strikethrough,
  Subscript,
  Superscript,
  Table,
  TableCellsMerge,
  TableCellsSplit,
  TextQuote,
  Trash2,
  Type,
  Underline,
  Undo2,
  Unlink,
} from "lucide-vue-next";
import type { Component } from "vue";
import {
  clearFormatting,
  codeBlock,
  DocTyping,
  insertTable,
  keysText,
  type DocEntry,
} from "~/utils/together/docEditor";
import { docExtensions } from "~/utils/together/docSchema";
import { dataUrl, shrinkImage } from "~/utils/together/image";
import {
  HEADING_LEVELS,
  linkHref,
  markColour,
  markColours,
  textColour,
  textColours,
  toMarkdown,
  toPlainText,
  type DocNode,
} from "~/utils/together/markdown";
import { bodyOf, imageType } from "~/utils/together/model";
import type { TogetherRoomState } from "~/composables/useTogetherRoom";
import DocCode from "./DocCode.vue";

const props = defineProps<{ room: TogetherRoomState; id: string; title: string }>();
/** Files dropped or pasted here that are not pictures: the room opens them. */
const emit = defineEmits<{ files: [files: File[]] }>();

const mac = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform);
const coarse = import.meta.client && matchMedia("(pointer: coarse)").matches;
const keys = (combo: string) => keysText(combo, mac);

type Block = "p" | `h${number}`;
const blocks: [Block, string][] = [
  ["p", "Text"],
  ...Array.from({ length: HEADING_LEVELS }, (_, index) => [`h${index + 1}`, `Heading ${index + 1}`] as [Block, string]),
];

const me = props.room.me.value;
const limits = props.room.limits;
const picker = ref<HTMLInputElement>();
const busy = ref(false), note = ref("");
let noteTimer: ReturnType<typeof setTimeout> | undefined;
function say(text: string) {
  note.value = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => (note.value = ""), 6000);
}

const editor = useEditor({
  // The page carries the editor's few base styles itself.
  injectCSS: false,
  extensions: [
    ...docExtensions({
      codeBlock: codeBlock(VueNodeViewRenderer(DocCode)),
      imageBytes: limits.value.imageBytes,
    }),
    DocTyping.configure({
      link: () => openLink(true),
      picture: () => picker.value?.click(),
      files: (files, at) => void addFiles(files, at),
      imageBytes: () => limits.value.imageBytes,
      skipped: (count) => say(count === 1 ? "1 picture was too large and was left out." : `${count} pictures were too large and were left out.`),
    }),
    Placeholder.configure({ placeholder: "Start typing" }),
    CharacterCount,
    // Everyone edits the same shared text; undo takes back only this person's typing.
    Collaboration.configure({ fragment: bodyOf(props.room.doc, props.id) ?? null }),
    CollaborationCaret.configure({
      provider: { awareness: props.room.awareness },
      // Shown to others with the name and colour the relay vouches for.
      user: { name: me?.name ?? "", color: me?.color ?? "#a7aaa5" },
    }),
  ],
  editorProps: {
    attributes: {
      class: "doc-body",
      role: "textbox",
      "aria-multiline": "true",
      "aria-label": props.title,
    },
  },
});

const active = (name: string, attrs?: Record<string, unknown>) =>
  Boolean(editor.value?.isActive(name, attrs));
const block = computed<Block>({
  get: () => blocks.map(([value]) => value).find((value) =>
    value !== "p" && active("heading", { level: Number(value.slice(1)) })
  ) ?? "p",
  set(value) {
    const chain = editor.value?.chain().focus();
    if (value === "p") chain?.setParagraph().run();
    else chain?.setHeading({ level: Number(value.slice(1)) as 1 | 2 | 3 | 4 }).run();
  },
});

// Every control, in the order the bar shows them. `rank` says which stay when the bar is narrow.
interface Tool extends DocEntry {
  group: "text" | "colour" | "list" | "align" | "insert" | "history";
  rank: number;
}
const textNames = ["Red", "Orange", "Yellow", "Green", "Blue", "Violet", "Pink", "Grey"];
const markNames = ["Yellow", "Green", "Blue", "Pink", "Orange"];
const sides = [
  { id: "left", label: "Left", icon: AlignLeft, keys: "Mod-Shift-l" },
  { id: "center", label: "Centre", icon: AlignCenter, keys: "Mod-Shift-e" },
  { id: "right", label: "Right", icon: AlignRight, keys: "Mod-Shift-r" },
  { id: "justify", label: "Justify", icon: AlignJustify, keys: "Mod-Shift-j" },
] as const;

const tools = computed<Tool[]>(() => {
  const current = editor.value;
  if (!current) return [];
  const run = () => current.chain().focus();
  const can = () => current.can();
  const on = (name: string) => current.isActive(name);
  const toggle = (
    id: string, label: string, icon: Component, combo: string, group: Tool["group"], rank: number, act: () => void,
  ): Tool => ({ id, label, icon, keys: keys(combo), on: on(id), run: act, group, rank });

  const colour = textColour(current.getAttributes("textStyle").color);
  const marked = on("highlight") ? markColour(current.getAttributes("highlight").color) ?? markColours[0] : undefined;
  const side = sides.find((entry) => current.isActive({ textAlign: entry.id }))?.id ?? "left";
  const inTable = on("table");
  const header = inTable && current.state.selection.$from.node(1)?.firstChild?.firstChild?.type.name === "tableHeader";
  const listed = can().sinkListItem("listItem") || can().sinkListItem("taskItem");
  const nested = can().liftListItem("listItem") || can().liftListItem("taskItem");

  const table: DocEntry[] = [
    { id: "row-above", label: "Add row above", icon: BetweenHorizontalEnd, run: () => run().addRowBefore().run() },
    { id: "row-below", label: "Add row below", icon: BetweenHorizontalStart, run: () => run().addRowAfter().run() },
    { id: "row-delete", label: "Delete row", icon: Trash2, run: () => run().deleteRow().run() },
    { id: "column-left", label: "Add column left", icon: BetweenVerticalEnd, rule: true, run: () => run().addColumnBefore().run() },
    { id: "column-right", label: "Add column right", icon: BetweenVerticalStart, run: () => run().addColumnAfter().run() },
    { id: "column-delete", label: "Delete column", icon: Trash2, run: () => run().deleteColumn().run() },
    { id: "header", label: "Header row", icon: Rows3, rule: true, on: header, run: () => run().toggleHeaderRow().run() },
    { id: "merge", label: "Merge cells", icon: TableCellsMerge, off: !can().mergeCells(), run: () => run().mergeCells().run() },
    { id: "split", label: "Split cell", icon: TableCellsSplit, off: !can().splitCell(), run: () => run().splitCell().run() },
    { id: "table-delete", label: "Delete table", icon: Trash2, rule: true, run: () => run().deleteTable().run() },
  ];

  return [
    toggle("bold", "Bold", Bold, "Mod-b", "text", 1, () => run().toggleBold().run()),
    toggle("italic", "Italic", Italic, "Mod-i", "text", 2, () => run().toggleItalic().run()),
    toggle("underline", "Underline", Underline, "Mod-u", "text", 8, () => run().toggleUnderline().run()),
    toggle("strike", "Strikethrough", Strikethrough, "Mod-Shift-s", "text", 14, () => run().toggleStrike().run()),
    toggle("code", "Code", Code, "Mod-e", "text", 15, () => run().toggleCode().run()),
    toggle("subscript", "Subscript", Subscript, "Mod-,", "text", 23, () => run().toggleSubscript().run()),
    toggle("superscript", "Superscript", Superscript, "Mod-.", "text", 24, () => run().toggleSuperscript().run()),
    {
      id: "clear", label: "Clear formatting", icon: RemoveFormatting, keys: keys("Mod-\\"),
      group: "text", rank: 21, run: () => clearFormatting(current),
    },
    {
      id: "colour", label: "Text colour", icon: Baseline, on: Boolean(colour), grid: true, group: "colour", rank: 11,
      items: [
        ...textColours.map((value, index): DocEntry => ({
          id: `colour-${index}`, label: textNames[index]!, colour: value, on: colour === value,
          run: () => run().setMark("textStyle", { color: value }).run(),
        })),
        {
          id: "colour-none", label: "No colour", icon: Ban,
          run: () => run().setMark("textStyle", { color: null }).removeEmptyTextStyle().run(),
        },
      ],
    },
    {
      id: "highlight", label: "Highlight", icon: Highlighter, on: Boolean(marked), grid: true, group: "colour", rank: 10,
      items: [
        ...markColours.map((value, index): DocEntry => ({
          id: `highlight-${index}`, label: markNames[index]!, colour: value, on: marked === value,
          // The first is the plain highlight, which Markdown can say on its own.
          run: () => run().setHighlight(index ? { color: value } : undefined).run(),
        })),
        { id: "highlight-none", label: "No highlight", icon: Ban, run: () => run().unsetHighlight().run() },
      ],
    },
    {
      id: "link", label: "Link", icon: Link, keys: keys("Mod-k"), on: on("link"),
      group: "colour", rank: 3, run: () => openLink(),
    },
    toggle("bulletList", "Bulleted list", List, "Mod-Shift-8", "list", 4, () => run().toggleBulletList().run()),
    toggle("orderedList", "Numbered list", ListOrdered, "Mod-Shift-7", "list", 9, () => run().toggleOrderedList().run()),
    toggle("taskList", "Task list", ListTodo, "Mod-Shift-9", "list", 7, () => run().toggleTaskList().run()),
    {
      id: "outdent", label: "Outdent", icon: IndentDecrease, keys: keys("Shift-Tab"), off: !nested,
      group: "list", rank: 20,
      run: () => void (run().liftListItem("listItem").run() || run().liftListItem("taskItem").run()),
    },
    {
      id: "indent", label: "Indent", icon: IndentIncrease, keys: "Tab", off: !listed,
      group: "list", rank: 19,
      run: () => void (run().sinkListItem("listItem").run() || run().sinkListItem("taskItem").run()),
    },
    {
      id: "align", label: "Align", icon: sides.find((entry) => entry.id === side)!.icon,
      on: side !== "left", group: "align", rank: 18,
      items: sides.map((entry): DocEntry => ({
        id: `align-${entry.id}`, label: entry.label, icon: entry.icon, keys: keys(entry.keys), on: side === entry.id,
        run: () => entry.id === "left" ? run().unsetTextAlign().run() : run().setTextAlign(entry.id).run(),
      })),
    },
    toggle("blockquote", "Quote", TextQuote, "Mod-Shift-b", "insert", 17, () => run().toggleBlockquote().run()),
    toggle("codeBlock", "Code block", SquareCode, "Mod-Alt-c", "insert", 16, () => run().toggleCodeBlock().run()),
    inTable
      // In a table its own choices are what is wanted, so they stay within reach.
      ? { id: "table", label: "Table", icon: Table, on: true, items: table, group: "insert", rank: 2.5 }
      : {
        id: "table", label: "Table", icon: Table, keys: keys("Mod-Alt-t"),
        group: "insert", rank: 13, run: () => insertTable(current),
      },
    {
      id: "picture", label: "Picture", icon: Image, keys: keys("Mod-Alt-p"), off: inTable,
      group: "insert", rank: 12, run: () => picker.value?.click(),
    },
    { id: "divider", label: "Divider", icon: Minus, keys: "---", group: "insert", rank: 22, run: () => run().setHorizontalRule().run() },
    {
      id: "undo", label: "Undo", icon: Undo2, keys: keys("Mod-z"), off: !can().undo(),
      group: "history", rank: 5, run: () => run().undo().run(),
    },
    {
      id: "redo", label: "Redo", icon: Redo2, keys: keys("Mod-Shift-z"), off: !can().redo(),
      group: "history", rank: 6, run: () => run().redo().run(),
    },
  ];
});
const tip = (entry: DocEntry) => (entry.keys ? `${entry.label} (${entry.keys})` : entry.label);

// The bar is one row. What does not fit goes behind More, least used first.
const bar = ref<HTMLElement>();
const size = reactive({ width: 0, hit: 30, select: 131, pad: 16 });
const GAP = 2, RULE = 9;
function measure() {
  const element = bar.value;
  if (!element) return;
  const style = getComputedStyle(element);
  size.width = element.clientWidth;
  size.pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
  size.hit = element.querySelector<HTMLElement>(".icon-button")?.offsetWidth || size.hit;
  size.select = element.querySelector<HTMLElement>(".doc-style")?.offsetWidth || size.select;
}
let watcher: ResizeObserver | undefined;
onMounted(() => {
  measure();
  watcher = new ResizeObserver(measure);
  if (bar.value) watcher.observe(bar.value);
});
onBeforeUnmount(() => {
  watcher?.disconnect();
  clearTimeout(noteTimer);
});
const layout = computed(() => {
  const all = tools.value;
  // A narrow bar has no room to spend on lines between groups.
  const ruled = size.width >= 480;
  const room = size.width - size.pad - size.select - GAP;
  const ranked = [...all].sort((a, b) => a.rank - b.rank);
  for (let count = all.length; ; count--) {
    const keep = new Set(ranked.slice(0, count).map((tool) => tool.id));
    const shown = all.filter((tool) => keep.has(tool.id));
    let cost = (shown.length + (count < all.length ? 1 : 0)) * (size.hit + GAP);
    if (ruled) cost += RULE * shown.filter((tool, index) => !index || tool.group !== shown[index - 1]!.group).length;
    if (cost <= room || !count) return { shown, hidden: all.filter((tool) => !keep.has(tool.id)), ruled };
  }
});
const groups: Partial<Record<Tool["group"], { label: string; icon: Component }>> = {
  text: { label: "Text", icon: Type },
  list: { label: "List", icon: List },
  insert: { label: "Insert", icon: Plus },
};
const more = computed<DocEntry>(() => {
  const items: DocEntry[] = [];
  const sorted = new Map<Tool["group"], Tool[]>();
  for (const tool of layout.value.hidden) sorted.set(tool.group, [...(sorted.get(tool.group) ?? []), tool]);
  for (const [group, list] of sorted) {
    const named = groups[group];
    // Three or more of a kind get a menu of their own.
    if (named && list.length > 2) items.push({ id: `more-${group}`, ...named, items: list });
    else items.push(...list);
  }
  return { id: "more", label: "More", icon: Ellipsis, items };
});

// Links are edited in a small row under the toolbar; the page cannot open a prompt inside Discord.
const linking = ref(false), address = ref(""), linkProblem = ref(false);
const linkInput = ref<HTMLInputElement>();
function openLink(keep = false) {
  address.value = String(editor.value?.getAttributes("link").href ?? "");
  linkProblem.value = false;
  linking.value = keep || !linking.value;
  if (linking.value) void nextTick(() => linkInput.value?.focus());
}
function applyLink() {
  const current = editor.value;
  if (!current) return;
  let value = address.value.trim();
  if (!value) return removeLink();
  if (!/^[a-z][a-z\d+.-]*:/i.test(value)) value = `https://${value}`;
  const href = linkHref(value);
  if (!href) return void (linkProblem.value = true);
  if (current.state.selection.empty && !current.isActive("link")) {
    current.chain().focus().insertContent({
      type: "text",
      text: href,
      marks: [{ type: "link", attrs: { href } }],
    }).run();
  } else current.chain().focus().extendMarkRange("link").setLink({ href }).run();
  linking.value = false;
}
function removeLink() {
  editor.value?.chain().focus().extendMarkRange("link").unsetLink().run();
  linking.value = false;
}

// The marks used most float over a selection.
const scroller = ref<HTMLElement>();
const quick = computed(() =>
  ["bold", "italic", "underline", "strike", "code", "link"]
    .map((id) => tools.value.find((tool) => tool.id === id))
    .filter((tool): tool is Tool => Boolean(tool))
);
const marking = computed(() => active("highlight"));
function selected({ view, state, from, to, element }: {
  view: EditorView; state: EditorState; from: number; to: number; element: HTMLElement;
}) {
  const { selection } = state;
  if (selection.empty || !(selection instanceof TextSelection) || selection.$from.parent.type.spec.code) return false;
  if (!state.doc.textBetween(from, to, " ").trim()) return false;
  return view.hasFocus() || element.contains(document.activeElement);
}

/** Puts pictures into the text where the caret is, or where they were dropped. */
async function addFiles(files: File[], at?: number) {
  const current = editor.value;
  if (!current) return;
  const pictures = files.filter((file) => file.type.startsWith("image/") && file.type !== "image/svg+xml");
  const others = files.filter((file) => !pictures.includes(file));
  const limit = limits.value;
  busy.value = Boolean(pictures.length);
  note.value = "";
  try {
    for (const file of pictures) {
      const image = await shrinkImage(file, limit.imageBytes);
      const src = dataUrl(image.bytes, imageType(image.bytes) ?? "image/png");
      if (props.room.bytes.value + src.length > limit.roomBytes * 0.97) {
        throw new Error("This room is full. Remove something first.");
      }
      const $at = at === undefined
        ? current.state.selection.$from
        // Others may have shortened the text while the picture was made smaller.
        : current.state.doc.resolve(Math.min(at, current.state.doc.content.size));
      // A table cell holds text only.
      for (let depth = $at.depth; depth > 0; depth--) {
        if ($at.node(depth).type.name === "table") throw new Error("Pictures go outside tables.");
      }
      // A dropped picture goes under the line it was dropped on, not into the middle of a word.
      if (at !== undefined) at = $at.parent.isTextblock ? $at.after() : $at.pos;
      const picture = { type: "image", attrs: { src, alt: file.name.replace(/\.[^.]+$/, "").slice(0, 300) || null } };
      const chain = current.chain().focus();
      const placed = at === undefined ? chain.insertContent(picture).run() : chain.insertContentAt(at, picture).run();
      if (!placed) throw new Error("This picture could not be added.");
      at = undefined;
      // The new picture is left selected, and the next thing typed or added would
      // take its place. The caret goes under it instead.
      const { selection, doc } = current.state;
      if (selection instanceof NodeSelection && selection.node.type.name === "image") {
        const under = selection.to;
        if (doc.resolve(under).nodeAfter?.isTextblock) current.commands.setTextSelection(under + 1);
        else current.chain().insertContentAt(under, { type: "paragraph" }).setTextSelection(under + 1).run();
      }
      props.room.bytes.value += src.length;
    }
  } catch (error) {
    say(error instanceof Error ? error.message : "This picture could not be added.");
  } finally {
    busy.value = false;
  }
  if (others.length) emit("files", others);
}
function picked(event: Event) {
  const input = event.target as HTMLInputElement;
  void addFiles([...(input.files ?? [])]);
  input.value = "";
}

const counted = computed(() => {
  const count = editor.value?.storage.characterCount as
    | { words(): number; characters(): number }
    | undefined;
  if (!count) return "";
  const words = count.words(), characters = count.characters();
  return `${words.toLocaleString()} ${words === 1 ? "word" : "words"} · ${characters.toLocaleString()} ${characters === 1 ? "character" : "characters"}`;
});

/** The document as a Markdown or plain text file. */
function exportAs(kind: "md" | "txt"): Blob {
  const json = (editor.value?.getJSON() ?? { type: "doc" }) as DocNode;
  return kind === "md"
    ? new Blob([toMarkdown(json)], { type: "text/markdown" })
    : new Blob([toPlainText(json)], { type: "text/plain" });
}
defineExpose({ exportAs, addFiles });
</script>

<template>
  <div class="doc">
    <div ref="bar" class="doc-bar" role="toolbar" aria-label="Formatting">
      <span class="doc-style" :title="`Paragraph style (${keys('Mod-Alt-0')} to ${HEADING_LEVELS})`">
        <UiSelect v-model="block" label="Paragraph style" :options="blocks" />
      </span>
      <template v-for="(tool, index) in layout.shown" :key="tool.id">
        <span
          v-if="layout.ruled && (!index || tool.group !== layout.shown[index - 1]!.group)"
          class="board-rule"
          aria-hidden="true"
        />
        <TogetherDocMenu v-if="tool.items" :entry="tool" />
        <button
          v-else
          type="button"
          class="icon-button"
          :title="tip(tool)"
          :aria-label="tool.label"
          :aria-pressed="tool.on"
          :aria-expanded="tool.id === 'link' ? linking : undefined"
          :disabled="tool.off"
          @click="tool.run?.()"
        >
          <component :is="tool.icon" aria-hidden="true" />
        </button>
      </template>
      <TogetherDocMenu v-if="more.items?.length" :entry="more" />
    </div>
    <form v-if="linking" class="doc-link" @submit.prevent="applyLink">
      <input
        ref="linkInput"
        v-model="address"
        class="text-input"
        type="text"
        inputmode="url"
        placeholder="https://"
        aria-label="Link address"
        :aria-invalid="linkProblem"
        @keydown.esc.prevent="linking = false"
      />
      <button type="submit" class="icon-button" title="Apply" aria-label="Apply link">
        <Check aria-hidden="true" />
      </button>
      <button
        v-if="active('link')"
        type="button"
        class="icon-button"
        title="Remove link"
        aria-label="Remove link"
        @click="removeLink"
      >
        <Unlink aria-hidden="true" />
      </button>
    </form>
    <div ref="scroller" class="doc-scroll">
      <EditorContent :editor="editor" class="doc-page" />
      <BubbleMenu
        v-if="editor && scroller"
        class="doc-bubble"
        :editor="editor"
        :should-show="selected"
        :options="{ placement: coarse ? 'bottom' : 'top', offset: 8, flip: true, shift: { padding: 8 }, scrollTarget: scroller }"
      >
        <button
          v-for="tool in quick.slice(0, 5)"
          :key="tool.id"
          type="button"
          class="icon-button"
          :title="tip(tool)"
          :aria-label="tool.label"
          :aria-pressed="tool.on"
          @click="tool.run?.()"
        >
          <component :is="tool.icon" aria-hidden="true" />
        </button>
        <button
          type="button"
          class="icon-button"
          :title="`Highlight (${keys('Mod-Shift-h')})`"
          aria-label="Highlight"
          :aria-pressed="marking"
          @click="editor.chain().focus().toggleHighlight().run()"
        >
          <Highlighter aria-hidden="true" />
        </button>
        <button
          v-for="tool in quick.slice(5)"
          :key="tool.id"
          type="button"
          class="icon-button"
          :title="tip(tool)"
          :aria-label="tool.label"
          :aria-pressed="tool.on"
          @click="tool.run?.()"
        >
          <component :is="tool.icon" aria-hidden="true" />
        </button>
      </BubbleMenu>
    </div>
    <p class="doc-count">{{ counted }}</p>
    <p v-if="busy || note" class="board-note" role="status">{{ busy ? "Adding…" : note }}</p>
    <input
      ref="picker"
      class="sr-only"
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
      multiple
      tabindex="-1"
      aria-hidden="true"
      @change="picked"
    />
  </div>
</template>
