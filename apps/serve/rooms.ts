import { isAuthorized } from "@mpeg-v/utils";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  type RoomGrant,
  type RoomRecordInput,
  TOKEN_MS,
  validateRoomRecord,
} from "../web/utils/core/messageRoom.ts";
import { settingsStore } from "./settings.ts";
import { assertAllowed, type SettingsStore } from "./settingsStore.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { type JobRecord, recordJob, recording } from "./metrics.ts";

/** A Join press is good for this long before the Activity has to use it. */
export const ROOM_WAITING_MS = 10 * 60_000;
/** A person who entered stays allowed this long after their last connection. */
export const ROOM_ENTERED_MS = 6 * 60 * 60_000;
/** A message nobody touched for this long is forgotten. Its next Join notes it again. */
export const ROOM_RECORD_MS = 24 * 60 * 60_000;
const notAllowed = "Press Join on its message in chat to open this.";
const over = "This was ended in chat.";

interface Person {
  /** The Activity the person entered through, once they have. */
  instanceId?: string;
  at: number;
  expiresAt: number;
}
interface Entry {
  record?: Omit<RoomRecordInput, "token" | "started">;
  tokens: { token: string; expiresAt: number }[];
  people: Map<string, Person>;
  ended: boolean;
  touchedAt: number;
}

/**
 * Rooms started in chat: which message each belongs to and who pressed Join.
 * Only the bot writes here, from button presses Discord delivered to it, so
 * the website never has to take a browser's word for which room someone may
 * enter. Kept in memory only; the message itself holds everything needed to
 * note a room again.
 */
export class RoomStore {
  private rooms = new Map<string, Entry>();
  /** The room last entered through each Activity. */
  private instances = new Map<string, string>();
  constructor(private capacity = 5000) {}

  private sweep(now: number) {
    for (const [id, entry] of this.rooms) {
      for (const [userId, person] of entry.people) {
        if (person.expiresAt <= now) entry.people.delete(userId);
      }
      entry.tokens = entry.tokens.filter((item) => item.expiresAt > now);
      if (now - entry.touchedAt >= ROOM_RECORD_MS) this.rooms.delete(id);
    }
    for (const [instance, id] of this.instances) {
      const entry = this.rooms.get(id);
      const used = entry && !entry.ended &&
        [...entry.people.values()].some((person) => person.instanceId === instance);
      if (!used) this.instances.delete(instance);
    }
  }
  private entry(id: string, now: number): Entry {
    this.sweep(now);
    let entry = this.rooms.get(id);
    if (!entry) {
      if (this.rooms.size >= this.capacity) {
        throw new HttpError(429, "Too much is going on. Try again shortly.");
      }
      entry = { tokens: [], people: new Map(), ended: false, touchedAt: now };
      this.rooms.set(id, entry);
    }
    entry.touchedAt = now;
    return entry;
  }
  private keep(entry: Entry, token: string | undefined, now: number) {
    if (!token || entry.tokens.some((item) => item.token === token)) return;
    // A little short of Discord's own limit, so one is never tried too late.
    entry.tokens.unshift({ token, expiresAt: now + TOKEN_MS - 30_000 });
    entry.tokens.length = Math.min(entry.tokens.length, 4);
  }

  /** The bot: this person started the room or pressed Join on its message. */
  join(id: string, userId: string, input: RoomRecordInput, now = Date.now()) {
    const entry = this.entry(id, now);
    if (entry.ended) throw new HttpError(410, over);
    const { token, started: _started, ...record } = input;
    // The name given to the command outlives a Join that could not read it.
    entry.record = {
      ...record,
      ...(record.name ?? entry.record?.name
        ? { name: record.name ?? entry.record?.name }
        : {}),
    };
    this.keep(entry, token, now);
    entry.people.set(userId, { at: now, expiresAt: now + ROOM_WAITING_MS });
  }
  /**
   * The website: someone already in this room asked this person in, with an
   * invite that opened their own Activity. It counts like a Join pressed in
   * chat. Someone who is in the room already is left as they are.
   */
  invite(id: string, userId: string, now = Date.now()) {
    this.sweep(now);
    const entry = this.rooms.get(id);
    if (entry?.ended) throw new HttpError(410, over);
    if (!entry?.record) throw new HttpError(403, notAllowed);
    if (!entry.people.has(userId)) {
      entry.people.set(userId, { at: now, expiresAt: now + ROOM_WAITING_MS });
    }
    entry.touchedAt = now;
    const { kind, name } = entry.record;
    return { id, kind, ...(name ? { name } : {}) };
  }
  /** Takes back a Join that never reached the Activity. */
  withdraw(id: string, userId: string) {
    const entry = this.rooms.get(id);
    if (entry && !entry.people.get(userId)?.instanceId) entry.people.delete(userId);
  }
  /**
   * The room this person should be shown in this Activity: the newest they
   * pressed Join for, or the one someone else in the same Activity is in.
   */
  waiting(userId: string, instanceId: string, now = Date.now()) {
    this.sweep(now);
    let found: { id: string; entry: Entry; at: number } | undefined;
    for (const [id, entry] of this.rooms) {
      const person = entry.people.get(userId);
      if (
        !person || entry.ended || !entry.record ||
        (person.instanceId && person.instanceId !== instanceId) ||
        (found && found.at >= person.at)
      ) continue;
      found = { id, entry, at: person.at };
    }
    if (!found) {
      const id = this.instances.get(instanceId), entry = id && this.rooms.get(id);
      if (!id || !entry || entry.ended || !entry.record) return;
      // Being in the same Activity is the invitation.
      entry.people.set(userId, {
        instanceId,
        at: now,
        expiresAt: now + ROOM_ENTERED_MS,
      });
      found = { id, entry, at: now };
    }
    const { kind, name } = found.entry.record!;
    return { id: found.id, kind, ...(name ? { name } : {}) };
  }
  /** The website, each time this person connects: are they still allowed, and where does the work live? */
  enter(id: string, userId: string, instanceId: string, now = Date.now()): RoomGrant {
    this.sweep(now);
    const entry = this.rooms.get(id);
    if (entry?.ended) throw new HttpError(410, over);
    const person = entry?.people.get(userId);
    if (
      !entry?.record || !person ||
      (person.instanceId && person.instanceId !== instanceId)
    ) throw new HttpError(403, notAllowed);
    person.instanceId = instanceId;
    person.expiresAt = now + ROOM_ENTERED_MS;
    entry.touchedAt = now;
    this.instances.set(instanceId, id);
    return { id, ...entry.record };
  }
  /** What saving needs to know right now. */
  state(id: string, now = Date.now()) {
    this.sweep(now);
    const entry = this.rooms.get(id);
    if (entry) entry.touchedAt = now;
    return {
      ended: entry?.ended ?? false,
      tokens: entry?.tokens.map((item) => item.token) ?? [],
    };
  }
  /** Nobody enters after this. The token lets one last save reach the message. */
  end(id: string, token: string | undefined, now = Date.now()) {
    const entry = this.entry(id, now);
    entry.ended = true;
    entry.people.clear();
    this.keep(entry, token, now);
  }
  get size() {
    return this.rooms.size;
  }
}
export const roomStore = new RoomStore();

const headers = { "Cache-Control": "no-store" };
const instance = (body: unknown) => {
  const id = (body as { instanceId?: unknown } | null)?.instanceId;
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) {
    throw new HttpError(400, "Invalid request.");
  }
  return id;
};

/**
 * Internal route. The bot writes who joined; the website asks only for the
 * Discord account it has verified.
 *
 *   PUT    /rooms/{message}/people/{user}   the bot: started or pressed Join
 *   DELETE /rooms/{message}/people/{user}   the bot: the launch failed
 *   POST   /rooms/{message}/people/{user}   the website: entering, { instanceId }
 *   POST   /rooms/waiting/{user}            the website: which room to show, { instanceId }
 *   POST   /rooms/{message}/invited/{user}  the website: asked in by someone in the room
 *   GET    /rooms/{message}                 the website: ended, and tokens to save with
 *   POST   /rooms/{message}/end             the bot: End was pressed, { token? }
 */
export async function handleRooms(
  req: Request,
  store: RoomStore = roomStore,
  authorized = isAuthorized,
  getBlocks: () => SettingsStore = settingsStore,
  record: (job: JobRecord) => unknown = (job) =>
    recording() && void recordJob(job),
): Promise<Response> {
  if (!authorized(req)) return new Response(null, { status: 401, headers });
  try {
    const path = new URL(req.url).pathname;
    const waiting = path.match(/^\/rooms\/waiting\/([1-9]\d{0,19})$/);
    if (waiting) {
      if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
      const room = store.waiting(waiting[1]!, instance(await readJson(req)));
      return Response.json({ room: room ?? null }, { headers });
    }
    const match = path.match(
      /^\/rooms\/([1-9]\d{0,19})(?:\/(end)|\/(people|invited)\/([1-9]\d{0,19}))?$/,
    );
    if (!match) throw new HttpError(404, "Not found.");
    const id = match[1]!, userId = match[4];
    if (match[3] === "invited") {
      if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
      if (!validDiscordId(userId)) throw new HttpError(400, "Invalid user.");
      await assertAllowed({ userId }, getBlocks);
      return Response.json({ room: store.invite(id, userId) }, { headers });
    }
    if (match[2]) {
      if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
      const token = (await readJson(req))?.token;
      store.end(
        id,
        typeof token === "string" && /^[\w.-]{20,400}$/.test(token)
          ? token
          : undefined,
      );
      return Response.json({ ended: true }, { headers });
    }
    if (!userId) {
      if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
      return Response.json(store.state(id), { headers });
    }
    if (!validDiscordId(userId)) throw new HttpError(400, "Invalid user.");
    if (req.method === "PUT") {
      let input: RoomRecordInput;
      try {
        input = validateRoomRecord(await readJson(req));
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, (error as Error).message);
      }
      // Blocked accounts and servers can neither start nor join.
      await assertAllowed({ userId, guildId: input.guildId }, getBlocks);
      store.join(id, userId, input);
      if (input.started) {
        // Counted once, when the command posted its message. No name is kept.
        record({
          tool: "room",
          type: "slash",
          format: "none",
          userId,
          guildId: input.guildId,
          channelId: input.channelId,
          milliseconds: 0,
          inputSize: 0,
          outputSize: 0,
        });
      }
      return Response.json({ joined: true }, { headers });
    }
    if (req.method === "POST") {
      const grant = store.enter(id, userId, instance(await readJson(req)));
      // A block set since the Join counts at once.
      await assertAllowed({ userId, guildId: grant.guildId }, getBlocks);
      return Response.json(grant, { headers });
    }
    if (req.method === "DELETE") {
      store.withdraw(id, userId);
      return Response.json({ removed: true }, { headers });
    }
    throw new HttpError(405, "Unsupported method.");
  } catch (error) {
    return errorResponse(
      error instanceof HttpError
        ? error
        : new HttpError(503, "This is unavailable right now. Try again."),
    );
  }
}
