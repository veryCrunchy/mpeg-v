/**
 * Where shared files and the facts about them are kept. There are two places:
 * a bucket in object storage, which is what a deployment uses, and a
 * directory on this machine, for tests and for a set-up without storage.
 * The store above decides what is kept and for how long; this only keeps it.
 */
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { newShareId, SHARE_CHUNK_BYTES } from "../web/utils/core/share.ts";
import { S3, type S3Config, s3Config, S3Error } from "./s3.ts";

/** A piece that was not what it should be. The store turns it into words for the person. */
export class PieceError extends Error {
  constructor(readonly problem: "large" | "short") {
    super(problem);
  }
}

/** What is in a place, read once when the worker starts. */
export interface KeepListing {
  /** Names of the small documents: facts about files and requests, and the day's count. */
  documents: string[];
  /** Bytes present for each file id. */
  files: Map<string, number>;
  /** Uploads in parts that were started and not finished, by file id. */
  uploads: Map<string, Set<string>>;
  /** Leftovers of saves that were cut short. */
  stray: string[];
}

export interface ShareKeep {
  /** In words, for the log: "the directory …" or "the bucket …". */
  readonly place: string;
  /** Makes sure the place is there and can be used. */
  prepare(): Promise<void>;
  list(): Promise<KeepListing>;

  /** A document's text, or nothing when it is not there. */
  readText(name: string): Promise<string | undefined>;
  /** Replaces a document whole. Never leaves half of one behind. */
  writeText(name: string, text: string): Promise<void>;
  /** Removes a document or a leftover. Throws when that did not work, so it can be tried again. */
  remove(name: string): Promise<void>;

  /**
   * Gets ready to receive a file's pieces from the start. `earlier` is the
   * handle of an upload this replaces. Returns the handle the pieces are
   * written with, when the place has such a thing.
   */
  begin(id: string, earlier?: string): Promise<string | undefined>;
  /**
   * Stores one piece of exactly `length` bytes and returns what names it
   * when the file is put together, if anything. Throws PieceError for a
   * piece of another length. `touched` is called as bytes arrive.
   */
  writePiece(
    piece: { id: string; handle?: string; index: number; length: number },
    body: ReadableStream<Uint8Array>,
    touched: () => void,
  ): Promise<string | undefined>;
  /** Puts the pieces together and returns the size of the file as it is now kept. */
  finish(id: string, handle: string | undefined, tags: string[]): Promise<number>;
  /** The size of a finished file, or nothing when it is not there. */
  size(id: string): Promise<number | undefined>;
  /** Bytes `start` to `end` of a finished file, both counted. May hand over more; the reader stops. */
  read(id: string, start: number, end: number): Promise<ReadableStream<Uint8Array>>;
  /** Deletes a file's bytes, finished or not. Throws when that did not work. */
  erase(id: string, handle?: string): Promise<void>;
  /** Gives up an unfinished upload nothing refers to any more. */
  abandon(id: string, handle: string): Promise<void>;

  /** Whether one more report can be stored. */
  reportRoom(): Promise<boolean>;
  addReport(text: string): Promise<void>;
  /** The newest reports, oldest of them first. */
  reports(limit: number): Promise<string[]>;
}

const idPattern = "[a-z2-7]{26}";

/**
 * A directory on this machine: the bytes as `<id>.bin`, the documents by
 * their own names. One worker per directory.
 */
export class DiskKeep implements ShareKeep {
  constructor(readonly directory: string) {}
  get place() {
    return `the directory ${this.directory}`;
  }
  private path = (name: string) => join(this.directory, name);
  private bin = (id: string) => this.path(`${id}.bin`);

  async prepare() {
    await Deno.mkdir(this.directory, { recursive: true, mode: 0o700 });
  }
  async list(): Promise<KeepListing> {
    const listing: KeepListing = {
      documents: [],
      files: new Map(),
      uploads: new Map(),
      stray: [],
    };
    // Only names this store gives out are ever touched. Anything else in
    // the directory is somebody else's and is left alone.
    for await (const entry of Deno.readDir(this.directory)) {
      if (!entry.isFile) continue;
      const bin = entry.name.match(new RegExp(`^(${idPattern})\\.bin$`))?.[1];
      if (bin) {
        listing.files.set(bin, (await Deno.stat(this.path(entry.name))).size);
      } else if (new RegExp(`^\\..+\\.${idPattern}\\.tmp$`).test(entry.name)) {
        listing.stray.push(entry.name);
      } else if (
        new RegExp(`^(request-)?${idPattern}\\.json$`).test(entry.name) ||
        entry.name === "ledger.json"
      ) listing.documents.push(entry.name);
    }
    return listing;
  }
  async readText(name: string) {
    try {
      return await Deno.readTextFile(this.path(name));
    } catch (error) {
      if (error instanceof Deno.errors.NotFound) return;
      throw error;
    }
  }
  async writeText(name: string, text: string) {
    const temporary = this.path(`.${name}.${newShareId()}.tmp`);
    await Deno.writeTextFile(temporary, text, { mode: 0o600 });
    await Deno.rename(temporary, this.path(name));
  }
  async remove(name: string) {
    try {
      await Deno.remove(this.path(name));
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
  }
  async begin(id: string) {
    // An earlier attempt's bytes are not built upon.
    await Deno.writeFile(this.bin(id), new Uint8Array(), { mode: 0o600 });
    return undefined;
  }
  async writePiece(
    piece: { id: string; index: number; length: number },
    body: ReadableStream<Uint8Array>,
    touched: () => void,
  ) {
    const file = await Deno.open(this.bin(piece.id), {
      write: true,
      create: true,
    });
    let written = 0;
    try {
      await file.seek(piece.index * SHARE_CHUNK_BYTES, Deno.SeekMode.Start);
      for await (const part of body) {
        written += part.length;
        if (written > piece.length) throw new PieceError("large");
        for (let at = 0; at < part.length;) {
          at += await file.write(part.subarray(at));
        }
        touched();
      }
      if (written !== piece.length) throw new PieceError("short");
      await file.syncData();
    } finally {
      file.close();
    }
    return undefined;
  }
  async finish(id: string) {
    return (await this.size(id)) ?? -1;
  }
  async size(id: string) {
    try {
      return (await Deno.stat(this.bin(id))).size;
    } catch {
      return;
    }
  }
  async read(id: string, start: number) {
    const file = await Deno.open(this.bin(id), { read: true });
    try {
      await file.seek(start, Deno.SeekMode.Start);
    } catch (error) {
      file.close();
      throw error;
    }
    // Closes the file when it is read to its end or cancelled.
    return file.readable;
  }
  erase(id: string) {
    return this.remove(`${id}.bin`);
  }
  async abandon() {}

  async reportRoom() {
    try {
      return (await Deno.stat(this.path("reports.jsonl"))).size <=
        4 * 1024 * 1024;
    } catch {
      return true;
    }
  }
  async addReport(text: string) {
    await Deno.writeTextFile(this.path("reports.jsonl"), `${text}\n`, {
      append: true,
      mode: 0o600,
    });
  }
  async reports(limit: number) {
    return ((await this.readText("reports.jsonl")) ?? "").split("\n")
      .filter(Boolean).slice(-limit);
  }
}

/** Pieces held in memory at once on their way to the bucket. Others wait their turn. */
export const PIECES_IN_MEMORY = 4;
/** Reports kept in a bucket before new ones are turned away. */
const BUCKET_REPORTS = 5000;

/**
 * A bucket in S3-compatible object storage. Nothing touches this machine's
 * disk: a file's pieces become the parts of one upload in parts, its bytes
 * are read back by range, and the documents are small objects beside it.
 *
 *   files/<id>            a file's bytes
 *   facts/<name>          the documents
 *   reports/<time>-<id>   one report each
 *
 * One worker per bucket.
 */
export class BucketKeep implements ShareKeep {
  private waiting: (() => void)[] = [];
  private held = 0;
  constructor(readonly s3: S3) {}
  get place() {
    return `the bucket ${this.s3.config.bucket} at ${this.s3.config.endpoint}`;
  }
  private file = (id: string) => `files/${id}`;
  private fact = (name: string) => `facts/${name}`;

  async prepare() {
    // Fails here, at start, when the bucket or the keys are wrong.
    await this.s3.size(this.fact("ledger.json"));
  }
  async list(): Promise<KeepListing> {
    const listing: KeepListing = {
      documents: [],
      files: new Map(),
      uploads: new Map(),
      stray: [],
    };
    const [facts, files, uploads] = await Promise.all([
      this.s3.list("facts/"),
      this.s3.list("files/"),
      this.s3.uploads("files/"),
    ]);
    for (const { key } of facts) {
      const name = key.slice("facts/".length);
      if (
        new RegExp(`^(request-)?${idPattern}\\.json$`).test(name) ||
        name === "ledger.json"
      ) listing.documents.push(name);
    }
    const id = new RegExp(`^files/(${idPattern})$`);
    for (const { key, size } of files) {
      const found = key.match(id)?.[1];
      if (found) listing.files.set(found, size);
    }
    for (const { key, uploadId } of uploads) {
      const found = key.match(id)?.[1];
      if (!found) continue;
      const known = listing.uploads.get(found) ?? new Set<string>();
      known.add(uploadId);
      listing.uploads.set(found, known);
    }
    return listing;
  }
  readText(name: string) {
    return this.s3.text(this.fact(name));
  }
  writeText(name: string, text: string) {
    return this.s3.put(this.fact(name), text, "application/json");
  }
  remove(name: string) {
    return this.s3.remove(this.fact(name));
  }
  async begin(id: string, earlier?: string) {
    if (earlier) await this.s3.abortUpload(this.file(id), earlier);
    return await this.s3.startUpload(this.file(id));
  }
  /** Waits for room to hold one more piece in memory. */
  private async room(): Promise<() => void> {
    if (this.held >= PIECES_IN_MEMORY) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.held++;
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const next = this.waiting.shift();
      // The place passes straight to whoever waited longest.
      if (next) next();
      else this.held--;
    };
  }
  async writePiece(
    piece: { id: string; handle?: string; index: number; length: number },
    body: ReadableStream<Uint8Array>,
    touched: () => void,
  ) {
    if (!piece.handle) throw new Error("This upload was never started.");
    const free = await this.room();
    try {
      // A part must be sent with its length, so the piece is held whole for
      // a moment: one piece, never the file.
      const bytes = new Uint8Array(piece.length);
      let filled = 0;
      for await (const part of body) {
        if (filled + part.length > piece.length) throw new PieceError("large");
        bytes.set(part, filled);
        filled += part.length;
        touched();
      }
      if (filled !== piece.length) throw new PieceError("short");
      const tag = await this.s3.uploadPart(
        this.file(piece.id),
        piece.handle,
        piece.index + 1,
        bytes,
      );
      touched();
      return tag;
    } finally {
      free();
    }
  }
  async finish(id: string, handle: string | undefined, tags: string[]) {
    if (!handle) return -1;
    try {
      await this.s3.finishUpload(this.file(id), handle, tags);
    } catch (error) {
      // Finished before, with the answer lost on the way: the file is there.
      if (!(error instanceof S3Error) || error.code !== "NoSuchUpload") {
        throw error;
      }
    }
    return (await this.size(id)) ?? -1;
  }
  size(id: string) {
    return this.s3.size(this.file(id));
  }
  read(id: string, start: number, end: number) {
    return this.s3.range(this.file(id), start, end);
  }
  async erase(id: string, handle?: string) {
    if (handle) await this.s3.abortUpload(this.file(id), handle);
    await this.s3.remove(this.file(id));
  }
  abandon(id: string, handle: string) {
    return this.s3.abortUpload(this.file(id), handle);
  }

  async reportRoom() {
    return (await this.s3.list("reports/")).length < BUCKET_REPORTS;
  }
  addReport(text: string) {
    // Named by time, so a listing is in order.
    const name = `${String(Date.now()).padStart(15, "0")}-${
      newShareId().slice(0, 8)
    }`;
    return this.s3.put(`reports/${name}.json`, text, "application/json");
  }
  async reports(limit: number) {
    const keys = (await this.s3.list("reports/")).map((object) => object.key)
      .sort().slice(-limit);
    const texts = await Promise.all(keys.map((key) => this.s3.text(key)));
    return texts.filter((text): text is string => Boolean(text));
  }
}

/** The directory used when no other is named and no bucket is set up. */
export function shareDirectory(env = Deno.env.get("SHARE_DIR")) {
  return env?.trim() ||
    fileURLToPath(new URL(".data/shares", import.meta.url));
}
/**
 * The place this worker keeps shared files: the bucket the SHARE_S3_
 * variables name, or the directory in SHARE_DIR when they are not set.
 */
export function shareKeep(
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
  storage: (config: S3Config) => S3 = (config) => new S3(config),
): ShareKeep {
  const bucket = s3Config(env);
  return bucket
    ? new BucketKeep(storage(bucket))
    : new DiskKeep(shareDirectory(env("SHARE_DIR")));
}
