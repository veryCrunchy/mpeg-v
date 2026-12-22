import type * as Y from "yjs";
import { getSchema } from "@tiptap/core";
import {
  prosemirrorJSONToYXmlFragment,
  yXmlFragmentToProsemirrorJSON,
} from "@tiptap/y-tiptap";
import type { Hub } from "./together";
import {
  BOARD_FILE_BYTES,
  BOARD_TYPE,
  readBoardFile,
  writeBoardFile,
} from "../../utils/together/boardFile";
import { docExtensions } from "../../utils/together/docSchema";
import {
  type DocNode,
  DOC_FILE_BYTES,
  fromMarkdown,
  toMarkdown,
} from "../../utils/together/markdown";
import {
  addItem,
  bodyOf,
  listItems,
  newId,
  readShapes,
  shapesOf,
  writeShape,
} from "../../utils/together/model";
import { CloseCode } from "../../utils/together/protocol";
import {
  kindName,
  type RoomCard,
  type RoomGrant,
  SAVED_BOARD,
  SAVED_DOC,
  SAVED_PICTURE,
  type SavedFile,
  savedName,
  savedPicture,
  savedWork,
} from "../../utils/core/messageRoom";

/**
 * Keeps a room that belongs to a message: saves its board or document into
 * that message a little after each change, and opens the room again from the
 * last save once it has left memory. The file saved is always the room as
 * this server holds it. Only a board's picture comes from a browser.
 */

/** A kept room and where its work lives. */
export interface KeptTarget extends RoomGrant {
  /** The room's name on the relay. */
  room: string;
  /** Whether the room's people are checked against Discord. */
  verified: boolean;
}
export interface SavedUpload {
  name: string;
  type: string;
  bytes: Uint8Array;
}
export type PutResult =
  | "saved"
  /** Could not be reached. Worth another try. */
  | "busy"
  /** Nothing here can edit the message any more. */
  | "expired"
  /** The message is gone. */
  | "gone"
  | "large"
  | "refused";
/** Where the work goes: a message in chat, or memory on a test machine. */
export interface Keeping {
  /** One file of the last save. Throws when it cannot be had. */
  fetch(file: SavedFile, most: number): Promise<Uint8Array>;
  /** Replaces what the message shows and holds. */
  put(target: KeptTarget, card: RoomCard, files: SavedUpload[]): Promise<PutResult>;
  /** Whether the room was ended in chat. */
  over(target: KeptTarget): Promise<boolean>;
}

const MIB = 1024 * 1024;
/** The board's own limit, in `useTogetherBoard`. */
const MOST_SHAPES = 4000;
const encoder = new TextEncoder();

/** The one board or document of a kept room, as files see it. */
export function roomWork(doc: Y.Doc, kind: RoomGrant["kind"]) {
  const item = listItems(doc).find((entry) => entry.kind === kind);
  if (!item) return;
  if (kind === "board") {
    const shapes = shapesOf(doc, item.id);
    if (!shapes) return;
    const list = readShapes(shapes);
    return {
      id: item.id,
      title: item.title,
      empty: !list.length,
      text: writeBoardFile(item.title, list),
    };
  }
  const body = bodyOf(doc, item.id);
  if (!body) return;
  // The same converter the room's Export menu uses, read straight from the shared text.
  const text = toMarkdown(yXmlFragmentToProsemirrorJSON(body) as DocNode);
  return { id: item.id, title: item.title, empty: !text.trim(), text };
}

/** Puts a saved file back into an empty document as the room's one board or document. */
export function restoreWork(
  doc: Y.Doc,
  kind: RoomGrant["kind"],
  name: string | undefined,
  source: string | undefined,
  imageBytes: number,
) {
  const board = source !== undefined && kind === "board"
    ? readBoardFile(source, { shapes: MOST_SHAPES, imageBytes })
    : undefined;
  const id = addItem(doc, kind, {
    title: name || board?.title || kindName(kind),
  })!;
  if (board) {
    const shapes = shapesOf(doc, id)!;
    doc.transact(() =>
      board.shapes.forEach((shape, index) =>
        writeShape(shapes, newId(), { ...shape, z: index + 1, by: "" })
      )
    );
  } else if (source !== undefined) {
    prosemirrorJSONToYXmlFragment(
      getSchema(docExtensions()),
      fromMarkdown(source),
      bodyOf(doc, id)!,
    );
  }
}

interface State {
  target: KeptTarget;
  dirty: boolean;
  dirtySince: number;
  changedAt: number;
  /** When the last attempt began. */
  triedAt: number;
  /** When the message last took a save. */
  savedAt?: number;
  saving?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  /** The picture in the message, for a save made when nobody can draw a new one. */
  picture?: Uint8Array;
  /** The last save could not be read and nothing was changed since. */
  unread?: boolean;
  /** The last person left with changes unsaved: no waiting for a quiet moment. */
  rush?: boolean;
  ended?: boolean;
}

export function createKeeper(options: {
  hub: () => Hub;
  keeping: (target: KeptTarget) => Keeping;
  now?: () => number;
  /** Saved this long after the last change... */
  quietMs?: number;
  /** ...but no more often than this, and at least this often while changes keep coming. */
  everyMs?: number;
  /** Kept free in a message for what goes around its files. */
  spareBytes?: number;
  /** The largest picture a save carries. */
  pictureBytes?: number;
}) {
  const now = options.now ?? Date.now;
  const quietMs = options.quietMs ?? 8_000, everyMs = options.everyMs ?? 30_000;
  const spare = options.spareBytes ?? 16 * 1024;
  const pictureBytes = options.pictureBytes ?? MIB;
  const states = new Map<string, State>();
  const entering = new Map<string, Promise<void>>();

  async function rebuild(state: State, doc: Y.Doc): Promise<string | undefined> {
    const { target } = state, keeping = options.keeping(target);
    const file = savedWork(target.saved, target.kind);
    let source: string | undefined, note: string | undefined;
    const noun = target.kind === "board" ? "board" : "document";
    if (file) {
      const most = target.kind === "board" ? BOARD_FILE_BYTES : DOC_FILE_BYTES;
      try {
        // Once more after a moment: a slip on the way should not cost the work.
        const bytes = await keeping.fetch(file, most).catch(async () => {
          await new Promise((resolve) => setTimeout(resolve, 400));
          return keeping.fetch(file, most);
        });
        source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        note = `The last save could not be loaded, so this ${noun} starts empty. A new save replaces it.`;
      }
    }
    try {
      restoreWork(doc, target.kind, target.name, source, options.hub().limits.imageBytes);
    } catch {
      note = `The last save could not be read, so this ${noun} starts empty. A new save replaces it.`;
      if (!listItems(doc).length) {
        restoreWork(doc, target.kind, target.name, undefined, 0);
      }
    }
    state.unread = Boolean(note);
    const picture = !note && savedPicture(target.saved);
    if (picture) {
      state.picture = await keeping.fetch(picture, pictureBytes).catch(() => undefined);
    }
    return note;
  }

  function discard(key: string) {
    const state = states.get(key);
    if (!state) return;
    clearTimeout(state.timer);
    states.delete(key);
  }

  /**
   * Call before letting someone into a kept room. Opens the room from its
   * last save when it is not in memory: once, even if several people arrive
   * together. Rejects only when the relay has no space.
   */
  function enter(target: KeptTarget): Promise<void> {
    const hub = options.hub(), key = target.room;
    const known = states.get(key);
    if (known && hub.connections(key) !== undefined) {
      // A newer Join knows the message's files by fresher addresses.
      known.target = { ...target, name: target.name ?? known.target.name };
      return hub.open(key, target.kind, target.verified, () => Promise.resolve(undefined));
    }
    let pending = entering.get(key);
    if (!pending) {
      discard(key);
      const state: State = {
        target,
        dirty: false,
        dirtySince: 0,
        changedAt: 0,
        triedAt: -Infinity,
      };
      states.set(key, state);
      pending = hub.open(key, target.kind, target.verified, (doc) => rebuild(state, doc))
        .then(() => {
          // Its message is shown to one person and goes with their session.
          if (target.hidden) {
            hub.tell(key, {
              t: "save",
              state: "stopped",
              reason: "MPEG-V may not post in this channel. Use Export to keep it.",
            });
          }
        })
        .catch((error) => {
          discard(key);
          throw error;
        })
        .finally(() => entering.delete(key));
      entering.set(key, pending);
    }
    return pending;
  }

  function arm(key: string, state: State, delay: number) {
    if (state.timer) return;
    state.timer = setTimeout(() => {
      state.timer = undefined;
      tick(key);
    }, Math.max(0, delay));
    (state.timer as { unref?(): void }).unref?.();
  }
  function tick(key: string) {
    const state = states.get(key);
    if (!state || !state.dirty || state.saving) return;
    const due = Math.max(
      Math.min(state.changedAt + quietMs, state.dirtySince + everyMs),
      state.triedAt + everyMs,
    );
    if (!state.rush && due > now()) return arm(key, state, due - now());
    clearTimeout(state.timer);
    state.timer = undefined;
    state.rush = false;
    state.saving = save(key, state).catch(() => {}).finally(() => {
      state.saving = undefined;
      if (states.get(key) !== state || !state.dirty) return;
      arm(key, state, state.rush ? 0 : options.hub().connections(key) ? quietMs : everyMs);
    });
  }

  async function save(key: string, state: State) {
    const hub = options.hub(), { target } = state, keeping = options.keeping(target);
    state.dirty = false;
    state.triedAt = now();
    if (!state.ended && await keeping.over(target).catch(() => false)) {
      state.ended = true;
    }
    const work = hub.read(key, (doc) => roomWork(doc, target.kind));
    if (hub.connections(key) === undefined) return discard(key);
    const tell = (
      mode: "saving" | "saved" | "failed" | "stopped",
      reason?: string,
    ) =>
      hub.tell(key, {
        t: "save",
        state: mode,
        ...(state.savedAt ? { at: state.savedAt } : {}),
        ...(reason ? { reason } : {}),
      });
    const finish = () => {
      if (!state.ended) return;
      discard(key);
      hub.close(key, CloseCode.finished, "Ended in chat.");
    };
    if (!work) {
      tell("failed", "there is nothing to save.");
      return finish();
    }
    const board = target.kind === "board";
    const file: SavedUpload = {
      name: savedName(work.title, board ? SAVED_BOARD : SAVED_DOC),
      type: board ? BOARD_TYPE : "text/markdown",
      bytes: encoder.encode(work.text),
    };
    const room = target.limit - spare;
    const large = "too large for this chat. Use Export to keep it.";
    // Never half a board: the file goes whole or not at all.
    if (file.bytes.length > room) {
      tell("failed", large);
      return finish();
    }
    tell("saving");
    let picture: Uint8Array | undefined;
    if (board && !work.empty) {
      // The picture gives way first: smaller where little space is left, then none.
      const most = Math.min(pictureBytes, room - file.bytes.length);
      if (most >= 24 * 1024) {
        picture = await hub.render(key, work.id, most) ??
          (state.picture && state.picture.length <= most ? state.picture : undefined);
      }
    }
    const at = now();
    const pictureName = savedName(work.title, SAVED_PICTURE);
    const result = await keeping.put(target, {
      kind: target.kind,
      name: work.title,
      starterId: target.starterId,
      savedAt: at,
      file: file.name,
      ...(picture ? { picture: pictureName } : {}),
      ...(state.ended ? { ended: true } : {}),
    }, [
      ...(picture ? [{ name: pictureName, type: "image/png", bytes: picture }] : []),
      file,
    ]).catch((): PutResult => "busy");
    if (result === "saved") {
      state.savedAt = at;
      state.picture = picture;
      state.unread = false;
      tell("saved");
    } else if (result === "busy") {
      state.dirty = true;
      tell("failed", "Discord could not be reached. Trying again.");
    } else if (result === "large") tell("failed", large);
    else if (result === "expired") {
      tell("stopped", "MPEG-V can no longer update the message in this chat.");
    } else if (result === "gone") tell("stopped", "its message was deleted.");
    else tell("failed", "Discord did not accept it. Use Export to keep it.");
    finish();
  }

  /** The relay: something in this room changed. */
  function changed(key: string) {
    const state = states.get(key);
    if (!state || state.target.hidden) return;
    const current = now();
    if (!state.dirty) state.dirtySince = current;
    state.dirty = true;
    state.changedAt = current;
    arm(key, state, quietMs);
  }
  /** The relay: the last person left. What they did is saved now, not later. */
  function emptied(key: string) {
    const state = states.get(key);
    if (!state) return;
    if (state.dirty || state.saving) {
      state.rush = true;
      return tick(key);
    }
    // Nothing was done to a room that failed to load: the next Join tries again.
    if (state.unread && !state.saving) {
      queueMicrotask(() => {
        if (options.hub().forget(key)) discard(key);
      });
    }
  }
  /** The relay asks, now and then, whether the room was ended in chat. */
  async function over(key: string): Promise<boolean> {
    const state = states.get(key);
    if (!state) return false;
    if (!state.ended && !await options.keeping(state.target).over(state.target)) {
      return false;
    }
    state.ended = true;
    // People's last changes still reach the message before the room closes.
    await state.saving;
    // A save of ours may have put the Join button back after End was pressed.
    if (states.get(key) === state && (state.dirty || state.savedAt)) {
      await save(key, state).catch(() => {});
    }
    discard(key);
    return true;
  }
  /** Saves everything unsaved, for a server about to stop. */
  async function flush() {
    await Promise.all([...states].map(async ([key, state]) => {
      clearTimeout(state.timer);
      state.timer = undefined;
      await state.saving;
      if (states.get(key) === state && state.dirty) await save(key, state).catch(() => {});
    }));
  }

  return {
    enter,
    changed,
    emptied,
    over,
    flush,
    /** For tests: whether a room has changes that are not in its message yet. */
    unsaved: (key: string) => Boolean(states.get(key)?.dirty || states.get(key)?.saving),
  };
}
export type Keeper = ReturnType<typeof createKeeper>;
