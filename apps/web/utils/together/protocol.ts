import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

/**
 * The wire format of a shared room. Every frame is binary and starts with one
 * of these numbers. `sync` and `awareness` carry the standard Yjs payloads, so
 * the room's content is merged by Yjs on every device and on the relay.
 */
export const Frame = {
  /** A Yjs sync message: state vector (0), missing updates (1) or an update (2). */
  sync: 0,
  /** Who is here and where they are looking. Identity is filled in by the relay. */
  awareness: 1,
  /** A small JSON note from the relay, such as the welcome. */
  notice: 2,
  /** Sent by the browser; answered with the room's size in bytes. */
  ping: 3,
  /** Sent by the browser when the relay asked it for a picture of a board. */
  picture: 4,
} as const;

export const SyncStep = { vector: 0, missing: 1, update: 2 } as const;

/** Why the relay closed a connection. 44xx codes are final unless noted. */
export const CloseCode = {
  malformed: 4400,
  unauthorised: 4401,
  /** No longer taking part in the Activity. */
  removed: 4403,
  /** The Activity is over. */
  ended: 4404,
  /** Nothing heard for too long. The browser may reconnect. */
  idle: 4408,
  /** The same device connected again. */
  replaced: 4409,
  /** Ended from its message in chat. */
  finished: 4410,
  /** The room has reached its size limit. */
  full: 4413,
  /** Too much sent too quickly. The browser may reconnect after a pause. */
  flooding: 4429,
  /** The relay has no space for another room or person. */
  busy: 4503,
} as const;
export type CloseCode = (typeof CloseCode)[keyof typeof CloseCode];

/** Close codes after which reconnecting cannot help. */
export const finalCloseCodes: readonly number[] = [
  CloseCode.removed,
  CloseCode.ended,
  CloseCode.replaced,
  CloseCode.finished,
  CloseCode.full,
];

export interface TogetherLimits {
  /** Encoded size of everything in one room. */
  roomBytes: number;
  /** One picture placed on a board, after it has been shrunk on the device. */
  imageBytes: number;
  /** Boards and documents in one room. */
  items: number;
  /** Connections in one room. */
  people: number;
}
export const defaultLimits: TogetherLimits = {
  roomBytes: 16 * 1024 * 1024,
  imageBytes: 600 * 1024,
  items: 24,
  people: 32,
};

export interface TogetherPerson {
  id: string;
  name: string;
  avatar: string | null;
  /** `#rrggbb`, given by the relay and the same for everyone in the room. */
  color: string;
}
/**
 * Set for a room that belongs to a message in chat. It holds the one board or
 * document, and the relay saves it back into that message.
 */
export interface KeptRoom {
  kind: "board" | "doc";
  /**
   * Changes each time the relay opens the room again from its last save. A
   * browser still holding an earlier copy must drop it, not merge it in.
   */
  epoch: string;
  /** Said once on arrival, for example when the last save could not be read. */
  note?: string;
}
/** Where a kept room's work stands. `reason` finishes the sentence "Not saved: …". */
export interface SaveNotice {
  t: "save";
  state:
    /** Nothing has changed since the room was opened. */
    | "idle"
    | "saving"
    | "saved"
    /** This save did not work; the next change tries again. */
    | "failed"
    /** Saving into the message is over here. Sending to chat still works. */
    | "stopped";
  /** When it was last saved, in milliseconds. */
  at?: number;
  reason?: string;
}
/** Asks one browser for a PNG of a board, at most `most` bytes. */
export interface RenderNotice {
  t: "render";
  id: string;
  item: string;
  most: number;
}
export interface WelcomeNotice {
  t: "welcome";
  user: TogetherPerson;
  limits: TogetherLimits;
  bytes: number;
  kept?: KeptRoom;
  save?: SaveNotice;
}
export type Notice = WelcomeNotice | SaveNotice | RenderNotice;

export interface AwarenessEntry {
  clientId: number;
  clock: number;
  /** JSON text of the state; `"null"` when the person has left. */
  state: string;
}

export function syncFrame(step: number, payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.sync);
  encoding.writeVarUint(encoder, step);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

export const awarenessFrame = (entries: AwarenessEntry[]) =>
  awarenessUpdateFrame(awarenessPayload(entries));

/** Wraps a payload made by `encodeAwarenessUpdate` from `y-protocols/awareness`. */
export function awarenessUpdateFrame(payload: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.awareness);
  encoding.writeVarUint8Array(encoder, payload);
  return encoding.toUint8Array(encoder);
}

/** The payload `y-protocols/awareness` reads with `applyAwarenessUpdate`. */
export function awarenessPayload(entries: AwarenessEntry[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, entries.length);
  for (const entry of entries) {
    encoding.writeVarUint(encoder, entry.clientId);
    encoding.writeVarUint(encoder, entry.clock);
    encoding.writeVarString(encoder, entry.state);
  }
  return encoding.toUint8Array(encoder);
}

/** Reads an awareness payload. Throws on anything malformed or oversized. */
export function readAwareness(payload: Uint8Array, most = 64): AwarenessEntry[] {
  const decoder = decoding.createDecoder(payload);
  const count = decoding.readVarUint(decoder);
  if (count > most) throw new Error("Too many awareness entries.");
  const entries: AwarenessEntry[] = [];
  for (let index = 0; index < count; index++) {
    entries.push({
      clientId: decoding.readVarUint(decoder),
      clock: decoding.readVarUint(decoder),
      state: decoding.readVarString(decoder),
    });
  }
  return entries;
}

export function noticeFrame(notice: Notice): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.notice);
  encoding.writeVarString(encoder, JSON.stringify(notice));
  return encoding.toUint8Array(encoder);
}

export function pingFrame(bytes?: number): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.ping);
  if (bytes !== undefined) encoding.writeVarUint(encoder, Math.max(0, Math.round(bytes)));
  return encoding.toUint8Array(encoder);
}

/** The answer to a render notice. An empty picture says it could not be made. */
export function pictureFrame(id: string, picture: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, Frame.picture);
  encoding.writeVarString(encoder, id);
  encoding.writeVarUint8Array(encoder, picture);
  return encoding.toUint8Array(encoder);
}

export type Incoming =
  | { frame: typeof Frame.sync; step: number; payload: Uint8Array }
  | { frame: typeof Frame.picture; id: string; picture: Uint8Array }
  | { frame: typeof Frame.awareness; payload: Uint8Array }
  | { frame: typeof Frame.notice; notice: unknown }
  | { frame: typeof Frame.ping; bytes: number | undefined };

/** Splits one frame into its parts. Throws on anything malformed. */
export function readFrame(data: Uint8Array): Incoming {
  const decoder = decoding.createDecoder(data);
  const frame = decoding.readVarUint(decoder);
  switch (frame) {
    case Frame.sync: {
      const step = decoding.readVarUint(decoder);
      if (step > SyncStep.update) throw new Error("Unknown sync step.");
      return { frame, step, payload: decoding.readVarUint8Array(decoder) };
    }
    case Frame.awareness:
      return { frame, payload: decoding.readVarUint8Array(decoder) };
    case Frame.notice:
      return { frame, notice: JSON.parse(decoding.readVarString(decoder)) };
    case Frame.picture:
      return {
        frame,
        id: decoding.readVarString(decoder),
        picture: decoding.readVarUint8Array(decoder),
      };
    case Frame.ping:
      return {
        frame,
        bytes: decoding.hasContent(decoder) ? decoding.readVarUint(decoder) : undefined,
      };
    default:
      throw new Error("Unknown frame.");
  }
}

/** What the server says when an invite's room is gone. The Activity then opens its own room. */
export const INVITE_ENDED = "This invite has ended.";
/** The room a Discord Activity instance shares. */
export const activityRoom = (instanceId: string) => `d:${instanceId}`;
/** A room opened by name, only where the server allows it for testing. */
export const openRoom = (name: string) => `o:${name}`;
/** The room of a board or document started in chat: it belongs to that message. */
export const messageRoom = (messageId: string) => `m:${messageId}`;
/** A kept room by name, for trying saving on a test machine. */
export const keptTestRoom = (name: string) => `k:${name}`;
