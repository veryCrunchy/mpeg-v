<script setup lang="ts">
import { Tabs } from "@ark-ui/vue/tabs";
import {
  Download,
  Ellipsis,
  FileText,
  FolderOpen,
  Image as Picture,
  Pencil,
  Plus,
  Send,
  Shapes,
  Trash2,
  UserPlus,
  WifiOff,
  X,
} from "lucide-vue-next";
import {
  BOARD_EXTENSION,
  BOARD_FILE_BYTES,
  BOARD_TYPE,
  readBoardFile,
  writeBoardFile,
  writeBoardFiles,
} from "~/utils/together/boardFile";
import {
  isRoomBoard as isBoard,
  isRoomPicture as isPicture,
  isRoomText as isText,
} from "~/utils/together/files";
import { fileName, saveBlob } from "~/utils/together/image";
import {
  bodyOf,
  itemsOf,
  newId,
  readShapes,
  shapesOf,
  TITLE_LENGTH,
  writeShape,
} from "~/utils/together/model";
import { MOST_SHAPES } from "~/composables/useTogetherBoard";
import type { TogetherTicket } from "~/composables/useTogetherRoom";

const props = defineProps<{
  /** Gets a ticket for one connection to the room. See `useTogetherTicket`. */
  ticket: TogetherTicket;
  /**
   * Posts a file to the call's chat, with any further files in the same
   * message. Left out, the option is not offered.
   */
  send?: (
    blob: Blob,
    name: string,
    also?: { blob: Blob; name: string }[],
  ) => Promise<{ sent: true; link: string } | { sent: false; reason: string }>;
  /** How many bytes one message to the call's chat may carry. Discord allows more in boosted servers. */
  sendLimit?: () => Promise<number>;
  /** Files to open as soon as the room is ready, for example from the toolbox. */
  files?: File[];
  /**
   * Asks people in through Discord. Resolves with a sentence to show when
   * that did not work. Left out, there is no Invite button.
   */
  invite?: () => Promise<string>;
  /** Says once that the room was opened again and what was open before is gone. */
  reopened?: boolean;
}>();
/** The copy of the room held here is out of date: mount the room afresh. */
const emit = defineEmits<{ reset: [] }>();

const room = useTogetherRoom(props.ticket);
const { status, reason, ready, items, current, people, bytes, limits, kept, save } = room;
watch(room.stale, (stale) => stale && emit("reset"));
const item = computed(() => items.value.find((entry) => entry.id === current.value));
const board = ref<{
  exportAs(kind: "png" | "svg", mostBytes?: number): Promise<Blob>;
  addFiles(files: File[]): Promise<void>;
}>();
const doc = ref<{ exportAs(kind: "md" | "txt"): Blob; addFiles(files: File[]): Promise<void> }>();
const picker = ref<HTMLInputElement>();
const nameInput = ref<HTMLInputElement>();
const notice = ref(
  props.reopened
    ? "Opened again from the last save. Changes made while disconnected were not kept."
    : "",
);
const working = ref(false);
const reminded = ref(false);
const asking = ref<"rename" | "delete" | null>(null);
const draft = ref("");
const root = ref<HTMLElement>();
watch(current, (_shown, before) => {
  asking.value = null;
  // The first tab to show is not a move away from what a note was about.
  if (before) notice.value = "";
  // With many tabs the list scrolls; the open one stays in sight.
  void nextTick(() =>
    root.value?.querySelector(".together-tab[data-selected]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" })
  );
});

/** Who else has each board or document open, by its ID. */
const watchers = computed(() => {
  const map = new Map<string, { id: string; name: string; color: string }[]>();
  for (const entry of people.value) {
    const list = map.get(entry.view) ?? [];
    list.push(entry.user);
    map.set(entry.view, list);
  }
  return map;
});
const nearlyFull = computed(() => bytes.value > limits.value.roomBytes * 0.85);
const roomFor = computed(() => items.value.length < limits.value.items);

// A room kept in a message is the one board or document that message is about.
const adding = computed(() => [
  ...(kept.value ? [] : [
    { id: "board", label: "Board", icon: Shapes, disabled: !roomFor.value },
    { id: "doc", label: "Document", icon: FileText, disabled: !roomFor.value },
  ]),
  { id: "open", label: "Open a file", icon: FolderOpen },
]);
function add(choice: string) {
  if (choice === "open") picker.value?.click();
  else room.add(choice === "doc" ? "doc" : "board");
}
const managing = computed(() => [
  { id: "rename", label: "Rename", icon: Pencil },
  ...(kept.value ? [] : [{ id: "delete", label: "Delete", icon: Trash2 }]),
]);

// Saving into the room's message is the relay's work; this only says how it stands.
const saveLabel = computed(() => {
  const state = save.value?.state;
  return state === "saving"
    ? "Saving…"
    : state === "saved"
    ? "Saved"
    : state === "failed" || state === "stopped"
    ? "Not saved"
    : "";
});
const saveTrouble = computed(() =>
  save.value?.state === "failed" || save.value?.state === "stopped"
    ? `Not saved: ${save.value.reason ?? "try again shortly."}`
    : ""
);
const savedWhen = computed(() =>
  save.value?.at ? `Last saved ${new Date(save.value.at).toLocaleTimeString()}` : undefined
);
// Only a browser can draw a board, so the relay asks one for the picture it saves.
room.paints(async (id, most) =>
  item.value?.id === id && item.value.kind === "board"
    ? board.value?.exportAs("png", most)
    : undefined
);
const inviting = ref(false);
async function askIn() {
  if (!props.invite || inviting.value) return;
  inviting.value = true;
  try {
    const trouble = await props.invite();
    if (trouble) notice.value = trouble;
  } finally {
    inviting.value = false;
  }
}
function manage(choice: string) {
  if (!item.value) return;
  asking.value = choice === "rename" ? "rename" : "delete";
  draft.value = item.value.title;
  if (choice === "rename") void nextTick(() => nameInput.value?.select());
}
function rename() {
  if (item.value && draft.value.trim()) room.rename(item.value.id, draft.value);
  asking.value = null;
}
function remove() {
  if (item.value) room.remove(item.value.id);
  asking.value = null;
}

// A board leaves as a picture, as a board file that opens as a board again, or
// as both in one message. A document's Markdown already opens as a document.
const outputs = computed(() => [
  ...(item.value?.kind === "board"
    ? [
      { id: "png", label: "PNG", icon: Download },
      { id: "svg", label: "SVG", icon: Download },
      { id: "board", label: "Board file, to edit later", icon: Download },
      ...(props.send
        ? [
          { id: "send-board", label: "Send to chat, to edit later", icon: Send },
          { id: "send", label: "Send picture to chat", icon: Picture },
        ]
        : []),
    ]
    : [
      { id: "md", label: "Markdown", icon: Download },
      { id: "txt", label: "Plain text", icon: Download },
      ...(props.send ? [{ id: "send", label: "Send to chat", icon: Send }] : []),
    ]),
]);
const SEND_BYTES = 10 * 1024 * 1024;
/** Kept free in every message for what goes around its files. */
const SEND_SPARE = 16 * 1024;
const shapesIn = (id: string) => {
  const shapes = shapesOf(room.doc, id);
  if (!shapes) throw new Error("Still loading. Try again.");
  return readShapes(shapes);
};
/** The open board as a board file. */
const boardFile = (id: string, title: string) =>
  new Blob([writeBoardFile(title, shapesIn(id))], { type: BOARD_TYPE });
type Sendable = { blob: Blob; name: string };
/**
 * A board for the chat: its picture, and with `editable` its board file. What
 * does not fit into one message is spread over several, the board file as
 * parts that go back together when they are opened.
 */
async function boardMessages(id: string, title: string, editable: boolean, most: number): Promise<Sendable[][]> {
  const picture = {
    blob: await board.value!.exportAs("png", most - SEND_SPARE),
    name: fileName(title, "png"),
  };
  if (!editable) return [[picture]];
  // The first part shares its message with the picture when that leaves it half or more.
  const shared = picture.blob.size <= most / 2;
  const rest = most - SEND_SPARE;
  const texts = writeBoardFiles(title, shapesIn(id), {
    first: shared ? rest - picture.blob.size : rest,
    rest,
  }, newId());
  const parts = texts.map((text, index) => ({
    blob: new Blob([text], { type: BOARD_TYPE }),
    name: fileName(
      texts.length > 1 ? `${title.slice(0, 44)} ${index + 1} of ${texts.length}` : title,
      BOARD_EXTENSION,
    ),
  }));
  return shared
    ? [[picture, parts[0]!], ...parts.slice(1).map((part) => [part])]
    : [[picture], ...parts.map((part) => [part])];
}
/** Takes the open board or document out of the room: as a download, or into the call's chat. */
async function output(choice: string) {
  const open = item.value;
  if (!open || working.value) return;
  working.value = true;
  notice.value = "";
  try {
    if (choice === "board" && open.kind === "board") {
      saveBlob(boardFile(open.id, open.title), fileName(open.title, BOARD_EXTENSION));
      return;
    }
    const sending = choice === "send" || choice === "send-board";
    const kind = open.kind === "board"
      ? (choice === "svg" ? "svg" : "png")
      : (choice === "txt" ? "txt" : "md");
    if (!(open.kind === "board" ? board.value : doc.value)) throw new Error("Still loading. Try again.");
    if (!sending) {
      const blob = open.kind === "board"
        ? await board.value!.exportAs(kind as "png" | "svg")
        : doc.value!.exportAs(kind as "md" | "txt");
      return saveBlob(blob, fileName(open.title, kind));
    }
    const most = (await props.sendLimit?.()) ?? SEND_BYTES;
    const editable = choice === "send-board" && open.kind === "board";
    const messages = open.kind === "board"
      ? await boardMessages(open.id, open.title, editable, most)
      : [[{ blob: doc.value!.exportAs(kind as "md" | "txt"), name: fileName(open.title, kind) }]];
    let done = 0;
    for (const [first, ...also] of messages) {
      let result: Awaited<ReturnType<NonNullable<typeof props.send>>>;
      try {
        result = await props.send!(first!.blob, first!.name, also);
      } catch (error) {
        // Part of a board in chat is worth saying, so the rest can follow.
        if (!done) throw error;
        throw new Error(
          `Sent ${done} of ${messages.length} messages, then: ${
            error instanceof Error ? error.message : "that did not work."
          }`,
        );
      }
      if (!result.sent) {
        notice.value = "This cannot be sent to this chat. Download it instead.";
        return;
      }
      done++;
      if (messages.length > 1) notice.value = `Sending ${done} of ${messages.length}…`;
    }
    notice.value = !editable
      ? "Sent to chat."
      : messages.length > 1
      ? `Sent to chat in ${messages.length} messages, because of the file size limit here. Use Open in MPEG-V on each to put the board back together.`
      : "Sent to chat with its board file. Use Open in MPEG-V on that message to work on it again.";
  } catch (error) {
    notice.value = error instanceof Error ? error.message : "That did not work. Try again.";
  } finally {
    working.value = false;
  }
}

/** A board file becomes a board again: the open one when it is still empty, else a new one. */
async function openBoard(file: File) {
  if (file.size > BOARD_FILE_BYTES) throw new Error("This board file is too large to open.");
  const limit = limits.value;
  const opened = readBoardFile(await file.text(), { shapes: MOST_SHAPES, imageBytes: limit.imageBytes });
  if (!opened.shapes.length) throw new Error("This board file is empty.");
  if (bytes.value + opened.imageBytes > limit.roomBytes * 0.97) {
    throw new Error("This room is full. Remove something first.");
  }
  const open = item.value;
  const openShapes = open?.kind === "board" ? shapesOf(room.doc, open.id) : undefined;
  const title = opened.title || file.name.replace(/\.[^.]+$/, "").slice(0, TITLE_LENGTH);
  const part = opened.part;
  // A part joins the board the other parts of its set are on, if that is here.
  const partsOf = (entry: { id: string }) =>
    String(itemsOf(room.doc).get(entry.id)?.get("parts") ?? "").split(",").filter(Boolean);
  const joined = part && items.value.find((entry) =>
    entry.kind === "board" && itemsOf(room.doc).get(entry.id)?.get("set") === part.set
  );
  if (part && joined && partsOf(joined).includes(String(part.index))) {
    current.value = joined.id;
    notice.value = `Part ${part.index} of ${part.of} is already on this board.`;
    return;
  }
  // Two tabs with one name are hard to tell apart.
  const names = new Set(items.value.map((entry) => entry.title));
  let name = title;
  for (let count = 2; names.has(name); count++) name = `${title.slice(0, TITLE_LENGTH - 4)} ${count}`;
  const id = joined?.id ?? (openShapes && !openShapes.size ? open!.id : room.add("board", name));
  const shapes = id ? shapesOf(room.doc, id) : undefined;
  if (!id || !shapes) throw new Error("This room has no space for another board.");
  if (shapes.size + opened.shapes.length > MOST_SHAPES) {
    throw new Error(`A board holds up to ${MOST_SHAPES.toLocaleString()} shapes.`);
  }
  const held = part ? [...(joined ? partsOf(joined) : []), String(part.index)] : [];
  // Parts keep their order front to back whichever is opened first.
  const depth = part ? part.index * (MOST_SHAPES + 1) : 0;
  room.doc.transact(() => {
    opened.shapes.forEach((shape, index) =>
      writeShape(shapes, newId(), { ...shape, z: depth + index + 1, by: room.me.value?.id ?? "" })
    );
    if (part) {
      const entry = itemsOf(room.doc).get(id)!;
      entry.set("set", part.set);
      entry.set("parts", held.join(","));
    }
  }, room.origin);
  bytes.value += opened.imageBytes;
  current.value = id;
  const left = part ? part.of - held.length : 0;
  const missing = opened.skipped
    ? ` ${opened.skipped.toLocaleString()} ${opened.skipped === 1 ? "shape" : "shapes"} could not be read.`
    : "";
  if (part) {
    notice.value = (left > 0
      ? `Part ${part.index} of ${part.of} opened. Open the other ${left === 1 ? "part" : `${left} parts`} to complete the board.`
      : `${part.of === 2 ? "Both" : `All ${part.of}`} parts of this board are open.`) + missing;
  } else if (missing) notice.value = `Opened.${missing}`;
}


/** A Markdown or text file becomes a document: the open one when it is still empty, else a new one. */
async function openText(file: File) {
  const written = /\.(md|markdown)$/i.test(file.name) || file.type === "text/markdown";
  // A Markdown file may carry its pictures; plain text has no reason to be large.
  if (!written && file.size > 1024 * 1024) throw new Error("Text files can be up to 1 MiB.");
  // Its pictures are inside it, so it can be as large as a board's file.
  if (file.size > BOARD_FILE_BYTES) throw new Error("This document is too large to open.");
  if (bytes.value + file.size > limits.value.roomBytes * 0.97) {
    throw new Error("This room is full. Remove something first.");
  }
  const source = await file.text();
  const [{ getSchema }, { prosemirrorJSONToYXmlFragment }, { docExtensions }, markdown] = await Promise.all([
    import("@tiptap/core"),
    import("@tiptap/y-tiptap"),
    import("~/utils/together/docSchema"),
    import("~/utils/together/markdown"),
  ]);
  const read = written
    ? markdown.readMarkdown(source, { imageBytes: limits.value.imageBytes })
    : { doc: markdown.fromPlainText(source), skipped: 0 };
  const content = read.doc;
  const open = item.value;
  const openBody = open?.kind === "doc" ? bodyOf(room.doc, open.id) : undefined;
  const blank = openBody && openBody.toString().replace(/<\/?paragraph>/g, "") === "";
  const id = blank ? open!.id : room.add("doc", file.name.replace(/\.[^.]+$/, "").slice(0, TITLE_LENGTH));
  const body = id ? bodyOf(room.doc, id) : undefined;
  if (!body) throw new Error("This room has no space for another document.");
  room.doc.transact(
    () => prosemirrorJSONToYXmlFragment(getSchema(docExtensions()), content, body),
    room.origin,
  );
  if (written) bytes.value += file.size;
  return read.skipped;
}

/** Opens files in the room: board files as boards, pictures and PDFs on a board, Markdown and text as documents. */
async function openFiles(files: File[]) {
  notice.value = "";
  const boards = files.filter(isBoard);
  files = files.filter((file) => !isBoard(file));
  let pictures = files.filter(isPicture);
  const texts = files.filter(isText);
  try {
    for (const file of boards) await openBoard(file);
    // With a document open, pictures go into its text. PDFs are pages for a board.
    if (item.value?.kind === "doc" && doc.value) {
      const mine = pictures.filter((file) => file.type.startsWith("image/"));
      pictures = pictures.filter((file) => !mine.includes(file));
      if (mine.length) await doc.value.addFiles(mine);
    }
    if (pictures.length) {
      if (item.value?.kind !== "board") {
        const first = items.value.find((entry) => entry.kind === "board");
        if (first) current.value = first.id;
        else if (!room.add("board")) throw new Error("This room has no space for another board.");
      }
      // The board mounts on the next turn.
      await nextTick();
      await board.value?.addFiles(pictures);
    }
    let skipped = 0;
    for (const file of texts) skipped += await openText(file);
    if (skipped) {
      notice.value = skipped === 1
        ? "Opened. 1 picture was too large and was left out."
        : `Opened. ${skipped} pictures were too large and were left out.`;
    } else if (files.filter((file) => isPicture(file) || isText(file)).length < files.length) {
      notice.value = "Board files, pictures, PDFs, Markdown and text files open here.";
    }
  } catch (error) {
    notice.value = error instanceof Error ? error.message : "This file could not be opened.";
  }
}
function chosen(event: Event) {
  const input = event.target as HTMLInputElement;
  void openFiles([...(input.files ?? [])]);
  input.value = "";
}
function dropped(event: DragEvent) {
  const files = [...(event.dataTransfer?.files ?? [])];
  if (files.length) void openFiles(files);
}
watch(
  [ready, () => props.files],
  ([isReady, files]) => {
    if (isReady && files?.length) void openFiles(files);
  },
  { immediate: true },
);
defineExpose({ openFiles });
</script>

<template>
  <section ref="root" class="together" aria-label="Shared room" @dragover.prevent @drop.prevent="dropped">
    <p v-if="!ready" class="together-wait" :class="{ error: status === 'closed' }" role="status">
      <template v-if="status === 'closed'">
        {{ reason || "Could not join this room." }}
        <button type="button" class="button" @click="room.reconnect()">Try again</button>
      </template>
      <template v-else>Joining…</template>
    </p>
    <Tabs.Root v-else v-model="current" class="together-tabs">
      <div class="together-bar">
        <Tabs.List class="tool-list together-list" aria-label="Boards and documents">
          <Tabs.Trigger
            v-for="entry in items"
            :key="entry.id"
            class="tool-tab together-tab"
            :value="entry.id"
          >
            <component :is="entry.kind === 'board' ? Shapes : FileText" aria-hidden="true" />
            <span class="together-title">{{ entry.title }}</span>
            <span
              v-if="watchers.get(entry.id)"
              class="together-here"
              :title="watchers.get(entry.id)!.map((person) => person.name).join(', ')"
            >
              <i
                v-for="person in watchers.get(entry.id)!.slice(0, 3)"
                :key="person.id"
                :style="{ background: person.color }"
              />
              <span class="sr-only">{{ watchers.get(entry.id)!.map((person) => person.name).join(", ") }} here</span>
            </span>
          </Tabs.Trigger>
          <Tabs.Indicator class="tool-indicator" />
        </Tabs.List>
        <TogetherIconMenu label="Add" :icon="Plus" :items="adding" @select="add" />
        <span class="together-gap" />
        <span v-if="status !== 'online'" class="together-state" :title="reason || undefined" role="status">
          <WifiOff aria-hidden="true" />
          <span>{{ status === "closed" ? "Disconnected" : "Reconnecting" }}</span>
        </span>
        <span
          v-if="kept && saveLabel"
          class="together-saved"
          :class="{ trouble: saveTrouble }"
          :title="savedWhen"
          role="status"
        >{{ saveLabel }}</span>
        <TogetherPeople :people="people" :items="items" @go="current = $event" />
        <button
          v-if="invite"
          type="button"
          class="icon-button"
          aria-label="Invite"
          title="Invite"
          :disabled="inviting"
          @click="askIn"
        >
          <UserPlus aria-hidden="true" />
        </button>
        <TogetherIconMenu
          label="Export"
          :icon="Download"
          :items="outputs"
          :disabled="!item || working"
          @select="output"
        />
        <TogetherIconMenu
          label="More"
          :icon="Ellipsis"
          :items="managing"
          :disabled="!item"
          @select="manage"
        />
      </div>
      <form v-if="asking === 'rename'" class="together-ask" @submit.prevent="rename">
        <input
          ref="nameInput"
          v-model="draft"
          class="text-input"
          aria-label="Name"
          :maxlength="TITLE_LENGTH"
          @keydown.esc.prevent="asking = null"
        />
        <button type="submit" class="button button-primary">Rename</button>
        <button type="button" class="button button-quiet" @click="asking = null">Cancel</button>
      </form>
      <div v-else-if="asking === 'delete'" class="together-ask" role="alert">
        <span>Delete “{{ item?.title }}” for everyone?</span>
        <button type="button" class="button" @click="remove">Delete</button>
        <button type="button" class="button button-quiet" @click="asking = null">Cancel</button>
      </div>
      <p v-else-if="status === 'closed'" class="together-ask error" role="alert">
        <span>{{ reason || "Disconnected." }} Changes stay on this device until you reconnect.</span>
        <button type="button" class="button" @click="room.reconnect()">Reconnect</button>
      </p>
      <p v-else-if="notice" class="together-ask" role="status">
        <span>{{ notice }}</span>
        <button type="button" class="icon-button" aria-label="Dismiss" @click="notice = ''">
          <X aria-hidden="true" />
        </button>
      </p>
      <p v-else-if="nearlyFull" class="together-ask" role="status">
        <span>This room is nearly full.</span>
      </p>
      <p v-else-if="kept && saveTrouble" class="together-ask" role="status">
        <span>{{ saveTrouble }}</span>
        <button
          v-if="send && save?.state === 'stopped'"
          type="button"
          class="button"
          :disabled="working"
          @click="output(item?.kind === 'board' ? 'send-board' : 'send')"
        >
          Send to chat
        </button>
      </p>
      <p v-else-if="kept?.note && !reminded" class="together-ask" role="status">
        <span>{{ kept.note }}</span>
        <button type="button" class="icon-button" aria-label="Dismiss" @click="reminded = true">
          <X aria-hidden="true" />
        </button>
      </p>
      <p v-else-if="!kept && !reminded" class="together-ask" role="note">
        <span>Rooms are not saved. Export what you want to keep.</span>
        <button type="button" class="icon-button" aria-label="Dismiss" @click="reminded = true">
          <X aria-hidden="true" />
        </button>
      </p>
      <Tabs.Content v-if="item" :key="item.id" :value="item.id" class="together-panel">
        <TogetherBoard
          v-if="item.kind === 'board'"
          ref="board"
          :room="room"
          :id="item.id"
          @files="openFiles"
        />
        <LazyTogetherDoc
          v-else
          ref="doc"
          :room="room"
          :id="item.id"
          :title="item.title"
          @files="openFiles"
        />
      </Tabs.Content>
      <div v-else class="together-empty">
        <button type="button" class="button" @click="room.add('board')"><Shapes aria-hidden="true" />New board</button>
        <button type="button" class="button" @click="room.add('doc')"><FileText aria-hidden="true" />New document</button>
      </div>
      <input
        ref="picker"
        class="sr-only"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,application/pdf,.md,.markdown,.txt,.mvboard,text/plain,text/markdown"
        multiple
        tabindex="-1"
        aria-hidden="true"
        @change="chosen"
      />
    </Tabs.Root>
  </section>
</template>
