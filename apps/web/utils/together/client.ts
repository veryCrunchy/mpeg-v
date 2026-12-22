import * as Y from "yjs";
import {
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
  type Awareness,
} from "y-protocols/awareness";
import {
  awarenessUpdateFrame,
  CloseCode,
  finalCloseCodes,
  Frame,
  type Notice,
  pictureFrame,
  pingFrame,
  readFrame,
  type RenderNotice,
  type SaveNotice,
  SyncStep,
  syncFrame,
  type WelcomeNotice,
} from "./protocol";

/**
 * The browser's end of a shared room: keeps one Yjs document and its presence
 * in step with the relay, and gets back in step by itself after a drop.
 */

export type LinkStatus =
  /** Getting a ticket or opening the socket. */
  | "connecting"
  /** Connected and caught up with the room. */
  | "online"
  /** Dropped; trying again shortly. Work continues on this device. */
  | "offline"
  /** Stopped for good, with a reason. */
  | "closed";

export type LinkEvent =
  | { type: "status"; status: LinkStatus; reason?: string; code?: number }
  | { type: "welcome"; welcome: WelcomeNotice }
  | { type: "size"; bytes: number }
  /** Where saving into the room's message stands. */
  | { type: "save"; save: SaveNotice }
  /** The relay wants a picture of a board; answer with `picture`. */
  | { type: "render"; render: RenderNotice }
  /**
   * The room was opened again from its last save, so the copy held here is of
   * an earlier one and must be dropped. The link has stopped for good.
   */
  | { type: "reset" };

/** The part of a WebSocket this needs, so tests can stand one in. */
export interface SocketLike {
  binaryType: string;
  readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number; reason: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

export interface LinkOptions {
  doc: Y.Doc;
  awareness: Awareness;
  /** Asks the site for a ticket: one per connection, used at once. */
  ticket: () => Promise<{ ticket: string; path: string }>;
  /** Opens the socket for a ticket's path and query. */
  open: (pathAndQuery: string) => SocketLike;
  on: (event: LinkEvent) => void;
  pingMs?: number;
  /** Silence from the relay for this long means the connection is dead. */
  deafMs?: number;
  /** Wait before attempt `n` (from 1) after a drop. */
  retryMs?: (attempt: number) => number;
  /** Ticket refusals in a row before giving up. */
  patience?: number;
  /**
   * Changes made within this many milliseconds leave as one frame, so a drag
   * or a pen stroke costs a few dozen frames a second at most. 0 sends at once.
   */
  batchMs?: number;
}

const reasons: Record<number, string> = {
  [CloseCode.removed]: "You are no longer in this call.",
  [CloseCode.ended]: "This call's room has ended.",
  [CloseCode.replaced]: "This room was opened again on this device.",
  [CloseCode.finished]: "This was ended from its message in chat.",
  [CloseCode.full]: "This room is full. Remove something, then reconnect.",
};

export function linkRoom(options: LinkOptions) {
  const { doc, awareness, on } = options;
  const pingMs = options.pingMs ?? 20_000;
  const deafMs = options.deafMs ?? 45_000;
  const retryMs = options.retryMs ??
    ((attempt) => Math.min(15_000, 500 * 2 ** (attempt - 1)) * (0.75 + Math.random() / 2));
  const patience = options.patience ?? 6;
  const batchMs = options.batchMs ?? 30;
  // Marks changes that came from the relay, so they are not sent back to it.
  const origin = {};
  let socket: SocketLike | undefined;
  let status: LinkStatus = "closed";
  let attempt = 0, refusals = 0, generation = 0;
  let heard = 0;
  /** Which opening of a kept room this document belongs to. */
  let epoch = "";
  let retry: ReturnType<typeof setTimeout> | undefined;
  let ping: ReturnType<typeof setInterval> | undefined;
  let destroyed = false;

  const set = (next: LinkStatus, reason?: string, code?: number) => {
    status = next;
    on({ type: "status", status: next, reason, code });
  };
  const ready = () => socket?.readyState === 1;
  const send = (frame: Uint8Array) => {
    if (!ready()) return;
    try {
      socket!.send(frame);
    } catch { /* The close handler follows. */ }
  };

  // What has changed here since the last frame left.
  let waiting: Uint8Array[] = [], presenceChanged = false;
  let batch: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    clearTimeout(batch);
    batch = undefined;
    const updates = waiting;
    waiting = [];
    if (updates.length) {
      send(syncFrame(SyncStep.update, updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates)));
    }
    if (presenceChanged) {
      presenceChanged = false;
      send(awarenessUpdateFrame(encodeAwarenessUpdate(awareness, [doc.clientID])));
    }
  };
  const later = () => {
    if (!batchMs) flush();
    else batch ??= setTimeout(flush, batchMs);
  };
  const onUpdate = (update: Uint8Array, from: unknown) => {
    // While apart nothing is queued: the state vectors settle it on return.
    if (from === origin || !ready()) return;
    waiting.push(update);
    later();
  };
  const onAwareness = (
    change: { added: number[]; updated: number[]; removed: number[] },
    from: unknown,
  ) => {
    if (from === origin || !ready()) return;
    const mine = doc.clientID;
    if (
      change.added.includes(mine) || change.updated.includes(mine) ||
      change.removed.includes(mine)
    ) {
      presenceChanged = true;
      later();
    }
  };
  doc.on("update", onUpdate);
  awareness.on("update", onAwareness);

  function forgetOthers() {
    const others = [...awareness.getStates().keys()].filter((id) => id !== doc.clientID);
    if (!others.length) return;
    removeAwarenessStates(awareness, others, origin);
    // Forget their counters too: after a drop the relay may number from anywhere.
    for (const id of others) awareness.meta.delete(id);
  }

  function dropped(code: number, reason: string) {
    clearInterval(ping);
    clearTimeout(batch);
    batch = undefined;
    waiting = [];
    presenceChanged = false;
    socket = undefined;
    forgetOthers();
    if (destroyed) return;
    if (finalCloseCodes.includes(code)) {
      return set("closed", reasons[code] ?? reason, code);
    }
    set("offline", undefined, code);
    attempt++;
    retry = setTimeout(() => void connect(), retryMs(attempt));
  }

  async function connect() {
    clearTimeout(retry);
    if (destroyed || socket) return;
    const mine = ++generation;
    if (status !== "offline") set("connecting");
    let grant: { ticket: string; path: string };
    try {
      grant = await options.ticket();
    } catch (error) {
      if (destroyed || mine !== generation) return;
      // A refusal may pass (Discord busy, a brief outage), so it is retried a few times.
      if (++refusals >= patience) {
        return set("closed", error instanceof Error ? error.message : "Could not join this room.");
      }
      set("offline", error instanceof Error ? error.message : undefined);
      attempt++;
      retry = setTimeout(() => void connect(), retryMs(attempt));
      return;
    }
    if (destroyed || mine !== generation) return;
    refusals = 0;
    let opened: SocketLike;
    try {
      opened = options.open(
        `${grant.path}?ticket=${encodeURIComponent(grant.ticket)}&client=${doc.clientID}`,
      );
    } catch {
      return dropped(1006, "");
    }
    socket = opened;
    opened.binaryType = "arraybuffer";
    opened.onopen = () => {
      if (socket !== opened) return;
      heard = Date.now();
      send(syncFrame(SyncStep.vector, Y.encodeStateVector(doc)));
      if (awareness.getLocalState() !== null) {
        send(awarenessUpdateFrame(encodeAwarenessUpdate(awareness, [doc.clientID])));
      }
      clearInterval(ping);
      ping = setInterval(() => {
        if (Date.now() - heard > deafMs) return opened.close(4000, "No answer.");
        send(pingFrame());
      }, pingMs);
    };
    opened.onmessage = (event) => {
      if (socket !== opened) return;
      heard = Date.now();
      const data = event.data instanceof ArrayBuffer
        ? new Uint8Array(event.data)
        : event.data instanceof Uint8Array
        ? event.data
        : undefined;
      if (!data) return;
      try {
        const message = readFrame(data);
        if (message.frame === Frame.sync) {
          if (message.step === SyncStep.vector) {
            // Whatever the relay lacks, including a whole room it has forgotten.
            send(syncFrame(SyncStep.missing, Y.encodeStateAsUpdate(doc, message.payload)));
          } else {
            Y.applyUpdate(doc, message.payload, origin);
            if (message.step === SyncStep.missing) {
              attempt = 0;
              set("online");
            }
          }
        } else if (message.frame === Frame.awareness) {
          applyAwarenessUpdate(awareness, message.payload, origin);
        } else if (message.frame === Frame.notice) {
          const notice = message.notice as Notice | null;
          if (notice?.t === "welcome") {
            const next = notice.kept?.epoch ?? "";
            if (epoch && next !== epoch) {
              // Merging would bring back what the reopened room no longer has,
              // so nothing is sent: the welcome always comes before any sync.
              socket = undefined;
              clearInterval(ping);
              generation++;
              destroyed = true;
              try {
                opened.close(1000, "Out of date.");
              } catch { /* Gone already. */ }
              forgetOthers();
              set("closed", "This was opened again from its last save.");
              return on({ type: "reset" });
            }
            epoch = next;
            on({ type: "welcome", welcome: notice });
          } else if (notice?.t === "save") on({ type: "save", save: notice });
          else if (notice?.t === "render") on({ type: "render", render: notice });
        } else if (message.frame === Frame.ping && message.bytes !== undefined) {
          on({ type: "size", bytes: message.bytes });
        }
      } catch (error) {
        console.warn("A shared room message could not be read.", error);
      }
    };
    opened.onclose = (event) => {
      if (socket !== opened) return;
      dropped(event.code, event.reason);
    };
    opened.onerror = () => {
      if (socket !== opened) return;
      try {
        opened.close();
      } catch { /* Closing already. */ }
    };
  }

  /** Starts or restarts connecting, for example after the network returns. */
  function reconnect() {
    if (destroyed) return;
    clearTimeout(retry);
    attempt = 0;
    refusals = 0;
    if (socket) {
      const old = socket;
      flush();
      socket = undefined;
      clearInterval(ping);
      try {
        old.close(1000, "Reconnecting.");
      } catch { /* Gone already. */ }
      forgetOthers();
    }
    status = "closed";
    void connect();
  }

  /** Lets go of the connection without giving up on the room; `connect` joins again. */
  function leave() {
    if (destroyed) return;
    clearTimeout(retry);
    // A ticket still on its way is not used.
    generation++;
    if (socket) {
      const old = socket;
      flush();
      socket = undefined;
      clearInterval(ping);
      try {
        old.close(1000, "Left.");
      } catch { /* Gone already. */ }
      forgetOthers();
    }
    set("offline");
  }

  function destroy() {
    flush();
    destroyed = true;
    generation++;
    clearTimeout(retry);
    clearInterval(ping);
    doc.off("update", onUpdate);
    awareness.off("update", onAwareness);
    const old = socket;
    socket = undefined;
    try {
      old?.close(1000, "Left.");
    } catch { /* Gone already. */ }
  }

  /** Answers a render notice. An empty picture says it could not be made. */
  const picture = (id: string, bytes: Uint8Array) => send(pictureFrame(id, bytes));

  return { connect: reconnect, leave, destroy, picture, status: () => status };
}
export type RoomLink = ReturnType<typeof linkRoom>;
