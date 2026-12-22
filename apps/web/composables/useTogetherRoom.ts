import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { linkRoom, type LinkStatus, type SocketLike } from "~/utils/together/client";
import { socketUrl } from "~/utils/together/image";
import {
  addItem,
  itemsOf,
  listItems,
  readPresence,
  removeItem,
  renameItem,
  seedRoom,
  shapesOf,
  type ItemKind,
  type Presence,
  type RoomItem,
} from "~/utils/together/model";
import {
  defaultLimits,
  type KeptRoom,
  type SaveNotice,
  type TogetherLimits,
  type TogetherPerson,
} from "~/utils/together/protocol";

export type TogetherTicket = () => Promise<{ ticket: string; path: string }>;

/**
 * One shared room for the life of the component that calls this: the document
 * everyone edits, who else is here, and the connection that keeps both in step.
 */
export function useTogetherRoom(ticket: TogetherTicket) {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  // Marks this person's own changes, so undo only ever takes back those.
  const origin = { local: true };
  const status = ref<LinkStatus>("connecting");
  const reason = ref("");
  /** True once the room's content has arrived for the first time. */
  const ready = ref(false);
  const me = shallowRef<TogetherPerson | null>(null);
  const limits = shallowRef<TogetherLimits>(defaultLimits);
  const bytes = ref(0);
  const items = shallowRef<RoomItem[]>([]);
  const current = ref("");
  const others = shallowRef<Presence[]>([]);
  /** Set when the room belongs to a message in chat and is saved into it. */
  const kept = shallowRef<KeptRoom | null>(null);
  const save = shallowRef<SaveNotice | null>(null);
  /** True once this copy is out of date and the room has to be opened afresh. */
  const stale = ref(false);
  let painter: ((item: string, most: number) => Promise<Blob | undefined>) | undefined;

  const refreshItems = () => {
    items.value = listItems(doc);
    if (!items.value.some((item) => item.id === current.value)) {
      current.value = items.value[0]?.id ?? "";
    }
  };
  itemsOf(doc).observeDeep(refreshItems);

  const refreshOthers = () => {
    const list: Presence[] = [];
    awareness.getStates().forEach((state, clientId) => {
      if (clientId === doc.clientID) return;
      const presence = readPresence(clientId, state);
      if (presence) list.push(presence);
    });
    others.value = list;
  };
  awareness.on("change", refreshOthers);
  awareness.setLocalState({ view: "" });
  watch(current, (view) => awareness.setLocalStateField("view", view));

  const link = linkRoom({
    doc,
    awareness,
    ticket,
    open: (path) => new WebSocket(socketUrl(path, window.location)) as unknown as SocketLike,
    on(event) {
      if (event.type === "status") {
        status.value = event.status;
        reason.value = event.reason ?? "";
        if (event.status === "online" && !ready.value) {
          // Not this person's doing, so it stays out of their undo history.
          // A kept room comes with its one board or document.
          if (!kept.value) seedRoom(doc);
          ready.value = true;
          refreshItems();
        }
      } else if (event.type === "welcome") {
        me.value = event.welcome.user;
        limits.value = event.welcome.limits;
        bytes.value = event.welcome.bytes;
        kept.value = event.welcome.kept ?? null;
        save.value = event.welcome.save ?? null;
      } else if (event.type === "save") save.value = event.save;
      else if (event.type === "reset") stale.value = true;
      else if (event.type === "render") {
        const { id, item, most } = event.render;
        void (async () => {
          let bytes = new Uint8Array();
          try {
            const blob = await painter?.(item, most);
            if (blob && blob.size <= most) bytes = new Uint8Array(await blob.arrayBuffer());
          } catch { /* Answered empty, so the relay does not wait. */ }
          link.picture(id, bytes);
        })();
      } else bytes.value = event.bytes;
    },
  });

  const histories = new Map<string, Y.UndoManager>();
  /** A board's undo history, kept while the room is open. */
  function historyOf(id: string): Y.UndoManager | undefined {
    const known = histories.get(id);
    if (known) return known;
    const shapes = shapesOf(doc, id);
    if (!shapes) return;
    const history = new Y.UndoManager(shapes, {
      trackedOrigins: new Set([origin]),
      // Steps are cut by hand at the start of each action, not by the clock.
      captureTimeout: 1e9,
    });
    histories.set(id, history);
    return history;
  }

  function add(kind: ItemKind, title?: string) {
    const id = addItem(doc, kind, { title, most: limits.value.items, origin });
    if (id) current.value = id;
    return id;
  }
  function rename(id: string, title: string) {
    renameItem(doc, id, title, origin);
  }
  function remove(id: string) {
    histories.get(id)?.destroy();
    histories.delete(id);
    removeItem(doc, id, origin);
  }

  /** Everyone else, one entry per person, with what each has open. */
  const people = computed(() => {
    const seen = new Map<string, { user: TogetherPerson; view: string }>();
    for (const presence of others.value) {
      if (presence.user.id !== me.value?.id && !seen.has(presence.user.id)) {
        seen.set(presence.user.id, { user: presence.user, view: presence.view });
      }
    }
    return [...seen.values()];
  });

  const online = () => {
    if (status.value === "offline") link.connect();
  };
  // A page the browser keeps for the back button would stay listed in the room.
  // It lets go when hidden that way, and joins again if it is shown again.
  const hidden = () => link.leave();
  const shown = (event: PageTransitionEvent) => {
    if (event.persisted) link.connect();
  };
  onMounted(() => {
    window.addEventListener("online", online);
    window.addEventListener("pagehide", hidden);
    window.addEventListener("pageshow", shown);
    link.connect();
  });
  onBeforeUnmount(() => {
    window.removeEventListener("online", online);
    window.removeEventListener("pagehide", hidden);
    window.removeEventListener("pageshow", shown);
    link.destroy();
    for (const history of histories.values()) history.destroy();
    awareness.destroy();
    doc.destroy();
  });

  return {
    doc,
    awareness,
    origin,
    status,
    reason,
    ready,
    me,
    limits,
    bytes,
    items,
    current,
    others,
    people,
    kept,
    save,
    stale,
    /** Names who draws a board's picture when the relay asks for one. */
    paints: (paint: typeof painter) => {
      painter = paint;
    },
    historyOf,
    add,
    rename,
    remove,
    reconnect: () => link.connect(),
  };
}
export type TogetherRoomState = ReturnType<typeof useTogetherRoom>;
