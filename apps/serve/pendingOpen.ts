import { isAuthorized } from "@mpeg-v/utils";
import {
  PENDING_OPEN_DOWNLOAD_MS,
  PENDING_OPEN_TTL_MS,
  type PendingOpenInput,
  type PendingOpenRecord,
  validatePendingOpen,
} from "../mpeg-v/types/pendingOpen.ts";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import { settingsStore } from "./settings.ts";
import { assertAllowed, type SettingsStore } from "./settingsStore.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import {
  inputFormat,
  type JobRecord,
  recordJob,
  recording,
} from "./metrics.ts";

interface Entry extends PendingOpenRecord {
  claimed: boolean;
}

/**
 * Files a person asked to open in the Activity, waiting to be collected.
 * Kept in memory only: nothing here is written to disk or survives a restart.
 */
export class PendingOpenStore {
  private entries = new Map<string, Entry>();
  constructor(
    private ttl = PENDING_OPEN_TTL_MS,
    private download = PENDING_OPEN_DOWNLOAD_MS,
    private capacity = 5000,
  ) {}
  private sweep(now: number) {
    for (const [userId, entry] of this.entries) {
      if (entry.expiresAt <= now) this.entries.delete(userId);
    }
  }
  private public(entry: Entry): PendingOpenRecord {
    const { claimed: _claimed, ...record } = entry;
    return record;
  }
  /** One waiting handoff per person. A newer one replaces the older. */
  put(
    userId: string,
    input: PendingOpenInput,
    now = Date.now(),
  ): PendingOpenRecord {
    if (!validDiscordId(userId)) throw new HttpError(400, "Invalid user.");
    this.sweep(now);
    if (!this.entries.has(userId) && this.entries.size >= this.capacity) {
      throw new HttpError(429, "Too many files are waiting. Try again shortly.");
    }
    const entry: Entry = {
      ...validatePendingOpen(input),
      id: crypto.randomUUID(),
      userId,
      createdAt: now,
      expiresAt: now + this.ttl,
      claimed: false,
    };
    this.entries.set(userId, entry);
    return this.public(entry);
  }
  /** Hands the record over once. Afterwards only its id can fetch it, briefly. */
  claim(userId: string, now = Date.now()): PendingOpenRecord | undefined {
    this.sweep(now);
    const entry = this.entries.get(userId);
    if (!entry || entry.claimed) return undefined;
    entry.claimed = true;
    entry.expiresAt = now + this.download;
    return this.public(entry);
  }
  /** A collected record, for relaying its files while the download window is open. */
  get(
    userId: string,
    id: string,
    now = Date.now(),
  ): PendingOpenRecord | undefined {
    this.sweep(now);
    const entry = this.entries.get(userId);
    return entry?.claimed && entry.id === id ? this.public(entry) : undefined;
  }
  remove(userId: string, id?: string): boolean {
    const entry = this.entries.get(userId);
    if (!entry || id !== undefined && entry.id !== id) return false;
    return this.entries.delete(userId);
  }
  get size() {
    return this.entries.size;
  }
}
export const pendingOpens = new PendingOpenStore();

const headers = { "Cache-Control": "no-store" };

/**
 * Internal route. The bot writes a handoff after checking who asked; the web
 * backend reads it only for the Discord account it has verified.
 */
export async function handlePendingOpen(
  req: Request,
  store: PendingOpenStore = pendingOpens,
  authorized = isAuthorized,
  getBlocks: () => SettingsStore = settingsStore,
  record: (job: JobRecord) => unknown = (job) =>
    recording() && void recordJob(job),
): Promise<Response> {
  if (!authorized(req)) return new Response(null, { status: 401, headers });
  try {
    const match = new URL(req.url).pathname.match(
      /^\/pending-open\/([1-9]\d{0,19})(?:\/(claim|[a-f\d-]{36}))?$/i,
    );
    if (!match) throw new HttpError(404, "Nothing is waiting.");
    const userId = match[1]!, part = match[2];
    if (!part && req.method === "PUT") {
      const body = await readJson(req);
      let input: PendingOpenInput;
      try {
        input = validatePendingOpen(body);
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
      // Blocked accounts and servers cannot hand files to the workspace either.
      await assertAllowed(
        { userId, guildId: input.source.guildId },
        getBlocks,
      );
      const record = store.put(userId, input);
      return Response.json({
        id: record.id,
        expiresAt: record.expiresAt,
        files: record.files.length,
      }, { headers });
    }
    if (part === "claim" && req.method === "POST") {
      const started = performance.now(), pending = store.claim(userId);
      // Counted once, when the Activity collects the files: from here the
      // website's server fetches them for this person. No names are kept.
      if (pending) {
        record({
          tool: "open",
          type: "menu",
          format: inputFormat(pending.files[0]?.name ?? pending.text?.name),
          userId,
          guildId: pending.source.guildId,
          channelId: pending.source.channelId,
          milliseconds: performance.now() - started,
          inputSize: pending.files.reduce((sum, file) => sum + file.size, 0),
          outputSize: 0,
        });
      }
      return Response.json({ pending: pending ?? null }, { headers });
    }
    if (part && part !== "claim" && req.method === "GET") {
      const record = store.get(userId, part.toLowerCase());
      if (!record) throw new HttpError(404, "These files are no longer waiting.");
      return Response.json(record, { headers });
    }
    if (part !== "claim" && req.method === "DELETE") {
      return Response.json({
        removed: store.remove(userId, part?.toLowerCase()),
      }, { headers });
    }
    throw new HttpError(405, "Unsupported method.");
  } catch (error) {
    return errorResponse(
      error instanceof HttpError
        ? error
        : new HttpError(503, "Files could not be handed over. Try again."),
    );
  }
}
