import { randomBytes } from "node:crypto";
import * as Y from "yjs";
import {
  awarenessFrame,
  CloseCode,
  defaultLimits,
  Frame,
  noticeFrame,
  pingFrame,
  readAwareness,
  readFrame,
  SyncStep,
  syncFrame,
  type AwarenessEntry,
  type KeptRoom,
  type SaveNotice,
  type TogetherLimits,
  type TogetherPerson,
} from "../../utils/together/protocol";
import { imageType } from "../../utils/together/model";

/**
 * The relay behind shared rooms. A room is one Yjs document kept in this
 * process's memory while people are in it and for a short while after. Nothing
 * here writes to disk, and nothing here knows about HTTP or WebSockets: the
 * routes hand it verified people and byte frames.
 */

export interface HubLimits extends TogetherLimits {
  /** Largest single frame accepted. Covers a full room sent back after a restart. */
  frameBytes: number;
  /** Connections one person may hold in a room (several devices). */
  perPerson: number;
  /** Rooms alive at once. */
  rooms: number;
  /** Bytes held across every room before new rooms are refused. */
  totalBytes: number;
  /** Tickets waiting to be used. */
  tickets: number;
  ticketMs: number;
  /** How long an empty room is kept before it is dropped. */
  emptyMs: number;
  /** A connection that sends nothing for this long is closed. */
  idleMs: number;
  /** How often a room's people are checked against the Activity. */
  recheckMs: number;
  /** A person who comes back within this long is still on the same visit. */
  visitGraceMs: number;
  /** Frames a connection may send: the burst, and how many come back each second. */
  frameBurst: number;
  framesPerSecond: number;
  /** Bytes a connection may send: the burst, and how many come back each second. */
  byteBurst: number;
  bytesPerSecond: number;
  /** Largest presence state one connection may publish. */
  awarenessBytes: number;
  /** Unsent bytes queued for one connection before it is dropped. */
  queuedBytes: number;
}
export const hubLimits: HubLimits = {
  ...defaultLimits,
  frameBytes: defaultLimits.roomBytes + 64 * 1024,
  perPerson: 4,
  rooms: 400,
  totalBytes: 384 * 1024 * 1024,
  tickets: 2000,
  ticketMs: 30_000,
  emptyMs: 5 * 60_000,
  // Above a minute: a tab in the background may only get to speak that often.
  idleMs: 150_000,
  recheckMs: 120_000,
  visitGraceMs: 60_000,
  frameBurst: 600,
  framesPerSecond: 120,
  byteBurst: defaultLimits.roomBytes + 4 * 1024 * 1024,
  bytesPerSecond: 512 * 1024,
  awarenessBytes: 4096,
  queuedBytes: 2 * defaultLimits.roomBytes,
};

/** A refusal with an HTTP status, for the route that hands out tickets. */
export class TogetherError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface TogetherUser {
  id: string;
  name: string;
  avatar: string | null;
}
/** The transport's side of one connection. */
export interface Connection {
  send(data: Uint8Array): void;
  close(code: number, reason: string): void;
  /** Bytes accepted by `send` that have not left yet, when the transport knows. */
  queued?(): number;
}
/** Whose usage a stay in a room counts towards. Left out, the stay is not counted. */
export interface VisitOwner {
  origin: "web" | "activity";
  /** The server the room's call is in, where there is one. */
  guildId?: string;
}
/**
 * One person's stay in a room, reported once it is over: who, where it was
 * opened and for how long. Never the room, its name or anything in it.
 */
export interface Visit extends VisitOwner {
  userId: string;
  milliseconds: number;
}
export interface Session {
  room: string;
  user: TogetherUser;
  /** Whether this room's people are checked against a Discord Activity. */
  verified: boolean;
  expires: number;
  /** Set for a signed-in person, whose time in the room is counted. */
  counted?: VisitOwner;
  /** The Activity this person came in through, where a room takes people from several. */
  via?: string;
  /** Set for a room kept in a message, which must be open before anyone connects. */
  kept?: boolean;
}
/** Who is still in the Activity behind a room: their IDs, "ended", or nothing when unknown. */
export type Membership = (room: string) => Promise<Set<string> | "ended" | undefined>;

/** What the relay holds for a room whose work is saved into a message. */
interface Kept extends KeptRoom {
  save: SaveNotice;
  /** Pictures asked for and not yet answered, by request. */
  asked: Map<string, { peer: Peer; most: number; done(picture?: Uint8Array): void }>;
}
interface Room {
  key: string;
  doc: Y.Doc;
  peers: Set<Peer>;
  /** An upper bound of the encoded size, corrected when it nears the limit. */
  bytes: number;
  emptySince: number | null;
  /** The relay numbers presence updates itself, so a reconnect never looks stale. */
  clocks: Map<number, number>;
  colours: Map<string, string>;
  verified: boolean;
  checkedAt: number;
  checking: boolean;
  /** Stays under way, by account. `left` is set while the person has no connection. */
  visits: Map<string, VisitOwner & { since: number; left: number | null }>;
  kept?: Kept;
}
export interface Peer {
  readonly user: TogetherPerson;
  readonly clientId: number;
  /** @internal */ room: Room;
  /** @internal */ connection: Connection;
  /** @internal */ seen: number;
  /** @internal */ frames: number;
  /** @internal */ budget: number;
  /** @internal */ refilled: number;
  /** @internal */ state: string | null;
  /** @internal */ open: boolean;
  /** @internal */ via?: string;
}

const palette = [
  "#ff7810",
  "#7a7dff",
  "#3ecf8e",
  "#ff66e0",
  "#4cc2ff",
  "#ffd166",
  "#ff6b6b",
  "#5eead4",
  "#b28dff",
  "#f0a6ca",
] as const;

export function createHub(
  options: {
    limits?: Partial<HubLimits>;
    now?: () => number;
    membership?: Membership;
    /** Told about each finished stay of a signed-in person. */
    visit?: (visit: Visit) => void;
    /** Told when a kept room's content changed, and when its last person left. */
    changed?: (room: string) => void;
    emptied?: (room: string) => void;
    /** Whether a kept room was ended from outside. Asked along with membership. */
    over?: (room: string) => Promise<boolean>;
  } = {},
) {
  const limits: HubLimits = { ...hubLimits, ...options.limits };
  const now = options.now ?? Date.now;
  const tickets = new Map<string, Session>();
  const rooms = new Map<string, Room>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const held = () => {
    let total = 0;
    for (const room of rooms.values()) total += room.bytes;
    return total;
  };
  const connectionsOf = (room: Room, userId: string) => {
    let count = 0;
    for (const peer of room.peers) if (peer.user.id === userId) count++;
    return count;
  };

  /** Closes a stay and reports it. Stays under a second are connection noise. */
  function endVisit(room: Room, userId: string) {
    const visit = room.visits.get(userId);
    if (!visit) return;
    room.visits.delete(userId);
    const milliseconds = (visit.left ?? now()) - visit.since;
    if (milliseconds < 1000) return;
    try {
      options.visit?.({
        userId,
        origin: visit.origin,
        ...(visit.guildId ? { guildId: visit.guildId } : {}),
        milliseconds,
      });
    } catch { /* Counting a stay never disturbs the room. */ }
  }

  /**
   * Hands out a ticket for one connection to one room. The caller has already
   * verified who the person is and that they may be in this room. `counted`
   * is given for a signed-in person, whose time in the room is recorded.
   */
  function issue(
    room: string,
    user: TogetherUser,
    verified: boolean,
    counted?: VisitOwner,
    entry: Pick<Session, "via" | "kept"> = {},
  ): string {
    if (!/^[a-z]:[\w-]{1,128}$/.test(room)) {
      throw new TogetherError(400, "This room cannot be opened.");
    }
    const current = now();
    for (const [key, session] of tickets) {
      if (session.expires <= current) tickets.delete(key);
    }
    const existing = rooms.get(room);
    if (
      tickets.size >= limits.tickets ||
      (!existing && (rooms.size >= limits.rooms || held() >= limits.totalBytes))
    ) {
      throw new TogetherError(503, "Shared rooms are busy. Try again shortly.");
    }
    if (existing) {
      if (existing.peers.size >= limits.people) {
        throw new TogetherError(409, "This room is full.");
      }
      if (connectionsOf(existing, user.id) >= limits.perPerson) {
        throw new TogetherError(409, "You have this room open in too many places.");
      }
    }
    const ticket = randomBytes(24).toString("base64url");
    tickets.set(ticket, {
      room,
      user: {
        id: user.id,
        name: cleanName(user.name),
        avatar: user.avatar,
      },
      verified,
      expires: current + limits.ticketMs,
      ...(counted ? { counted } : {}),
      ...entry,
    });
    return ticket;
  }

  /** Takes a ticket out of circulation. Each one opens a single connection. */
  function redeem(ticket: unknown): Session | undefined {
    if (typeof ticket !== "string") return;
    const session = tickets.get(ticket);
    if (!session) return;
    tickets.delete(ticket);
    return session.expires > now() ? session : undefined;
  }

  function roomFor(session: Session): Room | undefined {
    const known = rooms.get(session.room);
    if (known) return known;
    // A kept room is opened from its last save first, never from a connection.
    if (session.kept) return;
    if (rooms.size >= limits.rooms || held() >= limits.totalBytes) return;
    return create(session.room, session.verified, new Y.Doc());
  }

  function create(key: string, verified: boolean, doc: Y.Doc): Room {
    const room: Room = {
      key,
      doc,
      peers: new Set(),
      bytes: 0,
      emptySince: null,
      clocks: new Map(),
      colours: new Map(),
      verified,
      checkedAt: now(),
      checking: false,
      visits: new Map(),
    };
    room.doc.on("update", (update: Uint8Array, origin: unknown) => {
      room.bytes += update.length;
      const frame = syncFrame(SyncStep.update, update);
      for (const peer of room.peers) if (peer !== origin) send(peer, frame);
      if (room.kept) {
        try {
          options.changed?.(room.key);
        } catch { /* Saving never disturbs the room. */ }
      }
    });
    rooms.set(room.key, room);
    return room;
  }

  const opening = new Map<string, Promise<void>>();
  /**
   * Makes sure a kept room is open before anyone is let in. One that is no
   * longer in memory is built by `start`, once, however many people ask at
   * the same moment. `start` fills the empty document it is given and may
   * answer with a note for the people arriving.
   */
  function open(
    key: string,
    kind: KeptRoom["kind"],
    verified: boolean,
    start: (doc: Y.Doc) => Promise<string | undefined>,
  ): Promise<void> {
    const known = rooms.get(key);
    if (known) {
      // Someone is on their way in, so it is not dropped under them.
      if (known.emptySince !== null) known.emptySince = now();
      return Promise.resolve();
    }
    let pending = opening.get(key);
    if (!pending) {
      pending = (async () => {
        if (rooms.size >= limits.rooms || held() >= limits.totalBytes) {
          throw new TogetherError(503, "Shared rooms are busy. Try again shortly.");
        }
        const doc = new Y.Doc();
        let note: string | undefined;
        try {
          note = await start(doc);
        } catch (error) {
          doc.destroy();
          throw error;
        }
        const room = create(key, verified, doc);
        room.bytes = Y.encodeStateAsUpdate(doc).length;
        room.emptySince = now();
        room.kept = {
          kind,
          epoch: randomBytes(6).toString("hex"),
          ...(note ? { note } : {}),
          save: { t: "save", state: "idle" },
          asked: new Map(),
        };
      })().finally(() => opening.delete(key));
      opening.set(key, pending);
    }
    return pending;
  }

  function colourFor(room: Room, userId: string) {
    const known = room.colours.get(userId);
    if (known) return known;
    const taken = new Set(room.colours.values());
    const colour = palette.find((value) => !taken.has(value)) ??
      palette[room.colours.size % palette.length]!;
    room.colours.set(userId, colour);
    return colour;
  }

  function send(peer: Peer, frame: Uint8Array) {
    if (!peer.open) return;
    if ((peer.connection.queued?.() ?? 0) > limits.queuedBytes) {
      drop(peer, CloseCode.flooding, "Connection too slow.");
      return;
    }
    try {
      peer.connection.send(frame);
    } catch {
      drop(peer, CloseCode.idle, "Connection lost.");
    }
  }

  function presence(room: Room, peer: Peer, state: string | null): AwarenessEntry {
    const clock = (room.clocks.get(peer.clientId) ?? 0) + 1;
    room.clocks.set(peer.clientId, clock);
    return { clientId: peer.clientId, clock, state: state ?? "null" };
  }

  /**
   * Adds a connection that arrived with a redeemed ticket. `clientId` is the
   * Yjs client ID of the document on that device. Returns nothing when the
   * connection was refused and closed.
   */
  function connect(
    session: Session,
    clientId: unknown,
    connection: Connection,
  ): Peer | undefined {
    if (
      typeof clientId !== "number" || !Number.isSafeInteger(clientId) ||
      clientId < 0 || clientId > 0xffffffff
    ) {
      connection.close(CloseCode.malformed, "Invalid connection.");
      return;
    }
    const room = roomFor(session);
    if (!room) {
      connection.close(CloseCode.busy, "Shared rooms are busy.");
      return;
    }
    for (const other of [...room.peers]) {
      if (other.clientId !== clientId) continue;
      if (other.user.id !== session.user.id) {
        connection.close(CloseCode.malformed, "Invalid connection.");
        cleanup(room);
        return;
      }
      // The same document reconnecting before its old socket was noticed gone.
      drop(other, CloseCode.replaced, "Connected again.");
    }
    if (
      room.peers.size >= limits.people ||
      connectionsOf(room, session.user.id) >= limits.perPerson
    ) {
      connection.close(CloseCode.busy, "This room is full.");
      cleanup(room);
      return;
    }
    const current = now();
    const peer: Peer = {
      user: { ...session.user, color: colourFor(room, session.user.id) },
      clientId,
      room,
      connection,
      seen: current,
      frames: limits.frameBurst,
      budget: limits.byteBurst,
      refilled: current,
      state: null,
      open: true,
      ...(session.via ? { via: session.via } : {}),
    };
    room.peers.add(peer);
    room.emptySince = null;
    if (session.counted) {
      const visit = room.visits.get(session.user.id);
      // Back within the grace period, or on a second device: the same stay.
      if (visit) visit.left = null;
      else {
        room.visits.set(session.user.id, {
          ...session.counted,
          since: current,
          left: null,
        });
      }
    }
    send(
      peer,
      noticeFrame({
        t: "welcome",
        user: peer.user,
        limits: {
          roomBytes: limits.roomBytes,
          imageBytes: limits.imageBytes,
          // A kept room is the one board or document its message is about.
          items: room.kept ? 1 : limits.items,
          people: limits.people,
        },
        bytes: room.bytes,
        ...(room.kept
          ? {
            kept: {
              kind: room.kept.kind,
              epoch: room.kept.epoch,
              ...(room.kept.note ? { note: room.kept.note } : {}),
            },
            save: room.kept.save,
          }
          : {}),
      }),
    );
    send(peer, syncFrame(SyncStep.vector, Y.encodeStateVector(room.doc)));
    const others: AwarenessEntry[] = [];
    for (const other of room.peers) {
      if (other !== peer && other.state !== null) {
        others.push({
          clientId: other.clientId,
          clock: room.clocks.get(other.clientId) ?? 1,
          state: other.state,
        });
      }
    }
    if (others.length) send(peer, awarenessFrame(others));
    return peer.open ? peer : undefined;
  }

  function cleanup(room: Room) {
    if (!room.peers.size && room.emptySince === null) room.emptySince = now();
  }

  function drop(peer: Peer, code: number, reason: string) {
    if (!peer.open) return;
    leave(peer);
    try {
      peer.connection.close(code, reason);
    } catch { /* Already gone. */ }
  }

  /** Call when the transport reports the connection closed. Safe to repeat. */
  function leave(peer: Peer) {
    if (!peer.open) return;
    peer.open = false;
    const room = peer.room;
    room.peers.delete(peer);
    if (peer.state !== null) {
      const gone = awarenessFrame([presence(room, peer, null)]);
      for (const other of room.peers) send(other, gone);
    }
    const visit = room.visits.get(peer.user.id);
    if (visit && !connectionsOf(room, peer.user.id)) visit.left = now();
    cleanup(room);
    if (room.kept) {
      for (const asked of [...room.kept.asked.values()]) {
        if (asked.peer === peer) asked.done();
      }
      if (!room.peers.size) {
        try {
          options.emptied?.(room.key);
        } catch { /* Saving never disturbs the room. */ }
      }
    }
  }

  /** Whether the room has space for this update; measures the real size when the estimate runs out. */
  function fits(room: Room, incoming: number) {
    if (room.bytes + incoming <= limits.roomBytes) return true;
    room.bytes = Y.encodeStateAsUpdate(room.doc).length;
    return room.bytes + incoming <= limits.roomBytes;
  }

  /** Handles one frame from a connection. */
  function receive(peer: Peer, data: Uint8Array) {
    if (!peer.open) return;
    const current = now();
    if (data.length > limits.frameBytes) {
      return drop(peer, CloseCode.full, "Message too large.");
    }
    const elapsed = Math.max(0, current - peer.refilled) / 1000;
    peer.refilled = current;
    peer.frames = Math.min(limits.frameBurst, peer.frames + elapsed * limits.framesPerSecond) - 1;
    peer.budget = Math.min(limits.byteBurst, peer.budget + elapsed * limits.bytesPerSecond) -
      data.length;
    if (peer.frames < 0 || peer.budget < 0) {
      return drop(peer, CloseCode.flooding, "Too much sent too quickly.");
    }
    peer.seen = current;
    const room = peer.room;
    try {
      const message = readFrame(data);
      if (message.frame === Frame.ping) {
        send(peer, pingFrame(room.bytes));
      } else if (message.frame === Frame.sync) {
        if (message.step === SyncStep.vector) {
          send(
            peer,
            syncFrame(SyncStep.missing, Y.encodeStateAsUpdate(room.doc, message.payload)),
          );
        } else {
          if (!fits(room, message.payload.length)) {
            return drop(peer, CloseCode.full, "This room is full.");
          }
          Y.applyUpdate(room.doc, message.payload, peer);
        }
      } else if (message.frame === Frame.awareness) {
        const entries = readAwareness(message.payload, 4);
        const entry = entries[0];
        // A connection speaks for its own document only.
        if (
          entries.length !== 1 || !entry || entry.clientId !== peer.clientId ||
          entry.state.length > limits.awarenessBytes
        ) return;
        const state: unknown = JSON.parse(entry.state);
        if (state !== null && (typeof state !== "object" || Array.isArray(state))) return;
        // Names, pictures and colours come from the verified sign-in, never from the browser.
        peer.state = state === null
          ? null
          : JSON.stringify({ ...(state as object), user: peer.user });
        const frame = awarenessFrame([presence(room, peer, peer.state)]);
        for (const other of room.peers) if (other !== peer) send(other, frame);
      } else if (message.frame === Frame.picture) {
        const asked = room.kept?.asked.get(message.id);
        // Only the person who was asked may answer.
        if (!asked || asked.peer !== peer) return;
        const picture = message.picture;
        asked.done(
          picture.length && picture.length <= asked.most &&
            imageType(picture) === "image/png"
            ? picture
            : undefined,
        );
      } else {
        drop(peer, CloseCode.malformed, "Unexpected message.");
      }
    } catch {
      drop(peer, CloseCode.malformed, "Malformed message.");
    }
  }

  async function recheck(room: Room) {
    if (room.checking) return;
    room.checking = true;
    room.checkedAt = now();
    try {
      if (room.kept && await options.over?.(room.key).catch(() => false)) {
        return close(room.key, CloseCode.finished, "Ended in chat.");
      }
      const membership = options.membership;
      if (!membership) return;
      // People in one room may have come in through different Activities.
      const through = (peer: Peer) => peer.via ?? room.key;
      await Promise.all([...new Set([...room.peers].map(through))].map(async (key) => {
        try {
          const present = await membership(key);
          for (const peer of [...room.peers]) {
            if (through(peer) !== key) continue;
            if (present === "ended") {
              drop(peer, CloseCode.ended, "This Activity has ended.");
            } else if (present && !present.has(peer.user.id)) {
              drop(peer, CloseCode.removed, "No longer in this Activity.");
            }
          }
        } catch { /* Unknown: ask again next time. */ }
      }));
    } finally {
      room.checking = false;
    }
  }

  /** Forgets a room nobody is in, at once. Answers whether it did. */
  function forget(key: string): boolean {
    const room = rooms.get(key);
    if (!room || room.peers.size) return false;
    for (const userId of [...room.visits.keys()]) endVisit(room, userId);
    for (const asked of [...(room.kept?.asked.values() ?? [])]) asked.done();
    room.doc.destroy();
    rooms.delete(key);
    return true;
  }
  /** Closes a room for everyone in it and forgets it. */
  function close(key: string, code: number, reason: string) {
    const room = rooms.get(key);
    if (!room) return;
    for (const peer of [...room.peers]) drop(peer, code, reason);
    forget(key);
  }

  /** Says where a kept room's saving stands, to everyone in it and to whoever arrives later. */
  function tell(key: string, save: SaveNotice) {
    const room = rooms.get(key);
    if (!room?.kept) return;
    room.kept.save = save;
    const frame = noticeFrame(save);
    for (const peer of room.peers) send(peer, frame);
  }

  /**
   * Asks someone in a kept room for a PNG of a board, since only a browser
   * can draw one. Up to two people are asked in turn. Resolves with nothing
   * when no usable picture came back in time.
   */
  async function render(
    key: string,
    item: string,
    most: number,
    waitMs = 10_000,
  ): Promise<Uint8Array | undefined> {
    const room = rooms.get(key);
    if (!room?.kept) return;
    // Whoever was heard from last is the likeliest to have the board on screen.
    const people = [...room.peers].sort((a, b) => b.seen - a.seen).slice(0, 2);
    for (const peer of people) {
      if (!peer.open) continue;
      const id = randomBytes(8).toString("hex");
      const picture = await new Promise<Uint8Array | undefined>((resolve) => {
        const timer = setTimeout(() => done(), waitMs);
        const done = (answer?: Uint8Array) => {
          clearTimeout(timer);
          if (room.kept!.asked.delete(id)) resolve(answer);
        };
        room.kept!.asked.set(id, { peer, most, done });
        send(peer, noticeFrame({ t: "render", id, item, most }));
      });
      if (picture) return picture;
    }
  }

  /**
   * Housekeeping: closes silent connections, drops rooms that have been empty
   * long enough and re-checks who is still in each Activity. Resolves when the
   * checks it started have finished.
   */
  async function sweep() {
    const current = now();
    for (const [key, session] of tickets) {
      if (session.expires <= current) tickets.delete(key);
    }
    const checks: Promise<void>[] = [];
    for (const room of [...rooms.values()]) {
      for (const peer of [...room.peers]) {
        if (current - peer.seen > limits.idleMs) {
          drop(peer, CloseCode.idle, "Connection idle.");
        }
      }
      for (const [userId, visit] of [...room.visits]) {
        if (visit.left !== null && current - visit.left >= limits.visitGraceMs) {
          endVisit(room, userId);
        }
      }
      if (!room.peers.size) {
        room.emptySince ??= current;
        if (current - room.emptySince >= limits.emptyMs) forget(room.key);
      } else if (room.verified && current - room.checkedAt >= limits.recheckMs) {
        checks.push(recheck(room));
      }
    }
    await Promise.all(checks);
  }

  /** Starts regular housekeeping. The timer never keeps the process alive. */
  function start(everyMs = 5000) {
    if (timer) return;
    timer = setInterval(() => void sweep(), everyMs);
    timer.unref?.();
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
    for (const room of rooms.values()) {
      for (const peer of [...room.peers]) drop(peer, 1001, "Server closing.");
      for (const userId of [...room.visits.keys()]) endVisit(room, userId);
      for (const asked of [...(room.kept?.asked.values() ?? [])]) asked.done();
      room.doc.destroy();
    }
    rooms.clear();
    tickets.clear();
  }

  return {
    limits,
    issue,
    redeem,
    connect,
    receive,
    leave,
    sweep,
    start,
    stop,
    open,
    forget,
    close,
    tell,
    render,
    /** Reads a room's document where it is held. Nothing when the room is not open. */
    read: <T>(room: string, reader: (doc: Y.Doc) => T): T | undefined => {
      const found = rooms.get(room);
      return found ? reader(found.doc) : undefined;
    },
    /** How many connections a room has, or nothing when it is not open. */
    connections: (room: string) => rooms.get(room)?.peers.size,
    /** Figures for tests and health checks. Never content. */
    stats: () => ({
      rooms: rooms.size,
      tickets: tickets.size,
      people: [...rooms.values()].reduce((sum, room) => sum + room.peers.size, 0),
      bytes: held(),
    }),
    /** The people connected to a room, for tests. */
    people: (room: string) => [...(rooms.get(room)?.peers ?? [])].map((peer) => peer.user),
  };
}
export type Hub = ReturnType<typeof createHub>;

// Control characters and marks that reorder text have no place in a name tag.
const unwanted = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
export function cleanName(value: unknown): string {
  const name = typeof value === "string"
    ? value.replace(unwanted, "").replace(/\s+/g, " ").trim()
    : "";
  return [...(name || "Someone")].slice(0, 40).join("");
}
