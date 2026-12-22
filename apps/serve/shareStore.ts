import { HttpError } from "./http.ts";
import { S3Error } from "./s3.ts";
import { DiskKeep, PieceError, type ShareKeep, shareKeep } from "./shareKeep.ts";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import {
  chunkCount,
  chunkLength,
  FOLLOW_UP_MS,
  isReportReason,
  lifetimeOf,
  messageLink,
  newShareId,
  NOTICE_QUIET_MS,
  type NoticeRequest,
  type ReportReason,
  REQUEST_NOTICES,
  type RequestCardState,
  type RequestView,
  SHARE_CHUNK_BYTES,
  SHARE_REPORT_DETAIL_LENGTH,
  shareDisplayName,
  type ShareFile,
  shareFileName,
  type ShareLifetime,
  type ShareLimits,
  shareLimits,
  shareNote,
  shareText,
  type UploadOffer,
  validShareId,
} from "../web/utils/core/share.ts";

/** A refusal with a `code` the bot and the website can tell apart. */
export class ShareError extends HttpError {
  constructor(status: number, message: string, public code: string) {
    super(status, message);
  }
}
const gone = () => new ShareError(410, shareText.gone, "gone");

export interface Person {
  id: string;
  name: string;
}
/** A command's reply can be followed up for a short while with this. */
export interface FollowUp {
  applicationId: string;
  token: string;
  /** Milliseconds since 1970. */
  until: number;
}
/** The facts kept beside one stored file, or beside the place waiting for it. */
export interface StoredShare {
  version: 1;
  id: string;
  /** SHA-256 of the upload ticket. The ticket itself is never stored. */
  ticket: string;
  state: "waiting" | "uploading" | "ready";
  /** The request this file answers, if any. */
  requestId?: string;
  /** Who may delete it and, when it is restricted, download it. */
  owner: Person;
  /** Who sent the bytes. */
  uploader?: Person;
  guildId?: string;
  channelId?: string;
  /** The website's address, for the links in cards. */
  site: string;
  name: string;
  size: number;
  received: number;
  nextChunk: number;
  /** Seconds the finished file is kept. */
  lifetime: number;
  once: boolean;
  restricted: boolean;
  createdAt: number;
  /** A waiting place is given up when no upload has started by then. */
  startBy: number;
  startedAt?: number;
  touchedAt?: number;
  finishedAt?: number;
  expiresAt?: number;
  followUp?: FollowUp;
  /** Whether the card reached the chat, once that has been tried. */
  announced?: boolean;
  /** Object storage only: the upload in parts the pieces go to, while it is unfinished. */
  upload?: string;
  /** Object storage only: what names each stored piece when the file is put together. */
  parts?: string[];
}
export interface StoredRequest {
  version: 1;
  id: string;
  owner: Person;
  /** The one account that may answer, when one was named. */
  askedOf?: Person;
  note: string;
  guildId?: string;
  channelId?: string;
  site: string;
  lifetime: number;
  once: boolean;
  restricted: boolean;
  maxFiles: number;
  createdAt: number;
  closesAt: number;
  closed?: "fulfilled" | "owner";
  followUp?: FollowUp;
  /** The request's card in the chat, once the bot has said which message it is. */
  messageId?: string;
  /** Files the person who asked was told about one by one. */
  told?: number;
  /** Files that came after those and are told about together, and when the last came. */
  untold?: number;
  untoldAt?: number;
  /** Whether the last notice reached the person who asked. */
  reached?: boolean;
}
export interface StoredReport {
  at: string;
  shareId: string;
  reason: ReportReason;
  detail: string;
  reporterId?: string;
  ownerId: string;
  uploaderId?: string;
  guildId?: string;
  size: number;
}
interface LedgerEntry {
  shareId: string;
  userId: string;
  at: number;
  bytes: number;
}
export interface SweepResult {
  expired: number;
  unfinished: number;
  orphans: number;
}

const ticketPattern = /^[a-z2-7]{52}$/;
export const validTicket = (value: unknown): value is string =>
  typeof value === "string" && ticketPattern.test(value);
async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const person = (value: unknown): Person | undefined => {
  const item = value as Partial<Person> | null;
  return item && validDiscordId(item.id)
    ? { id: item.id, name: shareDisplayName(item.name) }
    : undefined;
};
const whole = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function storedShare(value: unknown, id: string): StoredShare | undefined {
  const item = value as StoredShare | null;
  return item && item.version === 1 && item.id === id &&
      ["waiting", "uploading", "ready"].includes(item.state) &&
      person(item.owner) && typeof item.ticket === "string" &&
      typeof item.name === "string" && whole(item.size) &&
      whole(item.received) && whole(item.nextChunk) && whole(item.lifetime) &&
      whole(item.createdAt) && whole(item.startBy) &&
      typeof item.site === "string" &&
      (item.state !== "ready" || whole(item.expiresAt))
    ? item
    : undefined;
}
function storedRequest(value: unknown, id: string): StoredRequest | undefined {
  const item = value as StoredRequest | null;
  return item && item.version === 1 && item.id === id && person(item.owner) &&
      typeof item.note === "string" && whole(item.lifetime) &&
      whole(item.maxFiles) && whole(item.createdAt) && whole(item.closesAt) &&
      typeof item.site === "string"
    ? item
    : undefined;
}

const unavailable = () =>
  new ShareError(503, shareText.unavailable, "unavailable");

/**
 * Files people hand to each other. The bytes and the facts about them are
 * kept in one place, a bucket or a directory (see shareKeep.ts), so a restart
 * loses nothing and can still delete things on time. Nothing here is kept
 * longer than its lifetime, and deleting removes the bytes.
 *
 * One worker per place.
 */
export class ShareStore {
  private shares = new Map<string, StoredShare>();
  private requests = new Map<string, StoredRequest>();
  /** Ticket digest to share id. */
  private tickets = new Map<string, string>();
  private ledger: LedgerEntry[] = [];
  /** Byte ranges handed out in full, for files that go after one download. */
  private delivered = new Map<string, [number, number][]>();
  private grants = new Map<string, { id: string; until: number }>();
  /** Shares with a piece being written. */
  private writing = new Set<string>();
  private saves = new Map<string, Promise<unknown>>();
  /** Removals that failed and are tried again, by what they remove. */
  private leftovers = new Map<string, () => Promise<void>>();
  private reported = new Map<string, Set<string>>();
  /** Uploads being put together right now, so asking twice finishes once. */
  private finishing = new Map<string, Promise<void>>();
  private opened?: Promise<SweepResult>;
  private timer?: number;
  /** Where the bytes and the facts are kept. */
  readonly keep: ShareKeep;

  constructor(
    /** A directory on this machine, or any other place to keep things. */
    place: string | ShareKeep,
    readonly limits: ShareLimits = shareLimits(),
    private now: () => number = Date.now,
    private log: (message: string) => void = (message) => console.log(message),
  ) {
    this.keep = typeof place === "string" ? new DiskKeep(place) : place;
  }

  /** The store's clock, for callers that must agree with it. */
  time = () => this.now();

  // Names and saving.
  private shareFacts = (id: string) => `${id}.json`;
  private requestFacts = (id: string) => `request-${id}.json`;
  /** Writes do not overtake each other: each file's saves run in the order they were asked for. */
  private queue<T>(name: string, work: () => Promise<T>): Promise<T> {
    const next = (this.saves.get(name) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    this.saves.set(name, settled);
    void settled.then(() => {
      if (this.saves.get(name) === settled) this.saves.delete(name);
    });
    return next;
  }
  /** Replaces a document whole, so a crash never leaves half of one. */
  private write(name: string, value: unknown): Promise<void> {
    const text = JSON.stringify(value);
    return this.queue(name, () => this.keep.writeText(name, text));
  }
  private saveShare(share: StoredShare) {
    return this.write(this.shareFacts(share.id), share);
  }
  private saveRequest(request: StoredRequest) {
    return this.write(this.requestFacts(request.id), request);
  }
  private saveLedger() {
    return this.write("ledger.json", this.ledger);
  }
  /** Runs a removal. One that fails is kept and tried again by the sweep. */
  private async removal(label: string, work: () => Promise<void>) {
    try {
      await work();
      this.leftovers.delete(label);
    } catch {
      // Still open somewhere, or the storage is away for a moment.
      this.leftovers.set(label, work);
    }
  }
  private unlink(name: string) {
    return this.removal(`document ${name}`, () => this.keep.remove(name));
  }
  private eraseBytes(id: string, upload?: string) {
    return this.removal(
      `file ${id} ${upload ?? ""}`,
      () => this.keep.erase(id, upload),
    );
  }
  /** Removes a file's bytes and facts, after any save still under way. */
  private erase(id: string, upload?: string) {
    return this.queue(this.shareFacts(id), async () => {
      await this.eraseBytes(id, upload);
      await this.unlink(this.shareFacts(id));
    });
  }

  // Opening and sweeping.
  /**
   * Reads what is kept and removes everything that should not be there:
   * expired files, uploads nobody finished, and files without their facts or
   * facts without their file. Safe to call more than once.
   */
  open(): Promise<SweepResult> {
    return this.opened ??= this.load();
  }
  private async load(): Promise<SweepResult> {
    await this.keep.prepare();
    const listing = await this.keep.list();
    let orphans = 0;
    const discard = async (name: string) => {
      orphans++;
      await this.unlink(name);
    };
    // A save that was cut short.
    for (const name of listing.stray) await discard(name);
    for (const name of listing.documents) {
      const request = name.match(/^request-([a-z2-7]{26})\.json$/);
      const share = name.match(/^([a-z2-7]{26})\.json$/);
      if (!request && !share) continue;
      let facts: unknown;
      try {
        facts = JSON.parse((await this.keep.readText(name)) ?? "");
      } catch { /* Unreadable facts are treated as none. */ }
      const found = request
        ? storedRequest(facts, request[1]!)
        : storedShare(facts, share![1]!);
      if (!found) await discard(name);
      else if (request) this.requests.set(found.id, found as StoredRequest);
      else this.shares.set(found.id, found as StoredShare);
    }
    for (const share of [...this.shares.values()]) {
      const size = listing.files.get(share.id);
      const sound = share.state === "waiting"
        ? !size
        : share.state === "ready"
        ? size === share.size
        : share.upload === undefined
        ? (size ?? -1) >= share.received
        // In object storage the pieces sit in an upload in parts. One that
        // was put together just before the worker stopped is whole already.
        : Boolean(listing.uploads.get(share.id)?.has(share.upload)) ||
          size === share.size;
      // A file that answers a request the store no longer knows has no owner page.
      if (!sound || share.requestId && !this.requests.has(share.requestId)) {
        this.shares.delete(share.id);
        orphans++;
        await this.erase(share.id, share.upload);
        continue;
      }
      if (share.ticket) this.tickets.set(share.ticket, share.id);
    }
    for (const id of listing.files.keys()) {
      if (this.shares.has(id)) continue;
      orphans++;
      await this.eraseBytes(id);
    }
    for (const [id, uploads] of listing.uploads) {
      for (const upload of uploads) {
        if (this.shares.get(id)?.upload === upload) continue;
        orphans++;
        await this.removal(
          `upload ${id} ${upload}`,
          () => this.keep.abandon(id, upload),
        );
      }
    }
    if (listing.documents.includes("ledger.json")) {
      try {
        const saved = JSON.parse(
          (await this.keep.readText("ledger.json")) ?? "",
        );
        if (Array.isArray(saved)) {
          this.ledger = saved.filter((entry) =>
            validShareId(entry?.shareId) && validDiscordId(entry?.userId) &&
            whole(entry?.at) && whole(entry?.bytes)
          );
        }
      } catch { /* The day's count starts again. */ }
    }
    const swept = await this.sweep();
    return { ...swept, orphans: orphans + swept.orphans };
  }
  /**
   * Deletes what has run out of time. Runs at start, twice a minute after
   * that, and before anything is read, so nothing is served late.
   */
  async sweep(now = this.now()): Promise<SweepResult> {
    const result: SweepResult = { expired: 0, unfinished: 0, orphans: 0 };
    const work: Promise<unknown>[] = [];
    for (const share of [...this.shares.values()]) {
      const late = share.state === "ready"
        ? share.expiresAt! <= now
        : share.state === "waiting"
        ? share.startBy <= now
        : (share.touchedAt ?? share.startedAt ?? 0) +
              this.limits.stalledMinutes * 60_000 <= now ||
          (share.startedAt ?? 0) + this.limits.uploadHours * 3_600_000 <= now;
      if (late) {
        if (share.state === "ready") result.expired++;
        else result.unfinished++;
        work.push(this.drop(share));
      } else if (share.followUp && share.followUp.until <= now) {
        // A reply token that can no longer be used is not kept.
        delete share.followUp;
        work.push(this.saveShare(share));
      }
    }
    for (const request of [...this.requests.values()]) {
      // A request that was closed early is kept until its time is up, so its
      // link can still say that it is closed.
      if (request.closesAt <= now && !this.filesOf(request.id).length) {
        work.push(this.forget(request));
        result.expired++;
      } else if (request.followUp && request.followUp.until <= now) {
        delete request.followUp;
        work.push(this.saveRequest(request));
      }
    }
    const before = this.ledger.length;
    this.ledger = this.ledger.filter((entry) => now - entry.at < 86_400_000);
    if (this.ledger.length !== before) work.push(this.saveLedger());
    for (const [token, grant] of this.grants) {
      if (grant.until <= now || !this.shares.has(grant.id)) {
        this.grants.delete(token);
      }
    }
    for (const [label, removal] of [...this.leftovers]) {
      work.push(this.removal(label, removal));
    }
    await Promise.allSettled(work);
    return result;
  }
  private forget(request: StoredRequest) {
    this.requests.delete(request.id);
    return this.queue(
      this.requestFacts(request.id),
      () => this.unlink(this.requestFacts(request.id)),
    );
  }
  /** Keeps sweeping while the worker runs. */
  watch(everyMs = 30_000) {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.sweep().catch((error) =>
        this.log(`Share sweep failed: ${(error as Error).message}`)
      );
    }, everyMs);
    Deno.unrefTimer(this.timer);
  }
  close() {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
  }
  /** Resolves when every save and removal asked for so far has reached the disk. */
  async settled() {
    while (this.saves.size) await Promise.allSettled([...this.saves.values()]);
  }

  // Counting.
  storedBytes() {
    let total = 0;
    for (const share of this.shares.values()) {
      if (share.state !== "waiting") total += share.size;
    }
    return total;
  }
  private filesOf(requestId: string) {
    return [...this.shares.values()].filter((share) =>
      share.requestId === requestId
    );
  }
  private isOpen(request: StoredRequest, now = this.now()) {
    return !request.closed && request.closesAt > now;
  }
  /** Shares and open requests an account has right now. */
  activeCount(userId: string, now = this.now()) {
    let count = 0;
    for (const share of this.shares.values()) {
      if (share.owner.id === userId && !share.requestId) count++;
    }
    for (const request of this.requests.values()) {
      if (request.owner.id !== userId) continue;
      count += this.isOpen(request, now) ? 1 : this.filesOf(request.id).length;
    }
    return count;
  }
  uploadedToday(userId: string, now = this.now()) {
    return this.ledger.reduce(
      (sum, entry) =>
        entry.userId === userId && now - entry.at < 86_400_000
          ? sum + entry.bytes
          : sum,
      0,
    );
  }
  private admit(owner: Person, now: number) {
    if (this.storedBytes() >= this.limits.maxStoredBytes) {
      throw new ShareError(429, shareText.full, "full");
    }
    const active = this.activeCount(owner.id, now);
    if (active >= this.limits.activePerAccount) {
      throw new ShareError(429, shareText.tooMany(active), "too_many");
    }
  }
  private followUp(value: unknown, now: number): FollowUp | undefined {
    const item = value as Partial<FollowUp> | null;
    return item && validDiscordId(item.applicationId) &&
        typeof item.token === "string" &&
        /^[\x21-\x7e]{20,1024}$/.test(item.token)
      // A minute short of Discord's own limit, so a card is never sent too late.
      ? {
        applicationId: item.applicationId,
        token: item.token,
        until: now + FOLLOW_UP_MS - 60_000,
      }
      : undefined;
  }

  // Creating.
  /** Makes the place a file will be uploaded to, and the ticket that allows it. */
  async createShare(input: {
    owner: Person;
    guildId?: string;
    channelId?: string;
    site: string;
    lifetime?: ShareLifetime;
    once?: boolean;
    followUp?: unknown;
  }): Promise<{ share: StoredShare; ticket: string }> {
    await this.open();
    const now = this.now();
    await this.sweep(now);
    this.admit(input.owner, now);
    const ticket = newShareId() + newShareId();
    const share: StoredShare = {
      version: 1,
      id: newShareId(),
      ticket: await digest(ticket),
      state: "waiting",
      owner: input.owner,
      guildId: input.guildId,
      channelId: input.channelId,
      site: input.site,
      name: "",
      size: 0,
      received: 0,
      nextChunk: 0,
      lifetime:
        lifetimeOf(input.lifetime ?? this.limits.defaultLifetime).seconds,
      // Nothing to pass around in a private chat once the other person has it.
      once: input.once ?? !input.guildId,
      restricted: false,
      createdAt: now,
      startBy: now + this.limits.linkMinutes * 60_000,
      followUp: this.followUp(input.followUp, now),
    };
    this.shares.set(share.id, share);
    this.tickets.set(share.ticket, share.id);
    await this.saveShare(share);
    return { share, ticket };
  }
  async createRequest(input: {
    owner: Person;
    askedOf?: Person;
    note?: unknown;
    guildId?: string;
    channelId?: string;
    site: string;
    lifetime?: ShareLifetime;
    once?: boolean;
    restricted?: boolean;
    followUp?: unknown;
  }): Promise<StoredRequest> {
    await this.open();
    const now = this.now();
    await this.sweep(now);
    this.admit(input.owner, now);
    const restricted = input.restricted ?? true;
    const lifetime =
      lifetimeOf(input.lifetime ?? this.limits.defaultLifetime).seconds;
    const request: StoredRequest = {
      version: 1,
      id: newShareId(),
      owner: input.owner,
      askedOf: input.askedOf,
      note: shareNote(input.note),
      guildId: input.guildId,
      channelId: input.channelId,
      site: input.site,
      lifetime,
      // One person fetches it once; a file for everyone stays until it expires.
      once: input.once ?? restricted,
      restricted,
      maxFiles: this.limits.requestFiles,
      createdAt: now,
      closesAt: now + lifetime * 1000,
      followUp: this.followUp(input.followUp, now),
    };
    this.requests.set(request.id, request);
    await this.saveRequest(request);
    return request;
  }

  // Uploading.
  private async byTicket(ticket: string): Promise<StoredShare | undefined> {
    if (!validTicket(ticket)) return undefined;
    const id = this.tickets.get(await digest(ticket));
    return id ? this.shares.get(id) : undefined;
  }
  /** The upload a ticket stands for, for the account allowed to use it. */
  private async ticketed(ticket: string, userId: string) {
    await this.open();
    await this.sweep();
    const share = await this.byTicket(ticket);
    if (!share) throw new ShareError(410, shareText.linkGone, "link_gone");
    const allowed = share.uploader?.id ?? share.owner.id;
    if (allowed !== userId) {
      throw new ShareError(403, shareText.wrongAccount, "wrong_account");
    }
    return share;
  }
  /** A request that still takes files from this account. Refuses in words otherwise. */
  private openRequest(id: string, userId: string | undefined, now: number) {
    const request = this.requests.get(id);
    if (!request) {
      throw new ShareError(410, shareText.requestGone, "request_gone");
    }
    if (!this.isOpen(request, now)) {
      throw new ShareError(410, shareText.requestClosed, "request_closed");
    }
    if (userId && request.askedOf && request.askedOf.id !== userId) {
      throw new ShareError(403, shareText.requestOther, "request_other");
    }
    if (this.filesOf(id).length >= request.maxFiles) {
      throw new ShareError(409, shareText.requestFull, "request_full");
    }
    return request;
  }
  /** What an upload page is told before a file is chosen. */
  async offer(
    target: { ticket?: string; request?: string },
    userId?: string,
  ): Promise<UploadOffer> {
    await this.open();
    const now = this.now();
    await this.sweep(now);
    const base = {
      maxFileBytes: this.limits.maxFileBytes,
      chunkBytes: SHARE_CHUNK_BYTES,
    };
    if (target.request !== undefined) {
      if (!validShareId(target.request)) {
        throw new ShareError(410, shareText.requestGone, "request_gone");
      }
      // Who is asking is shown before sign-in; whether this account may
      // answer is checked once there is an account.
      const request = this.openRequest(target.request, undefined, now);
      return {
        ...base,
        kind: "request",
        keepSeconds: request.lifetime,
        once: request.once,
        closesAt: request.closesAt,
        requestedBy: request.owner.name,
        note: request.note,
        restricted: request.restricted,
        askedOf: request.askedOf?.name,
        ...(userId
          ? {
            allowed: !request.askedOf || request.askedOf.id === userId,
          }
          : {}),
      };
    }
    if (!userId) throw new ShareError(401, "Sign in first.", "sign_in");
    const share = await this.byTicket(target.ticket ?? "");
    if (!share || share.requestId) {
      throw new ShareError(410, shareText.linkGone, "link_gone");
    }
    if (share.owner.id !== userId) {
      throw new ShareError(403, shareText.wrongAccount, "wrong_account");
    }
    if (share.state === "ready") {
      throw new ShareError(410, shareText.linkUsed, "link_used");
    }
    return {
      ...base,
      kind: "share",
      keepSeconds: share.lifetime,
      once: share.once,
      closesAt: share.startBy,
      allowed: true,
    };
  }
  /**
   * Starts an upload: checks the file against every limit before a byte is
   * sent and sets its size aside. Starting again on the same ticket begins
   * the upload afresh. Returns the ticket the pieces are sent with.
   */
  async startUpload(
    target: { ticket?: string; request?: string },
    user: Person,
    file: { name: unknown; size: unknown },
  ): Promise<{ share: StoredShare; ticket: string }> {
    await this.open();
    const now = this.now();
    await this.sweep(now);
    const size = file.size;
    if (!whole(size) || size < 1) {
      throw new ShareError(400, shareText.empty, "empty");
    }
    if (size > this.limits.maxFileBytes) {
      throw new ShareError(
        413,
        shareText.tooLarge(this.limits.maxFileBytes),
        "too_large",
      );
    }
    let share: StoredShare, ticket: string;
    if (target.request !== undefined) {
      if (!validShareId(target.request)) {
        throw new ShareError(410, shareText.requestGone, "request_gone");
      }
      const request = this.openRequest(target.request, user.id, now);
      ticket = newShareId() + newShareId();
      share = {
        version: 1,
        id: newShareId(),
        ticket: await digest(ticket),
        state: "waiting",
        requestId: request.id,
        owner: request.owner,
        guildId: request.guildId,
        channelId: request.channelId,
        site: request.site,
        name: "",
        size: 0,
        received: 0,
        nextChunk: 0,
        lifetime: request.lifetime,
        once: request.once,
        restricted: request.restricted,
        createdAt: now,
        startBy: now,
      };
    } else {
      ticket = target.ticket ?? "";
      const found = await this.byTicket(ticket);
      if (!found || found.requestId && found.uploader?.id !== user.id) {
        throw new ShareError(410, shareText.linkGone, "link_gone");
      }
      if ((found.uploader?.id ?? found.owner.id) !== user.id) {
        throw new ShareError(403, shareText.wrongAccount, "wrong_account");
      }
      if (found.state === "ready") {
        throw new ShareError(410, shareText.linkUsed, "link_used");
      }
      if (this.writing.has(found.id)) {
        throw new ShareError(409, "This upload is still running.", "busy");
      }
      share = found;
    }
    // What this upload set aside before is given back first.
    const earlier = share.state === "uploading" ? share.size : 0;
    if (this.storedBytes() - earlier + size > this.limits.maxStoredBytes) {
      throw new ShareError(429, shareText.full, "full");
    }
    const spent = this.uploadedToday(user.id, now) -
      this.ledger.filter((entry) => entry.shareId === share.id)
        .reduce((sum, entry) => sum + entry.bytes, 0);
    if (spent + size > this.limits.dailyBytesPerAccount) {
      throw new ShareError(
        429,
        shareText.daily(this.limits.dailyBytesPerAccount),
        "daily",
      );
    }
    this.ledger = this.ledger.filter((entry) => entry.shareId !== share.id);
    this.ledger.push({ shareId: share.id, userId: user.id, at: now, bytes: size });
    Object.assign(share, {
      state: "uploading",
      uploader: user,
      name: shareFileName(file.name),
      size,
      received: 0,
      nextChunk: 0,
      startedAt: now,
      touchedAt: now,
    } satisfies Partial<StoredShare>);
    this.shares.set(share.id, share);
    this.tickets.set(share.ticket, share.id);
    try {
      // An earlier attempt's bytes are not built upon.
      share.upload = await this.keep.begin(share.id, share.upload);
      share.parts = [];
    } catch {
      // Nothing can be received: what was set aside is given back.
      await this.giveUp(share);
      throw unavailable();
    }
    await Promise.all([this.saveShare(share), this.saveLedger()]);
    return { share, ticket };
  }
  /**
   * Stores one piece as it arrives. Pieces come in order; the one just
   * stored may be sent again, which replaces it, so a piece whose answer
   * was lost can be retried.
   */
  async writeChunk(
    ticket: string,
    userId: string,
    index: number,
    body: ReadableStream<Uint8Array> | null,
  ): Promise<{ received: number; next: number; chunks: number }> {
    const share = await this.ticketed(ticket, userId);
    const refuse = async (error: ShareError) => {
      await body?.cancel().catch(() => {});
      return error;
    };
    if (share.state !== "uploading") {
      throw await refuse(
        share.state === "ready"
          ? new ShareError(410, shareText.linkUsed, "link_used")
          : new ShareError(409, "Start the upload first.", "not_started"),
      );
    }
    if (this.writing.has(share.id)) {
      throw await refuse(
        new ShareError(409, "The piece before this one is still arriving.", "busy"),
      );
    }
    if (
      !Number.isInteger(index) ||
      (index !== share.nextChunk && index !== share.nextChunk - 1)
    ) {
      throw await refuse(
        new ShareError(
          409,
          `Piece ${share.nextChunk + 1} is expected next.`,
          "order",
        ),
      );
    }
    const length = chunkLength(share.size, index);
    if (!length || !body) {
      throw await refuse(
        new ShareError(400, "This piece is empty.", "size"),
      );
    }
    this.writing.add(share.id);
    try {
      const tag = await this.keep.writePiece(
        { id: share.id, handle: share.upload, index, length },
        body,
        () => {
          share.touchedAt = this.now();
        },
      );
      if (tag !== undefined) (share.parts ??= [])[index] = tag;
      // Deleted or cancelled while this piece was arriving.
      if (this.shares.get(share.id) !== share) {
        await this.erase(share.id, share.upload);
        throw new ShareError(410, shareText.linkGone, "link_gone");
      }
      share.nextChunk = index + 1;
      share.received = index * SHARE_CHUNK_BYTES + length;
      share.touchedAt = this.now();
      await this.saveShare(share);
      return {
        received: share.received,
        next: share.nextChunk,
        chunks: chunkCount(share.size),
      };
    } catch (error) {
      if (error instanceof ShareError) throw error;
      if (error instanceof PieceError && error.problem === "large") {
        throw new ShareError(413, "This piece is larger than agreed.", "size");
      }
      // The storage did not take it. The piece is whole, so it is worth sending again.
      if (error instanceof S3Error) {
        this.log(`A piece could not be stored: ${error.message}`);
        throw new ShareError(
          503,
          "This piece could not be stored. It is sent again.",
          "retry",
        );
      }
      // The connection dropped part-way: the same piece can be sent again.
      throw new ShareError(
        400,
        "This piece arrived incomplete. Send it again.",
        "size",
      );
    } finally {
      this.writing.delete(share.id);
    }
  }
  /**
   * Turns a fully received upload into a file that can be downloaded.
   * Asking again for a file that is already there answers the same, with
   * `first` false, so a lost answer can be asked for again.
   */
  async finishUpload(
    ticket: string,
    userId: string,
  ): Promise<{ share: StoredShare; first: boolean }> {
    const share = await this.ticketed(ticket, userId);
    if (share.state === "ready") return { share, first: false };
    // Asked twice at once: the second waits for the first and answers the same.
    const underWay = this.finishing.get(share.id);
    if (underWay) {
      await underWay;
      return { share, first: false };
    }
    if (
      share.state !== "uploading" || this.writing.has(share.id) ||
      share.received !== share.size
    ) {
      throw new ShareError(409, "This upload is not finished.", "incomplete");
    }
    let done!: () => void, failed!: (error: unknown) => void;
    const settled = new Promise<void>((resolve, reject) => {
      done = resolve;
      failed = reject;
    });
    settled.catch(() => {});
    this.finishing.set(share.id, settled);
    try {
      const result = await this.complete(share);
      done();
      return result;
    } catch (error) {
      failed(error);
      throw error;
    } finally {
      this.finishing.delete(share.id);
    }
  }
  private async complete(
    share: StoredShare,
  ): Promise<{ share: StoredShare; first: boolean }> {
    const request = share.requestId
      ? this.requests.get(share.requestId)
      : undefined;
    // The person who asked closed the request while the file was on its way.
    if (share.requestId && (!request || request.closed === "owner")) {
      await this.drop(share);
      throw new ShareError(410, shareText.requestClosed, "request_closed");
    }
    let kept: number;
    try {
      kept = await this.keep.finish(share.id, share.upload, share.parts ?? []);
    } catch (error) {
      this.log(`An upload could not be put together: ${(error as Error).message}`);
      throw unavailable();
    }
    if (kept !== share.size) {
      throw new ShareError(409, "This upload is not finished.", "incomplete");
    }
    // Deleted while it was being put together.
    if (this.shares.get(share.id) !== share) {
      await this.erase(share.id);
      throw new ShareError(410, shareText.linkGone, "link_gone");
    }
    delete share.upload;
    delete share.parts;
    const now = this.now();
    Object.assign(share, {
      state: "ready",
      finishedAt: now,
      expiresAt: now + share.lifetime * 1000,
      followUp: share.followUp ?? request?.followUp,
    } satisfies Partial<StoredShare>);
    if (
      request &&
      this.filesOf(request.id).filter((file) => file.state === "ready")
          .length >= request.maxFiles
    ) request.closed = "fulfilled";
    // Saved even when nothing about it changed: storage that removes objects
    // by age counts from the last save, and a request must outlast its files.
    if (request) await this.saveRequest(request);
    await this.saveShare(share);
    return { share, first: true };
  }
  // Telling the person who asked.
  /** Notes which message in the chat is the request's card. Only its owner's bot call counts. */
  async requestPosted(id: string, userId: string, messageId: string) {
    await this.open();
    const request = validShareId(id) ? this.requests.get(id) : undefined;
    if (!request || request.owner.id !== userId) {
      throw new ShareError(410, shareText.requestGone, "request_gone");
    }
    if (!request.channelId) return false;
    request.messageId = messageId;
    await this.saveRequest(request);
    return true;
  }
  /**
   * Counts a file that has just arrived for a request and says how its owner
   * is told: not at all for their own upload, in a message of its own for the
   * first few files, together with others after that.
   */
  async arrival(
    share: StoredShare,
  ): Promise<
    { request: StoredRequest; how: "own" | "single" | "grouped" } | undefined
  > {
    const request = share.requestId
      ? this.requests.get(share.requestId)
      : undefined;
    if (!request) return undefined;
    if (share.uploader?.id === request.owner.id) return { request, how: "own" };
    const single = (request.told ?? 0) < REQUEST_NOTICES;
    if (single) request.told = (request.told ?? 0) + 1;
    else {
      request.untold = (request.untold ?? 0) + 1;
      request.untoldAt = this.now();
    }
    await this.saveRequest(request);
    return { request, how: single ? "single" : "grouped" };
  }
  /** Notes whether a notice reached the person who asked. */
  async told(request: StoredRequest, reached: boolean) {
    if (this.requests.get(request.id) !== request) return;
    request.reached = reached;
    await this.saveRequest(request);
  }
  /**
   * Requests with files still to be told about together, once no more have
   * come for a while or the request takes no more. Each is handed out once.
   */
  async dueGroups(now = this.now()) {
    await this.open();
    const due: { request: StoredRequest; count: number }[] = [];
    for (const request of this.requests.values()) {
      if (
        !request.untold ||
        (this.isOpen(request, now) &&
          now - (request.untoldAt ?? 0) < NOTICE_QUIET_MS)
      ) continue;
      due.push({ request, count: request.untold });
      delete request.untold;
      delete request.untoldAt;
      await this.saveRequest(request);
    }
    return due;
  }
  /** A request as its card in the chat shows it. */
  cardState(request: StoredRequest, now = this.now()): RequestCardState {
    const files = this.filesOf(request.id).filter((file) =>
      file.state === "ready"
    );
    return {
      id: request.id,
      ownerId: request.owner.id,
      askedOfId: request.askedOf?.id,
      note: request.note,
      maxFileBytes: this.limits.maxFileBytes,
      closesAt: request.closesAt,
      restricted: request.restricted,
      received: files.length,
      maxFiles: request.maxFiles,
      closed: !this.isOpen(request, now),
      fileId: files.length === 1 ? files[0]!.id : undefined,
    };
  }
  /** What a notice says about the request a file answers. */
  noticeRequest(request: StoredRequest): NoticeRequest {
    return {
      id: request.id,
      ownerId: request.owner.id,
      note: request.note,
      createdAt: request.createdAt,
      messageUrl: request.channelId && request.messageId
        ? messageLink({
          guildId: request.guildId,
          channelId: request.channelId,
          messageId: request.messageId,
        })
        : undefined,
    };
  }
  /** Notes whether the card reached the chat. The reply token is not kept after that. */
  async announced(share: StoredShare, posted: boolean) {
    if (this.shares.get(share.id) !== share) return;
    share.announced = posted;
    delete share.followUp;
    await this.saveShare(share);
  }
  /** Gives an upload up. Whatever arrived is deleted. */
  async cancelUpload(ticket: string, userId: string): Promise<boolean> {
    const share = await this.ticketed(ticket, userId);
    // A finished file is deleted on its own page, never through its upload link.
    if (share.state === "ready") {
      throw new ShareError(410, shareText.linkUsed, "link_used");
    }
    await this.giveUp(share);
    return true;
  }
  /** Ends an unfinished upload and deletes what arrived. */
  private async giveUp(share: StoredShare) {
    // A shared ticket goes back to waiting, so the link can be used again.
    if (!share.requestId && share.state === "uploading") {
      this.refund(share.id);
      const upload = share.upload;
      Object.assign(share, {
        state: "waiting",
        name: "",
        size: 0,
        received: 0,
        nextChunk: 0,
      } satisfies Partial<StoredShare>);
      delete share.uploader;
      delete share.upload;
      delete share.parts;
      await this.queue(
        this.shareFacts(share.id),
        () => this.eraseBytes(share.id, upload),
      );
      await Promise.all([this.saveShare(share), this.saveLedger()]);
      return;
    }
    await this.drop(share);
  }
  private refund(shareId: string) {
    const before = this.ledger.length;
    this.ledger = this.ledger.filter((entry) => entry.shareId !== shareId);
    return this.ledger.length !== before;
  }
  /** Forgets a share and deletes its bytes. An unfinished upload does not count against the day. */
  private async drop(share: StoredShare) {
    if (this.shares.get(share.id) !== share) return;
    this.shares.delete(share.id);
    if (share.ticket) this.tickets.delete(share.ticket);
    this.delivered.delete(share.id);
    this.reported.delete(share.id);
    const refunded = share.state !== "ready" && this.refund(share.id);
    await Promise.all([
      this.erase(share.id, share.upload),
      refunded ? this.saveLedger() : undefined,
    ]);
  }

  // Reading.
  /** A file that can be downloaded right now. */
  private async ready(id: string): Promise<StoredShare> {
    await this.open();
    const now = this.now();
    const share = validShareId(id) ? this.shares.get(id) : undefined;
    if (!share || share.state !== "ready") throw gone();
    if (share.expiresAt! <= now) {
      await this.drop(share);
      throw gone();
    }
    return share;
  }
  private view(share: StoredShare, viewerId?: string): ShareFile {
    const request = share.requestId
      ? this.requests.get(share.requestId)
      : undefined;
    const mine = Boolean(viewerId) &&
      (viewerId === share.owner.id || viewerId === share.uploader?.id);
    return {
      id: share.id,
      name: share.name,
      size: share.size,
      from: share.uploader?.name ?? share.owner.name,
      ...(request ? { requestedBy: request.owner.name } : {}),
      expiresAt: share.expiresAt!,
      once: share.once,
      restricted: share.restricted,
      mine,
      allowed: !share.restricted || viewerId === share.owner.id,
    };
  }
  async file(id: string, viewerId?: string): Promise<ShareFile> {
    return this.view(await this.ready(id), viewerId);
  }
  async stored(id: string): Promise<StoredShare> {
    return await this.ready(id);
  }
  /**
   * A short-lived pass for one restricted file, for the person who asked for
   * it. A download started by the browser cannot carry a sign-in, so it
   * carries this instead.
   */
  async grant(id: string, userId: string): Promise<string> {
    const share = await this.ready(id);
    if (share.restricted && share.owner.id !== userId) {
      throw new ShareError(403, shareText.ownerOnly, "owner_only");
    }
    const token = newShareId() + newShareId();
    // Long enough to resume a slow download, never past the file itself.
    this.grants.set(token, {
      id,
      until: Math.min(share.expiresAt!, this.now() + 12 * 3_600_000),
    });
    return token;
  }
  /**
   * Opens a stored file for reading from `start` to `end`, both included.
   * The file is deleted after its first complete download when it was shared
   * that way: complete means every byte was handed over, in one go or in
   * resumed parts. A download that is cancelled does not count.
   */
  async read(
    id: string,
    range: { start: number; end: number } | undefined,
    grant?: string,
  ): Promise<{
    share: StoredShare;
    start: number;
    end: number;
    body: ReadableStream<Uint8Array>;
  }> {
    const share = await this.ready(id);
    if (share.restricted) {
      const pass = grant ? this.grants.get(grant) : undefined;
      if (!pass || pass.id !== id || pass.until <= this.now()) {
        throw new ShareError(403, shareText.ownerOnly, "owner_only");
      }
    }
    const start = range?.start ?? 0, end = range?.end ?? share.size - 1;
    let kept: number | undefined;
    try {
      kept = await this.keep.size(id);
    } catch (error) {
      this.log(`A file could not be looked up: ${(error as Error).message}`);
      throw unavailable();
    }
    if (kept === undefined) {
      // Removed behind the store's back.
      await this.drop(share);
      throw gone();
    }
    // Opened when the first byte is asked for, so an answer nobody reads
    // holds nothing open.
    let source: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let position = start, last = 0, closed = false;
    const finish = (complete: boolean) => {
      if (closed) return;
      closed = true;
      void source?.cancel().catch(() => {});
      // A cancelled download is never counted through its last piece, which
      // may not have left this machine.
      const through = complete ? position : position - last;
      if (through > start) void this.handedOver(share, start, through);
    };
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (position > end) {
          finish(true);
          controller.close();
          return;
        }
        let part: Uint8Array | undefined;
        try {
          if (!source) {
            const opened = (await this.keep.read(id, start, end)).getReader();
            // Cancelled while it was being opened.
            if (closed) return void opened.cancel().catch(() => {});
            source = opened;
          }
          // An empty piece says nothing; the next one is asked for.
          while (!part?.length) {
            const next = await source.read();
            if (next.done) break;
            part = next.value;
          }
        } catch (error) {
          finish(false);
          controller.error(error);
          return;
        }
        if (closed) return;
        if (!part?.length) {
          finish(false);
          controller.error(new Error("The file ended early."));
          return;
        }
        // A place may hand over more than was asked for. It stops here.
        if (position + part.length > end + 1) {
          part = part.subarray(0, end + 1 - position);
        }
        position += part.length;
        last = part.length;
        controller.enqueue(part);
      },
      cancel: () => finish(false),
      // Nothing is read ahead: a byte counts as handed over only once it was asked for.
    }, { highWaterMark: 0 });
    return { share, start, end, body };
  }
  /** Notes which bytes were handed over, and deletes a one-download file once all were. */
  private async handedOver(share: StoredShare, from: number, to: number) {
    if (!share.once || this.shares.get(share.id) !== share) return;
    const ranges = [...(this.delivered.get(share.id) ?? []), [from, to]]
      .sort((a, b) => a[0]! - b[0]!) as [number, number][];
    const merged: [number, number][] = [];
    for (const range of ranges) {
      const previous = merged.at(-1);
      if (previous && range[0] <= previous[1]) {
        previous[1] = Math.max(previous[1], range[1]);
      } else merged.push([...range]);
    }
    this.delivered.set(share.id, merged.slice(0, 64));
    if (merged[0]![0] === 0 && merged[0]![1] >= share.size) {
      await this.drop(share);
    }
  }

  // Deleting, closing and reporting.
  /** Deletes a file early. Only whoever it belongs to, or whoever uploaded it, may. */
  async remove(id: string, userId: string): Promise<boolean> {
    await this.open();
    const share = validShareId(id) ? this.shares.get(id) : undefined;
    if (!share) return false;
    if (share.owner.id !== userId && share.uploader?.id !== userId) {
      throw new ShareError(403, shareText.notYours, "not_yours");
    }
    await this.drop(share);
    return true;
  }
  /** The operator's removal of a file, or of a request and its files, at once. */
  async takeDown(id: string): Promise<"file" | "request" | undefined> {
    await this.open();
    if (!validShareId(id)) return undefined;
    const share = this.shares.get(id);
    if (share) {
      await this.drop(share);
      return "file";
    }
    const request = this.requests.get(id);
    if (!request) return undefined;
    await Promise.all(this.filesOf(id).map((file) => this.drop(file)));
    await this.forget(request);
    return "request";
  }
  async request(id: string, userId: string): Promise<RequestView> {
    await this.open();
    const now = this.now();
    await this.sweep(now);
    const request = validShareId(id) ? this.requests.get(id) : undefined;
    // Someone else's request looks the same as none at all.
    if (!request || request.owner.id !== userId) {
      throw new ShareError(410, shareText.requestGone, "request_gone");
    }
    return {
      id: request.id,
      note: request.note,
      askedOf: request.askedOf?.name,
      open: this.isOpen(request, now),
      closesAt: request.closesAt,
      restricted: request.restricted,
      once: request.once,
      files: this.filesOf(id).filter((file) => file.state === "ready")
        .sort((a, b) => a.finishedAt! - b.finishedAt!)
        .map((file) => this.view(file, userId)),
    };
  }
  /** Stops a request taking files. Uploads still on their way to it are deleted. */
  async closeRequest(id: string, userId: string): Promise<boolean> {
    await this.open();
    const request = validShareId(id) ? this.requests.get(id) : undefined;
    if (!request || request.owner.id !== userId) {
      throw new ShareError(410, shareText.requestGone, "request_gone");
    }
    if (request.closed) return false;
    request.closed = "owner";
    delete request.followUp;
    await Promise.all(
      this.filesOf(id).filter((file) => file.state !== "ready")
        .map((file) => this.drop(file)),
    );
    await this.saveRequest(request);
    return true;
  }
  /**
   * Keeps a report where the operator can read it. One per person and file,
   * and a file takes only so many, so the record cannot be flooded.
   */
  async report(
    id: string,
    input: { reason: unknown; detail?: unknown; reporterId?: string; from?: string },
  ): Promise<StoredReport> {
    const share = await this.ready(id);
    if (!isReportReason(input.reason)) {
      throw new ShareError(400, "Choose a reason.", "reason");
    }
    const who = input.reporterId ?? `from:${input.from ?? "unknown"}`;
    const seen = this.reported.get(id) ?? new Set<string>();
    if (seen.has(who)) {
      throw new ShareError(409, "You already reported this file.", "reported");
    }
    let room = false;
    try {
      room = await this.keep.reportRoom();
    } catch { /* Refused below. */ }
    if (seen.size >= 20 || !room) {
      throw new ShareError(
        429,
        "This file was already reported. It will be looked at.",
        "reported",
      );
    }
    seen.add(who);
    this.reported.set(id, seen);
    const report: StoredReport = {
      at: new Date(this.now()).toISOString(),
      shareId: id,
      reason: input.reason,
      detail: shareNote(input.detail).slice(0, SHARE_REPORT_DETAIL_LENGTH),
      reporterId: input.reporterId,
      ownerId: share.owner.id,
      uploaderId: share.uploader?.id,
      guildId: share.guildId,
      size: share.size,
    };
    await this.queue(
      "reports",
      () => this.keep.addReport(JSON.stringify(report)),
    );
    return report;
  }
  /** Everything stored, for the operator. No tickets and no reply tokens. */
  async overview() {
    await this.open();
    await this.sweep();
    const plain = <T extends { followUp?: unknown }>(item: T) => {
      const { followUp: _followUp, ...rest } = item;
      return rest;
    };
    let reports: StoredReport[] = [];
    try {
      reports = (await this.keep.reports(200)).map((line) => JSON.parse(line));
    } catch { /* No reports yet. */ }
    return {
      storedBytes: this.storedBytes(),
      limits: this.limits,
      files: [...this.shares.values()].map((share) => {
        const { ticket: _ticket, upload: _upload, parts: _parts, ...rest } =
          plain(share);
        return rest;
      }),
      requests: [...this.requests.values()].map(plain),
      reports,
    };
  }
}

let store: ShareStore | undefined;
/**
 * The worker's one store, made on first use: in the bucket the SHARE_S3_
 * variables name, or else in SHARE_DIR, with the SHARE_ limits.
 */
export function shareStore(): ShareStore {
  if (!store) {
    store = new ShareStore(
      shareKeep(),
      shareLimits((name) => Deno.env.get(name)),
    );
  }
  return store;
}
