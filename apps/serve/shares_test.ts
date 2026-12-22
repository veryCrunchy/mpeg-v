import { strict as assert } from "node:assert";
import { join } from "node:path";
import type { JobRecord } from "./metrics.ts";
import type { SettingsStore } from "./settingsStore.ts";
import { ShareStore } from "./shareStore.ts";
import {
  arrivalGroupNotice,
  arrivalNotice,
  chunkCount,
  chunkLength,
  NOTICE_QUIET_MS,
  REQUEST_NOTICES,
  requestCardBody,
  SHARE_CHUNK_BYTES,
  shareDefaults,
  shareFileName,
  type ShareLimits,
  shareLimits,
  shareText,
} from "../web/utils/core/share.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-share-token");
const {
  byteRange,
  contentDisposition,
  handleShares,
  shareNotices,
  startShares,
} = await import("./shares.ts");
const { handleRequest } = await import("./main.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const SITE = "https://mpeg-v.example";
const ada = { id: "100", name: "Ada" }, ben = { id: "555", name: "Ben" };
const eve = { id: "666", name: "Eve" };
const MINUTE = 60_000, HOUR = 60 * MINUTE;

interface World {
  dir: string;
  store: ShareStore;
  /** Moves the clock forward. */
  wait(milliseconds: number): void;
  blocked: string[];
  records: JobRecord[];
  /** What was posted to Discord, newest last. */
  posts: { url: string; method: string; auth: string | null; body: any }[];
  /** What Discord answers with. Throwing stands for Discord being out of reach. */
  discord: (url: string, method: string) => Response;
  /** The bot's token, when the worker has been given one. */
  botToken?: string;
  logs: string[];
  call(method: string, path: string, body?: unknown): Promise<Response>;
  /** The timer's turn: tells about files that are told about together. */
  notices(): Promise<void>;
  /** A second store over the same directory, as after a restart. */
  restart(): ShareStore;
}
/** A store in a directory of its own, with the routes around it and nothing real behind them. */
async function world(
  work: (world: World) => Promise<void>,
  limits: Partial<ShareLimits> = {},
) {
  const dir = await Deno.makeTempDir({ prefix: "mpegv-shares-" });
  let now = Date.UTC(2026, 11, 22, 12);
  const all = { ...shareDefaults, ...limits };
  const stores: ShareStore[] = [];
  const make = () => {
    const store = new ShareStore(dir, all, () => now, () => {});
    stores.push(store);
    return store;
  };
  const deps: Parameters<typeof handleShares>[1] = {
    store: () => state.store,
    authorized: () => true,
    getBlocks: () =>
      ({
        getBlock: (_scope: string, id: string) =>
          Promise.resolve(state.blocked.includes(id) ? { id } : undefined),
      }) as unknown as SettingsStore,
    record: (job) => state.records.push(job),
    fetcher: ((url: string, init: RequestInit) => {
      const method = init.method ?? "GET";
      state.posts.push({
        url: String(url),
        method,
        auth: new Headers(init.headers).get("Authorization"),
        body: JSON.parse(String(init.body)),
      });
      try {
        return Promise.resolve(state.discord(String(url), method));
      } catch (error) {
        return Promise.reject(error);
      }
    }) as typeof fetch,
    botToken: () => state.botToken,
    log: (message) => state.logs.push(message),
  };
  const state: World = {
    dir,
    store: make(),
    wait: (milliseconds) => now += milliseconds,
    blocked: [],
    records: [],
    posts: [],
    discord: () => Response.json({ id: "1", flags: 1 << 15 }),
    logs: [],
    restart: make,
    notices: () => shareNotices(deps),
    call: (method, path, body) =>
      handleShares(
        new Request(`http://worker.example${path}`, {
          method,
          ...(body === undefined
            ? {}
            : body instanceof Uint8Array || body instanceof ReadableStream
            ? { body: body as BodyInit }
            : {
              body: JSON.stringify(body),
              headers: { "Content-Type": "application/json" },
            }),
        }),
        deps,
      ),
  };
  try {
    await work(state);
  } finally {
    for (const store of stores) {
      await store.settled();
      store.close();
    }
    await Deno.remove(dir, { recursive: true });
  }
}
const followUp = { applicationId: "900", token: "synthetic-interaction-token" };
const answer = async (response: Response) => ({
  status: response.status,
  body: await response.json(),
});
/** Runs /share for a person and returns the ticket and the id of the file to be. */
async function share(w: World, body: Record<string, unknown> = {}) {
  const made = await answer(
    await w.call("POST", "/shares", {
      owner: ada,
      guildId: "200",
      channelId: "300",
      site: SITE,
      followUp,
      ...body,
    }),
  );
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return made.body as { id: string; ticket: string; once: boolean };
}
async function request(w: World, body: Record<string, unknown> = {}) {
  const made = await answer(
    await w.call("POST", "/shares/requests", {
      owner: ada,
      guildId: "200",
      channelId: "300",
      site: SITE,
      note: "the minutes from Tuesday",
      followUp,
      ...body,
    }),
  );
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return made.body as { id: string; closesAt: number };
}
const bytes = (length: number, seed = 7) =>
  Uint8Array.from({ length }, (_, index) => (index * 31 + seed) % 251);
/** Sends a whole file through the routes, piece by piece, and finishes it. */
async function upload(
  w: World,
  target: { ticket?: string; request?: string },
  user: { id: string; name: string },
  data: Uint8Array,
  name = "notes.txt",
) {
  const started = await answer(
    await w.call("POST", "/shares/uploads", {
      ...target,
      user,
      name,
      size: data.length,
    }),
  );
  if (started.status !== 200) return started;
  const ticket = started.body.upload as string;
  for (let index = 0; index < started.body.chunks; index++) {
    const from = index * SHARE_CHUNK_BYTES;
    const sent = await answer(
      await w.call(
        "PUT",
        `/shares/uploads/${ticket}/${index}?userId=${user.id}`,
        data.slice(from, from + SHARE_CHUNK_BYTES),
      ),
    );
    if (sent.status !== 200) return sent;
  }
  return answer(
    await w.call("POST", `/shares/uploads/${ticket}/finish`, {
      userId: user.id,
    }),
  );
}
const onDisk = async (dir: string) =>
  (await Array.fromAsync(Deno.readDir(dir))).map((entry) => entry.name).sort();
const download = (w: World, id: string, headers: Record<string, string> = {}, query = "") =>
  handleShares(
    new Request(`http://worker.example/shares/files/${id}/content${query}`, {
      headers,
    }),
    { store: () => w.store, authorized: () => true },
  );

Deno.test("every limit has a named default, and the environment can change each one", () => {
  assert.deepEqual(shareLimits(), { ...shareDefaults });
  assert.equal(shareDefaults.maxFileBytes, 2 * 1024 ** 3);
  assert.equal(shareDefaults.maxStoredBytes, 20 * 1024 ** 3);
  assert.equal(shareDefaults.defaultLifetime, "24h");
  assert.equal(shareDefaults.activePerAccount, 3);
  assert.equal(shareDefaults.requestFiles, 1);
  const env: Record<string, string> = {
    SHARE_MAX_FILE_BYTES: "500MiB",
    SHARE_MAX_STORED_BYTES: "5GiB",
    SHARE_DEFAULT_LIFETIME: "7d",
    SHARE_ACTIVE_PER_ACCOUNT: "10",
    SHARE_DAILY_BYTES_PER_ACCOUNT: "1073741824",
    SHARE_REQUEST_FILES: "4",
    SHARE_LINK_MINUTES: "5",
    SHARE_STALLED_MINUTES: "2",
    SHARE_UPLOAD_HOURS: "1",
  };
  assert.deepEqual(shareLimits((name) => env[name]), {
    maxFileBytes: 500 * 1024 ** 2,
    maxStoredBytes: 5 * 1024 ** 3,
    defaultLifetime: "7d",
    activePerAccount: 10,
    dailyBytesPerAccount: 1024 ** 3,
    requestFiles: 4,
    linkMinutes: 5,
    stalledMinutes: 2,
    uploadHours: 1,
  });
  // A value that cannot be used is named, not silently replaced.
  for (
    const [name, value] of [
      ["SHARE_MAX_FILE_BYTES", "lots"],
      ["SHARE_DEFAULT_LIFETIME", "forever"],
      ["SHARE_ACTIVE_PER_ACCOUNT", "0"],
      ["SHARE_MAX_FILE_BYTES", "50GiB"],
    ]
  ) {
    assert.throws(
      () => shareLimits((key) => key === name ? value : undefined),
      new RegExp(name),
    );
  }
});

Deno.test("a mistyped limit stops the worker at start", async () => {
  const before = Deno.env.get("SHARE_MAX_FILE_BYTES");
  Deno.env.set("SHARE_MAX_FILE_BYTES", "big");
  const codes: number[] = [], errors: string[] = [];
  const error = console.error;
  console.error = (message: string) => errors.push(message);
  try {
    await startShares((code) => codes.push(code));
  } finally {
    console.error = error;
    if (before === undefined) Deno.env.delete("SHARE_MAX_FILE_BYTES");
    else Deno.env.set("SHARE_MAX_FILE_BYTES", before);
  }
  assert.deepEqual(codes, [1]);
  assert.match(errors[0]!, /SHARE_MAX_FILE_BYTES/);
});

Deno.test("the share routes need the service token", async () => {
  for (
    const [method, path] of [
      ["POST", "/shares"],
      ["GET", "/shares/files/aaaaaaaaaaaaaaaaaaaaaaaaaa"],
      ["GET", "/shares/files/aaaaaaaaaaaaaaaaaaaaaaaaaa/content"],
      ["GET", "/shares/admin"],
    ]
  ) {
    const response = await handleRequest(
      new Request(`http://worker.example${path}`, { method }),
    );
    assert.equal(response.status, 401, path);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
});

Deno.test("an upload link works for the account that ran the command, for a while, and once", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w);
    // Only the digest of the ticket is written down.
    const facts = await Deno.readTextFile(join(w.dir, `${id}.json`));
    assert.ok(!facts.includes(ticket));

    // Someone else signed in with the link.
    const other = await answer(
      await w.call("GET", `/shares/offer?ticket=${ticket}&userId=${ben.id}`),
    );
    assert.deepEqual([other.status, other.body.code], [403, "wrong_account"]);
    assert.equal(other.body.error, shareText.wrongAccount);
    const stolen = await upload(w, { ticket }, ben, bytes(10));
    assert.deepEqual([stolen.status, stolen.body.code], [403, "wrong_account"]);

    // A ticket that was never given out.
    const guessed = await answer(
      await w.call("GET", `/shares/offer?ticket=${"a".repeat(52)}&userId=100`),
    );
    assert.deepEqual([guessed.status, guessed.body.code], [410, "link_gone"]);

    const offer = await answer(
      await w.call("GET", `/shares/offer?ticket=${ticket}&userId=${ada.id}`),
    );
    assert.equal(offer.status, 200);
    assert.equal(offer.body.kind, "share");
    assert.equal(offer.body.maxFileBytes, shareDefaults.maxFileBytes);
    assert.equal(offer.body.chunkBytes, SHARE_CHUNK_BYTES);

    const done = await upload(w, { ticket }, ada, bytes(1000));
    assert.equal(done.status, 200);
    assert.equal(done.body.id, id);

    // Used: the link takes no second file and cannot delete the first.
    const again = await upload(w, { ticket }, ada, bytes(10));
    assert.deepEqual([again.status, again.body.code], [410, "link_used"]);
    assert.equal(again.body.error, shareText.linkUsed);
    const cancel = await answer(
      await w.call("DELETE", `/shares/uploads/${ticket}?userId=${ada.id}`),
    );
    assert.equal(cancel.body.code, "link_used");
    assert.equal((await download(w, id)).status, 200);
  });
  await world(async (w) => {
    const { ticket, id } = await share(w);
    w.wait(shareDefaults.linkMinutes * MINUTE + 1);
    const late = await upload(w, { ticket }, ada, bytes(10));
    assert.deepEqual([late.status, late.body.code], [410, "link_gone"]);
    assert.equal(late.body.error, shareText.linkGone);
    await w.store.settled();
    assert.ok(!(await onDisk(w.dir)).includes(`${id}.json`));
  });
});

Deno.test("pieces are taken in order and at their exact size, and the last one may be sent again", async () => {
  assert.equal(chunkCount(1), 1);
  assert.equal(chunkCount(SHARE_CHUNK_BYTES), 1);
  assert.equal(chunkCount(SHARE_CHUNK_BYTES + 1), 2);
  assert.equal(chunkLength(SHARE_CHUNK_BYTES + 5, 0), SHARE_CHUNK_BYTES);
  assert.equal(chunkLength(SHARE_CHUNK_BYTES + 5, 1), 5);
  assert.equal(chunkLength(SHARE_CHUNK_BYTES + 5, 2), 0);
  await world(async (w) => {
    const { ticket, id } = await share(w);
    const data = bytes(SHARE_CHUNK_BYTES + 5);
    const first = data.slice(0, SHARE_CHUNK_BYTES), second = data.slice(SHARE_CHUNK_BYTES);
    const put = async (index: number, body: Uint8Array, user = ada.id) =>
      answer(
        await w.call(
          "PUT",
          `/shares/uploads/${ticket}/${index}?userId=${user}`,
          body,
        ),
      );
    // Nothing is taken before the upload was started and its size agreed.
    assert.equal((await put(0, first)).body.code, "not_started");
    const started = await answer(
      await w.call("POST", "/shares/uploads", {
        ticket,
        user: ada,
        name: "film.mkv",
        size: data.length,
      }),
    );
    assert.equal(started.body.chunks, 2);

    const early = await put(1, second);
    assert.deepEqual([early.status, early.body.code], [409, "order"]);
    assert.equal(early.body.error, "Piece 1 is expected next.");
    // Too short, then too long: neither moves the upload on.
    assert.deepEqual(
      [(await put(0, first.slice(0, 100))).status, (await put(0, data)).status],
      [400, 413],
    );
    assert.equal((await put(0, first, ben.id)).body.code, "wrong_account");
    const unfinished = await answer(
      await w.call("POST", `/shares/uploads/${ticket}/finish`, {
        userId: ada.id,
      }),
    );
    assert.deepEqual(
      [unfinished.status, unfinished.body.code],
      [409, "incomplete"],
    );

    assert.deepEqual((await put(0, first)).body, {
      received: SHARE_CHUNK_BYTES,
      next: 1,
      chunks: 2,
    });
    // Its answer was lost on the way: the same piece is sent once more.
    assert.equal((await put(0, first)).status, 200);
    assert.equal((await put(1, second)).body.received, data.length);
    // Pieces further back are not taken again.
    assert.equal((await put(0, first)).body.code, "order");

    const done = await answer(
      await w.call("POST", `/shares/uploads/${ticket}/finish`, {
        userId: ada.id,
      }),
    );
    assert.equal(done.status, 200);
    const stored = new Uint8Array(
      await (await download(w, id)).arrayBuffer(),
    );
    assert.equal(stored.length, data.length);
    assert.ok(stored.every((byte, index) => byte === data[index]));
  });
});

Deno.test("a file over a limit is refused before any of it is sent", async () => {
  await world(async (w) => {
    const first = await share(w);
    const large = await upload(w, { ticket: first.ticket }, ada, bytes(1001));
    assert.deepEqual([large.status, large.body.code], [413, "too_large"]);
    assert.equal(large.body.error, "Choose a file up to 1000 B.");
    const empty = await upload(w, { ticket: first.ticket }, ada, bytes(0));
    assert.equal(empty.body.code, "empty");
    assert.equal((await upload(w, { ticket: first.ticket }, ada, bytes(900))).status, 200);

    // Storage holds 2000 bytes: 900 are taken and 1000 more are set aside.
    const second = await share(w, { owner: ben });
    const started = await answer(
      await w.call("POST", "/shares/uploads", {
        ticket: second.ticket,
        user: ben,
        name: "b.bin",
        size: 1000,
      }),
    );
    assert.equal(started.status, 200);
    const third = await share(w, { owner: eve });
    const full = await upload(w, { ticket: third.ticket }, eve, bytes(200));
    assert.deepEqual([full.status, full.body.code], [429, "full"]);
    assert.equal(full.body.error, shareText.full);
    // Giving an upload up frees what it set aside.
    await w.call("DELETE", `/shares/uploads/${second.ticket}?userId=${ben.id}`);
    assert.equal((await upload(w, { ticket: third.ticket }, eve, bytes(200))).status, 200);
    assert.equal(w.store.storedBytes(), 1100);
  }, { maxFileBytes: 1000, maxStoredBytes: 2000, dailyBytesPerAccount: 5000 });

  await world(async (w) => {
    // Full storage refuses the command itself, in words.
    const { ticket } = await share(w);
    await upload(w, { ticket }, ada, bytes(1000));
    const refused = await answer(
      await w.call("POST", "/shares", { owner: ben, site: SITE }),
    );
    assert.deepEqual([refused.status, refused.body.code], [429, "full"]);
  }, { maxFileBytes: 1000, maxStoredBytes: 1000 });
});

Deno.test("each account has a few shares at a time and a daily amount", async () => {
  await world(async (w) => {
    const one = await share(w);
    await share(w);
    const third = await answer(
      await w.call("POST", "/shares", { owner: ada, site: SITE }),
    );
    assert.deepEqual([third.status, third.body.code], [429, "too_many"]);
    assert.equal(third.body.error, shareText.tooMany(2));
    // An open request counts as one of them too.
    const asked = await answer(
      await w.call("POST", "/shares/requests", { owner: ada, site: SITE }),
    );
    assert.equal(asked.body.code, "too_many");
    // Another account is not affected, and deleting one makes room.
    await share(w, { owner: ben });
    await w.call("DELETE", `/shares/files/${one.id}?userId=${ada.id}`);
    await share(w);
  }, { activePerAccount: 2 });

  await world(async (w) => {
    const first = await share(w);
    assert.equal((await upload(w, { ticket: first.ticket }, ada, bytes(600))).status, 200);
    const second = await share(w);
    const over = await upload(w, { ticket: second.ticket }, ada, bytes(600));
    assert.deepEqual([over.status, over.body.code], [429, "daily"]);
    assert.equal(over.body.error, "That is more than you can upload today (1000 B in 24 hours).");
    // An upload that was given up does not count against the day.
    await w.call("POST", "/shares/uploads", {
      ticket: second.ticket,
      user: ada,
      name: "a.bin",
      size: 400,
    });
    await w.call("DELETE", `/shares/uploads/${second.ticket}?userId=${ada.id}`);
    assert.equal(w.store.uploadedToday(ada.id), 600);
    assert.equal((await upload(w, { ticket: second.ticket }, ada, bytes(400))).status, 200);
    // A day later the amount is there again, also after a restart.
    w.wait(24 * HOUR + 1);
    const later = w.restart();
    await later.open();
    assert.equal(later.uploadedToday(ada.id), 0);
  }, { dailyBytesPerAccount: 1000, activePerAccount: 5 });
});

Deno.test("a file is deleted from disk at its expiry, downloaded or not", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w, { lifetime: "1h" });
    const done = await upload(w, { ticket }, ada, bytes(500));
    assert.equal(done.body.expiresAt, w.store.time() + HOUR);
    assert.deepEqual(await onDisk(w.dir), [
      `${id}.bin`,
      `${id}.json`,
      "ledger.json",
    ].sort());
    w.wait(HOUR - 1);
    assert.equal((await download(w, id)).status, 200);
    w.wait(1);
    // Refused at that moment, before any sweep has run.
    const late = await answer(await download(w, id));
    assert.deepEqual([late.status, late.body.code], [410, "gone"]);
    assert.equal(late.body.error, shareText.gone);
    await w.store.settled();
    assert.deepEqual(await onDisk(w.dir), ["ledger.json"]);
  });
  await world(async (w) => {
    // The default lifetime is 24 hours, and the timed sweep needs no visitor.
    const { ticket, id } = await share(w);
    await upload(w, { ticket }, ada, bytes(500));
    w.wait(24 * HOUR);
    assert.deepEqual(await w.store.sweep(), {
      expired: 1,
      unfinished: 0,
      orphans: 0,
    });
    assert.ok(!(await onDisk(w.dir)).includes(`${id}.bin`));
  });
});

Deno.test("an upload that was started and not finished is deleted after a short time", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w);
    await w.call("POST", "/shares/uploads", {
      ticket,
      user: ada,
      name: "half.bin",
      size: SHARE_CHUNK_BYTES + 1,
    });
    await w.call(
      "PUT",
      `/shares/uploads/${ticket}/0?userId=${ada.id}`,
      bytes(SHARE_CHUNK_BYTES),
    );
    assert.equal((await Deno.stat(join(w.dir, `${id}.bin`))).size, SHARE_CHUNK_BYTES);
    w.wait(shareDefaults.stalledMinutes * MINUTE - 1);
    assert.equal((await w.store.sweep()).unfinished, 0);
    w.wait(1);
    assert.equal((await w.store.sweep()).unfinished, 1);
    assert.deepEqual(await onDisk(w.dir), ["ledger.json"]);
    assert.equal(w.store.storedBytes(), 0);
    // Its last piece arrives too late.
    const late = await answer(
      await w.call("PUT", `/shares/uploads/${ticket}/1?userId=${ada.id}`, bytes(1)),
    );
    assert.equal(late.body.code, "link_gone");
  });
});

Deno.test("a restart loses nothing and sweeps what expired or was orphaned meanwhile", async () => {
  await world(async (w) => {
    const kept = await share(w, { lifetime: "7d" });
    await upload(w, { ticket: kept.ticket }, ada, bytes(300), "kept.txt");
    const short = await share(w, { lifetime: "1h" });
    await upload(w, { ticket: short.ticket }, ada, bytes(300));
    const half = await share(w, { owner: ben });
    await w.call("POST", "/shares/uploads", {
      ticket: half.ticket,
      user: ben,
      name: "half.bin",
      size: 50,
    });
    const asked = await request(w, { owner: eve });
    await w.store.settled();

    // Left behind by a crash, or put there by something else.
    const stray = "b".repeat(26);
    await Deno.writeFile(join(w.dir, `${stray}.bin`), bytes(10));
    await Deno.writeTextFile(join(w.dir, `${"c".repeat(26)}.json`), "{ not json");
    await Deno.writeTextFile(
      join(w.dir, `.${stray}.json.${"d".repeat(26)}.tmp`),
      "{}",
    );
    await Deno.writeTextFile(join(w.dir, "README.txt"), "not ours");
    // A finished file whose bytes went missing.
    const lost = await share(w, { owner: ben, lifetime: "7d" });
    await upload(w, { ticket: lost.ticket }, ben, bytes(40));
    await w.store.settled();
    await Deno.remove(join(w.dir, `${lost.id}.bin`));

    w.wait(2 * HOUR);
    const next = w.restart();
    assert.deepEqual(await next.open(), {
      expired: 1,
      unfinished: 1,
      orphans: 4,
    });
    await next.settled();
    assert.deepEqual(await onDisk(w.dir), [
      "README.txt",
      `${kept.id}.bin`,
      `${kept.id}.json`,
      "ledger.json",
      `request-${asked.id}.json`,
    ].sort());
    // What was kept still works, and still knows when to go.
    const file = await next.file(kept.id);
    assert.equal(file.name, "kept.txt");
    assert.equal(file.size, 300);
    assert.equal((await next.request(asked.id, eve.id)).open, true);
    w.wait(7 * 24 * HOUR);
    assert.equal((await next.sweep()).expired, 2);
    await next.settled();
    // Only the day's count is left, and it is empty by now.
    assert.deepEqual(await onDisk(w.dir), ["README.txt", "ledger.json"]);
    assert.equal(await Deno.readTextFile(join(w.dir, "ledger.json")), "[]");
  });
});

Deno.test("a file shared for one download goes after the first complete download, not a cancelled one", async () => {
  await world(async (w) => {
    // In a direct message that is the default; in a server it is not.
    const direct = await share(w, { guildId: undefined });
    assert.equal(direct.once, true);
    assert.equal((await share(w, { owner: ben })).once, false);
    const data = bytes(300_000);
    await upload(w, { ticket: direct.ticket }, ada, data);

    // Cancelled part-way.
    const cancelled = await download(w, direct.id);
    const reader = cancelled.body!.getReader();
    await reader.read();
    await reader.cancel();
    await w.store.settled();
    assert.equal((await download(w, direct.id, { Range: "bytes=0-0" })).status, 206);

    // Read to the end.
    const whole = new Uint8Array(await (await download(w, direct.id)).arrayBuffer());
    assert.equal(whole.length, data.length);
    await w.store.settled();
    const after = await answer(await download(w, direct.id));
    assert.deepEqual([after.status, after.body.code], [410, "gone"]);
    assert.ok(!(await onDisk(w.dir)).some((name) => name.startsWith(direct.id)));
  });
  await world(async (w) => {
    // A download that broke off and was resumed counts once both parts arrived.
    const { ticket, id } = await share(w, { once: true });
    await upload(w, { ticket }, ada, bytes(200_000));
    await (await download(w, id, { Range: "bytes=0-99999" })).arrayBuffer();
    await w.store.settled();
    assert.equal((await w.store.file(id)).size, 200_000);
    await (await download(w, id, { Range: "bytes=100000-" })).arrayBuffer();
    await w.store.settled();
    assert.equal((await download(w, id)).status, 410);
  });
  await world(async (w) => {
    // Kept until expiry: any number of downloads.
    const { ticket, id } = await share(w, { once: false });
    await upload(w, { ticket }, ada, bytes(1000));
    for (let count = 0; count < 3; count++) {
      await (await download(w, id)).arrayBuffer();
      await w.store.settled();
    }
    assert.equal((await download(w, id)).status, 200);
  });
});

Deno.test("downloads are plain attachments and can be resumed with Range", async () => {
  assert.deepEqual(byteRange(null, 100), "full");
  assert.deepEqual(byteRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(byteRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=90-500", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(byteRange("bytes=-500", 100), { start: 0, end: 99 });
  assert.equal(byteRange("bytes=100-", 100), undefined);
  assert.equal(byteRange("bytes=50-40", 100), undefined);
  assert.equal(byteRange("bytes=-0", 100), undefined);
  // Several ranges, or another unit, get the whole file.
  assert.equal(byteRange("bytes=0-1,5-6", 100), "full");
  assert.equal(byteRange("lines=0-1", 100), "full");
  assert.equal(
    contentDisposition('ré"sumé\\ (1).pdf'),
    "attachment; filename=\"r__sum__ (1).pdf\"; filename*=UTF-8''r%C3%A9%22sum%C3%A9%5C%20%281%29.pdf",
  );
  await world(async (w) => {
    const { ticket, id } = await share(w, { once: false });
    const data = bytes(1000);
    await upload(w, { ticket }, ada, data, "page.html");
    const whole = await download(w, id);
    assert.equal(whole.status, 200);
    // Whatever the file says it is, the browser is told to save it.
    assert.equal(whole.headers.get("Content-Type"), "application/octet-stream");
    assert.equal(whole.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(whole.headers.get("Content-Disposition")!, /^attachment; filename="page.html"/);
    assert.equal(whole.headers.get("Accept-Ranges"), "bytes");
    assert.equal(whole.headers.get("Content-Length"), "1000");
    assert.match(whole.headers.get("Cache-Control")!, /no-store/);
    const etag = whole.headers.get("ETag")!;
    await whole.body!.cancel();

    const part = await download(w, id, { Range: "bytes=100-199" });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("Content-Range"), "bytes 100-199/1000");
    assert.equal(part.headers.get("Content-Length"), "100");
    assert.deepEqual(
      new Uint8Array(await part.arrayBuffer()),
      data.slice(100, 200),
    );
    const rest = await download(w, id, { Range: "bytes=990-", "If-Range": etag });
    assert.equal(rest.status, 206);
    assert.deepEqual(new Uint8Array(await rest.arrayBuffer()), data.slice(990));
    // A range started against some other file is not continued.
    const changed = await download(w, id, {
      Range: "bytes=990-",
      "If-Range": '"another-file"',
    });
    assert.equal(changed.status, 200);
    await changed.body!.cancel();
    const beyond = await download(w, id, { Range: "bytes=1000-" });
    assert.equal(beyond.status, 416);
    assert.equal(beyond.headers.get("Content-Range"), "bytes */1000");
  });
});

Deno.test("only the sender can delete a shared file early, and the bytes go at once", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w);
    await upload(w, { ticket }, ada, bytes(1000));
    // The download page tells the sender apart from everyone else.
    const mine = await answer(await w.call("GET", `/shares/files/${id}?userId=${ada.id}`));
    const theirs = await answer(await w.call("GET", `/shares/files/${id}?userId=${ben.id}`));
    const anyone = await answer(await w.call("GET", `/shares/files/${id}`));
    assert.deepEqual(
      [mine.body.mine, theirs.body.mine, anyone.body.mine],
      [true, false, false],
    );
    assert.deepEqual(anyone.body, {
      id,
      name: "notes.txt",
      size: 1000,
      from: "Ada",
      expiresAt: w.store.time() + 24 * HOUR,
      once: false,
      restricted: false,
      mine: false,
      allowed: true,
    });

    const refused = await answer(
      await w.call("DELETE", `/shares/files/${id}?userId=${ben.id}`),
    );
    assert.deepEqual([refused.status, refused.body.code], [403, "not_yours"]);
    assert.equal(refused.body.error, shareText.notYours);
    assert.equal((await w.call("DELETE", `/shares/files/${id}`)).status, 400);
    assert.equal((await download(w, id)).status, 200);

    const removed = await answer(
      await w.call("DELETE", `/shares/files/${id}?userId=${ada.id}`),
    );
    assert.deepEqual(removed.body, { removed: true });
    assert.deepEqual(await onDisk(w.dir), ["ledger.json"]);
    assert.equal((await download(w, id)).status, 410);
    // Deleting what is already gone is not an error.
    const again = await answer(
      await w.call("DELETE", `/shares/files/${id}?userId=${ada.id}`),
    );
    assert.deepEqual(again.body, { removed: false });
  });
});

Deno.test("blocked accounts and servers cannot share, request or upload", async () => {
  await world(async (w) => {
    w.blocked = [eve.id, "999"];
    for (
      const body of [
        { owner: eve, site: SITE },
        { owner: ada, guildId: "999", site: SITE },
      ]
    ) {
      for (const path of ["/shares", "/shares/requests"]) {
        const refused = await answer(await w.call("POST", path, body));
        assert.deepEqual([refused.status, refused.body.code], [403, "blocked"]);
        assert.match(refused.body.error, /terms of service/);
      }
    }
    // A blocked person cannot answer someone else's request either.
    const asked = await request(w);
    const uploader = await upload(w, { request: asked.id }, eve, bytes(10));
    assert.deepEqual([uploader.status, uploader.body.code], [403, "blocked"]);
    // Blocked after asking: nothing more is taken for them.
    w.blocked = [ada.id];
    const owner = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.deepEqual([owner.status, owner.body.code], [403, "blocked"]);
    assert.equal(w.store.storedBytes(), 0);
    assert.deepEqual(w.records.map((record) => record.tool), ["request"]);
  });
});

Deno.test("a report is kept and logged, and the operator can take the file down at once", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w);
    await upload(w, { ticket }, ada, bytes(1000), "holiday.zip");
    const invalid = await answer(
      await w.call("POST", `/shares/files/${id}/report`, { reason: "boring" }),
    );
    assert.deepEqual([invalid.status, invalid.body.code], [400, "reason"]);
    const sent = await answer(
      await w.call("POST", `/shares/files/${id}/report`, {
        userId: ben.id,
        reason: "malware",
        detail: "  It is an\ninstaller in disguise.  ",
      }),
    );
    assert.deepEqual(sent.body, { reported: true });
    // Not signed in: still taken, told apart by where it came from.
    await w.call("POST", `/shares/files/${id}/report`, { reason: "illegal", from: "a" });
    const twice = await answer(
      await w.call("POST", `/shares/files/${id}/report`, {
        userId: ben.id,
        reason: "other",
      }),
    );
    assert.deepEqual([twice.status, twice.body.code], [409, "reported"]);

    assert.equal(w.logs.length, 2);
    assert.match(w.logs[0]!, new RegExp(`file ${id} reason=malware by 555; uploaded by 100`));
    assert.match(w.logs[0]!, new RegExp(`deno task admin share remove ${id}`));
    const overview = await answer(await w.call("GET", "/shares/admin"));
    assert.deepEqual(overview.body.reports[0], {
      at: new Date(w.store.time()).toISOString(),
      shareId: id,
      reason: "malware",
      detail: "It is an installer in disguise.",
      reporterId: ben.id,
      ownerId: ada.id,
      uploaderId: ada.id,
      guildId: "200",
      size: 1000,
    });
    assert.equal(overview.body.reports.length, 2);
    assert.equal(overview.body.files[0].name, "holiday.zip");
    // Nothing that would let the operator's list upload or post.
    assert.ok(!JSON.stringify(overview.body).includes("synthetic-interaction-token"));
    assert.equal(overview.body.files[0].ticket, undefined);
    // The reports survive the file and a restart.
    assert.ok((await onDisk(w.dir)).includes("reports.jsonl"));

    const down = await answer(await w.call("DELETE", `/shares/admin/${id}`));
    assert.deepEqual(down.body, { removed: "file" });
    assert.match(w.logs.at(-1)!, /take-down/);
    assert.equal((await download(w, id)).status, 410);
    assert.ok(!(await onDisk(w.dir)).includes(`${id}.bin`));
    const nothing = await answer(await w.call("DELETE", `/shares/admin/${id}`));
    assert.deepEqual(nothing.body, { removed: null });
    // A file that is gone cannot be reported.
    assert.equal((await w.call("POST", `/shares/files/${id}/report`, { reason: "other" })).status, 410);
  });
  await world(async (w) => {
    // A request goes down together with what was uploaded to it.
    const asked = await request(w);
    const done = await upload(w, { request: asked.id }, ben, bytes(10));
    const down = await answer(await w.call("DELETE", `/shares/admin/${asked.id}`));
    assert.deepEqual(down.body, { removed: "request" });
    await w.store.settled();
    assert.deepEqual(await onDisk(w.dir), ["ledger.json"]);
    assert.equal((await w.call("GET", `/shares/files/${done.body.id}`)).status, 410);
  });
});

Deno.test("the card is posted where the command was run while Discord still allows it", async () => {
  await world(async (w) => {
    const { ticket, id } = await share(w, { lifetime: "7d" });
    w.wait(10 * MINUTE);
    const done = await upload(w, { ticket }, ada, bytes(1536), "my *file*.zip");
    assert.equal(done.body.announced, true);
    assert.equal(w.posts.length, 1);
    assert.equal(
      w.posts[0]!.url,
      "https://discord.com/api/v10/webhooks/900/synthetic-interaction-token?wait=true",
    );
    const card = w.posts[0]!.body;
    // Components V2, and nobody is pinged.
    assert.equal(card.flags, 1 << 15);
    assert.deepEqual(card.allowed_mentions, { parse: [] });
    const [words, buttons] = card.components[0].components;
    assert.equal(
      words.content,
      [
        "### my \\*file\\*.zip",
        "1.5 KiB · shared by <@100>",
        `-# Deleted <t:${Math.floor(done.body.expiresAt / 1000)}:R>.`,
      ].join("\n"),
    );
    assert.deepEqual(buttons.components, [{
      type: 2,
      style: 5,
      label: "Download",
      url: `${SITE}/f/${id}`,
    }]);
    // Asked for again after a lost answer: the same result, no second card.
    const again = await answer(
      await w.call("POST", `/shares/uploads/${ticket}/finish`, { userId: ada.id }),
    );
    assert.deepEqual(again.body, done.body);
    assert.equal(w.posts.length, 1);
    assert.equal(w.records.length, 1);
    // The token is not kept once it has been used.
    assert.ok(!(await Deno.readTextFile(join(w.dir, `${id}.json`))).includes("synthetic-interaction-token"));
  });
  await world(async (w) => {
    // Fifteen minutes on, the token is no use: nothing is posted.
    const { ticket } = await share(w);
    w.wait(14 * MINUTE + 1);
    const done = await upload(w, { ticket }, ada, bytes(10));
    assert.equal(done.status, 200);
    assert.equal(done.body.announced, false);
    assert.equal(w.posts.length, 0);
  });
  await world(async (w) => {
    // Discord refused, or showed the card to the sender alone.
    const first = await share(w);
    w.discord = () => new Response(null, { status: 401 });
    assert.equal((await upload(w, { ticket: first.ticket }, ada, bytes(10))).body.announced, false);
    const second = await share(w);
    w.discord = () => Response.json({ id: "2", flags: (1 << 15) | 64 });
    assert.equal((await upload(w, { ticket: second.ticket }, ada, bytes(10))).body.announced, false);
    // No command behind it at all.
    const third = await share(w, { followUp: undefined });
    assert.equal((await upload(w, { ticket: third.ticket }, ada, bytes(10))).body.announced, false);
    assert.equal(w.posts.length, 2);
  });
});

Deno.test("a request takes one file, from the person it names, while it is open", async () => {
  await world(async (w) => {
    const asked = await request(w, { askedOf: ben });
    // Shown before sign-in: who asks and what for, never who else is involved.
    const offer = await answer(await w.call("GET", `/shares/offer?request=${asked.id}`));
    assert.deepEqual(offer.body, {
      maxFileBytes: shareDefaults.maxFileBytes,
      chunkBytes: SHARE_CHUNK_BYTES,
      kind: "request",
      keepSeconds: 86_400,
      once: true,
      closesAt: asked.closesAt,
      requestedBy: "Ada",
      note: "the minutes from Tuesday",
      restricted: true,
      askedOf: "Ben",
    });
    const forEve = await answer(
      await w.call("GET", `/shares/offer?request=${asked.id}&userId=${eve.id}`),
    );
    assert.equal(forEve.body.allowed, false);
    const wrong = await upload(w, { request: asked.id }, eve, bytes(10));
    assert.deepEqual([wrong.status, wrong.body.code], [403, "request_other"]);
    assert.equal(wrong.body.error, shareText.requestOther);

    const done = await upload(w, { request: asked.id }, ben, bytes(2048), "minutes.pdf");
    assert.equal(done.status, 200);
    // Fulfilled: it closes and says so.
    const more = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.deepEqual([more.status, more.body.code], [410, "request_closed"]);
    assert.equal(more.body.error, shareText.requestClosed);
    const closed = await answer(await w.call("GET", `/shares/offer?request=${asked.id}`));
    assert.equal(closed.body.code, "request_closed");
  });
  await world(async (w) => {
    // Nobody named: anyone with the link, up to the number of files allowed.
    const asked = await request(w, { owner: ada });
    const started = await answer(
      await w.call("POST", "/shares/uploads", {
        request: asked.id,
        user: ben,
        name: "a.bin",
        size: 10,
      }),
    );
    assert.equal(started.status, 200);
    // The one place is taken while Ben's upload is on its way.
    const second = await upload(w, { request: asked.id }, eve, bytes(10));
    assert.deepEqual([second.status, second.body.code], [409, "request_full"]);
    assert.equal(second.body.error, shareText.requestFull);
    // Ben gives up: the place is free again.
    await w.call("DELETE", `/shares/uploads/${started.body.upload}?userId=${ben.id}`);
    assert.equal((await upload(w, { request: asked.id }, eve, bytes(10))).status, 200);
  });
  await world(async (w) => {
    const asked = await request(w);
    const two = await upload(w, { request: asked.id }, ben, bytes(10));
    const three = await upload(w, { request: asked.id }, eve, bytes(10));
    const four = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.deepEqual([two.status, three.status, four.body.code], [200, 200, "request_closed"]);
    const view = await w.store.request(asked.id, ada.id);
    assert.deepEqual(view.files.map((file) => file.from), ["Ben", "Eve"]);
  }, { requestFiles: 2 });
});

Deno.test("a closed or expired request accepts nothing and says so", async () => {
  await world(async (w) => {
    const asked = await request(w, { lifetime: "1h" });
    assert.equal(asked.closesAt, w.store.time() + HOUR);
    // Only the person who asked can close it or look at it.
    const stranger = await answer(
      await w.call("POST", `/shares/requests/${asked.id}/close`, { userId: ben.id }),
    );
    assert.deepEqual([stranger.status, stranger.body.code], [410, "request_gone"]);
    assert.equal((await w.call("GET", `/shares/requests/${asked.id}?userId=${ben.id}`)).status, 410);

    // An upload on its way when the request is closed is deleted.
    const started = await answer(
      await w.call("POST", "/shares/uploads", {
        request: asked.id,
        user: ben,
        name: "a.bin",
        size: 10,
      }),
    );
    const closed = await answer(
      await w.call("POST", `/shares/requests/${asked.id}/close`, { userId: ada.id }),
    );
    assert.deepEqual(closed.body, { closed: true });
    const piece = await answer(
      await w.call("PUT", `/shares/uploads/${started.body.upload}/0?userId=${ben.id}`, bytes(10)),
    );
    assert.equal(piece.body.code, "link_gone");
    const refused = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.deepEqual([refused.status, refused.body.code], [410, "request_closed"]);
    assert.equal(refused.body.error, shareText.requestClosed);
    // Closing twice changes nothing, and it no longer counts as one of Ada's.
    const twice = await answer(
      await w.call("POST", `/shares/requests/${asked.id}/close`, { userId: ada.id }),
    );
    assert.deepEqual(twice.body, { closed: false });
    assert.equal(w.store.activeCount(ada.id), 0);
    await w.store.settled();
    assert.deepEqual(await onDisk(w.dir), [
      "ledger.json",
      `request-${asked.id}.json`,
    ]);
    // Once its time is up, nothing of it is left.
    w.wait(HOUR);
    await w.store.sweep();
    await w.store.settled();
    assert.deepEqual(await onDisk(w.dir), ["ledger.json"]);
  });
  await world(async (w) => {
    const asked = await request(w, { lifetime: "1h" });
    w.wait(HOUR);
    const late = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.equal(late.status, 410);
    await w.store.settled();
    assert.deepEqual(await onDisk(w.dir), []);
  });
  await world(async (w) => {
    // A file that arrived stays for its own lifetime after the request closed.
    const asked = await request(w, { lifetime: "1h" });
    w.wait(50 * MINUTE);
    const done = await upload(w, { request: asked.id }, ben, bytes(10));
    w.wait(30 * MINUTE);
    const view = await answer(await w.call("GET", `/shares/requests/${asked.id}?userId=${ada.id}`));
    assert.equal(view.body.open, false);
    assert.equal(view.body.files[0].id, done.body.id);
    w.wait(30 * MINUTE);
    assert.equal((await w.call("GET", `/shares/requests/${asked.id}?userId=${ada.id}`)).status, 410);
  });
});

Deno.test("a requested file is for the person who asked, unless they opened it to everyone", async () => {
  await world(async (w) => {
    const asked = await request(w);
    const done = await upload(w, { request: asked.id }, ben, bytes(5000), "minutes.pdf");
    const id = done.body.id as string;
    assert.equal(done.body.once, true);

    const forAda = await answer(await w.call("GET", `/shares/files/${id}?userId=${ada.id}`));
    const forBen = await answer(await w.call("GET", `/shares/files/${id}?userId=${ben.id}`));
    const forEve = await answer(await w.call("GET", `/shares/files/${id}?userId=${eve.id}`));
    assert.deepEqual(
      [forAda.body.allowed, forBen.body.allowed, forEve.body.allowed],
      [true, false, false],
    );
    assert.equal(forAda.body.from, "Ben");
    assert.equal(forAda.body.requestedBy, "Ada");
    // Whoever uploaded it may take it back; a stranger may not.
    assert.deepEqual(
      [forAda.body.mine, forBen.body.mine, forEve.body.mine],
      [true, true, false],
    );

    // The link alone downloads nothing.
    const bare = await answer(await download(w, id));
    assert.deepEqual([bare.status, bare.body.code], [403, "owner_only"]);
    assert.equal(bare.body.error, shareText.ownerOnly);
    const denied = await answer(
      await w.call("POST", `/shares/files/${id}/grant`, { userId: ben.id }),
    );
    assert.deepEqual([denied.status, denied.body.code], [403, "owner_only"]);
    assert.equal((await download(w, id, {}, `?grant=${"a".repeat(52)}`)).status, 403);

    const pass = await answer(
      await w.call("POST", `/shares/files/${id}/grant`, { userId: ada.id }),
    );
    assert.match(pass.body.grant, /^[a-z2-7]{52}$/);
    const part = await download(w, id, { Range: "bytes=0-9" }, `?grant=${pass.body.grant}`);
    assert.equal(part.status, 206);
    await part.arrayBuffer();
    // A pass is for one file only.
    const other = await request(w, { owner: eve });
    const second = await upload(w, { request: other.id }, ben, bytes(10));
    assert.equal(
      (await download(w, second.body.id, {}, `?grant=${pass.body.grant}`)).status,
      403,
    );
    const got = await download(w, id, {}, `?grant=${pass.body.grant}`);
    assert.equal((await got.arrayBuffer()).byteLength, 5000);
    // Fetched once by the one person it was for: gone.
    await w.store.settled();
    assert.equal((await w.call("GET", `/shares/files/${id}`)).status, 410);
  });
  await world(async (w) => {
    const asked = await request(w, { restricted: false });
    const done = await upload(w, { request: asked.id }, ben, bytes(10));
    assert.equal(done.body.once, false);
    assert.equal((await download(w, done.body.id)).status, 200);
    const view = await answer(await w.call("GET", `/shares/files/${done.body.id}`));
    assert.deepEqual([view.body.restricted, view.body.allowed], [false, true]);
  });
});

Deno.test("the person who asked is told in the same place while Discord allows it, and on their page always", async () => {
  await world(async (w) => {
    const asked = await request(w);
    w.wait(5 * MINUTE);
    const done = await upload(w, { request: asked.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    assert.equal(w.posts.length, 1);
    const [words, buttons] = w.posts[0]!.body.components[0].components;
    assert.equal(
      words.content,
      [
        "### minutes.pdf",
        "1.0 KiB · from <@555> for <@100>",
        `-# Only <@100> can download it. Deleted <t:${
          Math.floor(done.body.expiresAt / 1000)
        }:R>, or after the first download.`,
      ].join("\n"),
    );
    assert.equal(buttons.components[0].url, `${SITE}/f/${done.body.id}`);
    // This worker has no bot token to write to Ada with, so the card calls her, and only her.
    assert.deepEqual(w.posts[0]!.body.allowed_mentions, {
      parse: [],
      users: ["100"],
    });
  });
  await world(async (w) => {
    const asked = await request(w);
    w.wait(20 * MINUTE);
    const done = await upload(w, { request: asked.id }, ben, bytes(1024), "minutes.pdf");
    // Too late for a card: nothing is posted, and the uploader is told so.
    assert.equal(done.body.announced, false);
    assert.equal(w.posts.length, 0);
    // The request page has it either way.
    const view = await answer(
      await w.call("GET", `/shares/requests/${asked.id}?userId=${ada.id}`),
    );
    assert.deepEqual(view.body, {
      id: asked.id,
      note: "the minutes from Tuesday",
      open: false,
      closesAt: asked.closesAt,
      restricted: true,
      once: true,
      files: [{
        id: done.body.id,
        name: "minutes.pdf",
        size: 1024,
        from: "Ben",
        requestedBy: "Ada",
        expiresAt: done.body.expiresAt,
        once: true,
        restricted: true,
        mine: true,
        allowed: true,
      }],
    });
  });
});

Deno.test("each share and each request is filed as a usage record without a file name", async () => {
  await world(async (w) => {
    const { ticket } = await share(w);
    w.wait(2000);
    await upload(w, { ticket }, ada, bytes(4096), "Quarterly Report (private).XLSX");
    const asked = await request(w, { guildId: undefined, channelId: undefined });
    await upload(w, { request: asked.id }, ben, bytes(100), "no extension");
    assert.deepEqual(w.records.map((record) => ({ ...record, milliseconds: 0 })), [
      {
        tool: "share",
        type: "slash",
        format: "xlsx",
        userId: ada.id,
        guildId: "200",
        channelId: "300",
        milliseconds: 0,
        inputSize: 4096,
        outputSize: 0,
      },
      {
        tool: "request",
        type: "slash",
        format: "none",
        userId: ada.id,
        guildId: undefined,
        channelId: undefined,
        milliseconds: 0,
        inputSize: 0,
        outputSize: 0,
      },
      {
        tool: "share",
        type: "web",
        format: "unknown",
        userId: ben.id,
        guildId: undefined,
        channelId: undefined,
        milliseconds: 0,
        inputSize: 100,
        outputSize: 0,
      },
    ]);
    assert.ok(!JSON.stringify(w.records).includes("Quarterly"));
  });
  // The names the records use are ones the usage store accepts.
  const { metricSources, metricTools } = await import(
    "../web/utils/core/metrics.ts"
  );
  for (const tool of ["share", "request"]) {
    assert.ok((metricTools as readonly string[]).includes(tool));
  }
  for (const source of ["slash", "web"]) {
    assert.ok((metricSources as readonly string[]).includes(source));
  }
});

Deno.test("file names are kept readable and harmless", () => {
  assert.equal(shareFileName("C:\\Users\\ada\\holiday.zip"), "holiday.zip");
  assert.equal(shareFileName("../../etc/passwd"), "passwd");
  assert.equal(shareFileName("  a\u0000b\r\nc.txt "), "ab c.txt");
  assert.equal(shareFileName(""), "file");
  assert.equal(shareFileName(".."), "file");
  assert.equal(shareFileName(42), "file");
  const long = shareFileName(`${"x".repeat(300)}.tar`);
  assert.equal(long.length, 180);
  assert.ok(long.endsWith(".tar"));
});

const V2 = 1 << 15;
const BOT = "synthetic-bot-token";
/**
 * Stands in for Discord with a bot that is allowed everything, except what
 * `refuses` names: "dm" a direct message, "channel" a post in the channel,
 * "card" a change to the request's card.
 */
function discordFor(w: World, ...refuses: ("dm" | "channel" | "card")[]) {
  w.botToken = BOT;
  const no = (code: number) =>
    Response.json({ code, message: "refused" }, { status: 403 });
  w.discord = (url, method) => {
    const path = new URL(url).pathname.replace("/api/v10", "");
    if (path === "/users/@me/channels") return Response.json({ id: "7001" });
    if (path === "/channels/7001/messages") {
      return refuses.includes("dm")
        ? no(50007)
        : Response.json({ id: "8001", flags: V2 });
    }
    if (method === "PATCH") {
      return refuses.includes("card") ? no(50001) : Response.json({ id: "4000" });
    }
    return refuses.includes("channel")
      ? no(50013)
      : Response.json({ id: "8002", flags: V2 });
  };
}
/** What Discord was asked, in order: the method and where, without the reply token. */
const asked = (w: World) =>
  w.posts.map((post) =>
    `${post.method} ${
      new URL(post.url).pathname.replace("/api/v10", "").replace(
        followUp.token,
        "TOKEN",
      )
    }`
  );
const lines = (body: any) => body.components[0].components[0].content.split("\n");
const buttons = (body: any) =>
  (body.components[0].components[1]?.components ?? []).map((
    button: { label: string; url: string },
  ) => [button.label, button.url]);
/** A request whose card the bot has posted as message 4000 in channel 300. */
async function postedRequest(w: World, body: Record<string, unknown> = {}) {
  const made = await request(w, body);
  const noted = await answer(
    await w.call("POST", `/shares/requests/${made.id}/posted`, {
      userId: ada.id,
      messageId: "4000",
    }),
  );
  assert.deepEqual(noted.body, { noted: true });
  return made;
}
const JUMP = "https://discord.com/channels/200/300/4000";

Deno.test("the person who asked gets a direct message from the bot when a file arrives, however long after", async () => {
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w);
    // Only the bot's call for the person who asked says where the card is.
    const other = await w.call("POST", `/shares/requests/${made.id}/posted`, {
      userId: ben.id,
      messageId: "4001",
    });
    assert.equal(other.status, 410);
    const bad = await w.call("POST", `/shares/requests/${made.id}/posted`, {
      userId: ada.id,
      messageId: "not a message",
    });
    assert.equal(bad.status, 400);

    // Hours later the command's reply token is long gone. The bot's own token is not.
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.status, 200);
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
      "PATCH /channels/300/messages/4000",
    ]);
    assert.ok(w.posts.every((post) => post.auth === `Bot ${BOT}`));
    // It goes to the person who asked, and to nobody else.
    assert.deepEqual(w.posts[0]!.body, { recipient_id: ada.id });
    const notice = w.posts[1]!.body;
    assert.equal(notice.flags, V2);
    assert.deepEqual(notice.allowed_mentions, { parse: [] });
    assert.deepEqual(lines(notice), [
      "### A file has arrived",
      "**minutes.pdf** · 1.0 KiB",
      "From <@555>.",
      "It answers your request:",
      "> the minutes from Tuesday",
      `-# Deleted <t:${
        Math.floor(done.body.expiresAt / 1000)
      }:R>, or after the first download.`,
    ]);
    assert.deepEqual(buttons(notice), [
      ["Download", `${SITE}/f/${done.body.id}`],
      ["Open request", `${SITE}/share?m=${made.id}`],
      ["Go to the request", JUMP],
    ]);
    // The request's card now says that its file has arrived, and leads to it.
    const card = w.posts[2]!.body;
    assert.deepEqual(card.allowed_mentions, { parse: [] });
    assert.deepEqual(lines(card), [
      "### File request",
      "<@100> is asking for a file.",
      "> the minutes from Tuesday",
      "-# Closed. 1 file has arrived. Only <@100> can download it.",
    ]);
    assert.deepEqual(buttons(card), [["Download", `${SITE}/f/${done.body.id}`]]);
    assert.deepEqual(w.logs, []);
  });
  // While the reply token still works, the chat gets its card too, and it calls nobody.
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w, { restricted: false });
    w.wait(5 * MINUTE);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
      "POST /webhooks/900/TOKEN",
      "PATCH /webhooks/900/TOKEN/messages/4000",
    ]);
    assert.deepEqual(w.posts[2]!.body.allowed_mentions, { parse: [] });
    assert.equal(lines(w.posts[2]!.body)[0], "### minutes.pdf");
    // The reply token needs no bot token beside it.
    assert.deepEqual(w.posts.map((post) => post.auth), [
      `Bot ${BOT}`,
      `Bot ${BOT}`,
      null,
      null,
    ]);
  });
});

Deno.test("when the direct message is refused, the chat is told instead, and only the person who asked is called", async () => {
  // Long after the command: a reply under the request's card, from the bot.
  await world(async (w) => {
    discordFor(w, "dm");
    const made = await postedRequest(w);
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "secret plans.pdf");
    assert.equal(done.status, 200);
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
      "POST /channels/300/messages",
      "PATCH /channels/300/messages/4000",
    ]);
    const reply = w.posts[2]!.body;
    assert.deepEqual(reply.message_reference, {
      message_id: "4000",
      fail_if_not_exists: false,
    });
    assert.deepEqual(reply.allowed_mentions, {
      parse: [],
      users: [ada.id],
      replied_user: false,
    });
    assert.deepEqual(lines(reply).slice(0, 2), [
      "### secret plans.pdf",
      "1.0 KiB · from <@555> for <@100>",
    ]);
    assert.deepEqual(buttons(reply), [["Download", `${SITE}/f/${done.body.id}`]]);
    // One line in the log, with the request and Discord's reason, and no file name.
    assert.deepEqual(w.logs, [
      `Share notice: the direct message for request ${made.id} was refused (403, code 50007).`,
    ]);
  });
  // While the reply token works, the card it posts does the calling.
  await world(async (w) => {
    discordFor(w, "dm");
    const made = await postedRequest(w);
    w.wait(5 * MINUTE);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
      "POST /webhooks/900/TOKEN",
      "PATCH /webhooks/900/TOKEN/messages/4000",
    ]);
    assert.deepEqual(w.posts[2]!.body.allowed_mentions, {
      parse: [],
      users: [ada.id],
    });
  });
  // The bot cannot even open the direct message: the same way out.
  await world(async (w) => {
    discordFor(w);
    const open = w.discord;
    w.discord = (url, method) =>
      url.endsWith("/users/@me/channels")
        ? Response.json({ code: 50278, message: "refused" }, { status: 400 })
        : open(url, method);
    const made = await postedRequest(w);
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/300/messages",
      "PATCH /channels/300/messages/4000",
    ]);
    assert.equal(w.logs.length, 1);
  });
});

Deno.test("when nothing can be posted anywhere, the upload still succeeds and the file is on the request page", async () => {
  await world(async (w) => {
    discordFor(w, "dm", "channel", "card");
    const made = await postedRequest(w);
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "secret plans.pdf");
    assert.equal(done.status, 200);
    // The uploader is told to pass the link on.
    assert.equal(done.body.announced, false);
    assert.deepEqual(w.logs, [
      `Share notice: the direct message for request ${made.id} was refused (403, code 50007).`,
      `Share notice: the reply in the channel for request ${made.id} was refused (403, code 50013).`,
      `Share notice: the update of its card for request ${made.id} was refused (403, code 50001).`,
    ]);
    assert.ok(!w.logs.join("\n").includes("secret"));
    const page = await answer(
      await w.call("GET", `/shares/requests/${made.id}?userId=${ada.id}`),
    );
    assert.deepEqual(
      page.body.files.map((file: { id: string }) => file.id),
      [done.body.id],
    );
  });
  // Discord out of reach altogether.
  await world(async (w) => {
    w.botToken = BOT;
    w.discord = () => {
      throw new TypeError("network down");
    };
    const made = await postedRequest(w);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.status, 200);
    assert.equal(done.body.announced, false);
    assert.equal(w.store.storedBytes(), 1024);
    assert.ok(w.logs.every((line) => /was refused \(no answer\)\.$/.test(line)));
  });
  // A request whose card never reached the chat has nothing there to reply under.
  await world(async (w) => {
    discordFor(w, "dm");
    const made = await request(w, { followUp: undefined });
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, false);
    assert.deepEqual(asked(w), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
    ]);
  });
});

Deno.test("a request's first files each bring a message, and later ones are told about together", async () => {
  const files = REQUEST_NOTICES + 3;
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w, { restricted: false });
    w.wait(5 * HOUR);
    const send = async (name: string) => {
      const done = await upload(w, { request: made.id }, ben, bytes(64), name);
      assert.equal(done.status, 200, JSON.stringify(done.body));
      assert.equal(done.body.announced, true);
      w.wait(1000);
    };
    const messages = () =>
      w.posts.filter((post) => post.url.endsWith("/channels/7001/messages"));
    for (let index = 1; index <= REQUEST_NOTICES; index++) await send(`${index}.txt`);
    assert.deepEqual(
      messages().map((post) => lines(post.body)[1]),
      ["**1.txt** · 64 B", "**2.txt** · 64 B", "**3.txt** · 64 B"],
    );
    // The card in the chat keeps count.
    const card = w.posts.findLast((post) => post.method === "PATCH")!.body;
    assert.equal(lines(card).at(-1), `-# ${REQUEST_NOTICES} of ${files} files received.`);
    assert.deepEqual(buttons(card), [["Upload a file", `${SITE}/share?r=${made.id}`]]);

    // Two more come close together: no message of their own.
    await send("4.txt");
    await send("5.txt");
    await w.notices();
    assert.equal(messages().length, REQUEST_NOTICES);
    // The count survives a restart, and goes out once nothing more has come for a while.
    await w.store.settled();
    w.store = w.restart();
    w.wait(NOTICE_QUIET_MS);
    await w.notices();
    assert.equal(messages().length, REQUEST_NOTICES + 1);
    const group = messages().at(-1)!.body;
    assert.deepEqual(group.allowed_mentions, { parse: [] });
    assert.deepEqual(lines(group), [
      "### 2 more files have arrived",
      "They answer your request:",
      "> the minutes from Tuesday",
      "-# The request page lists each file, with its download and when it is deleted.",
    ]);
    assert.deepEqual(buttons(group), [
      ["Open request", `${SITE}/share?m=${made.id}`],
      ["Go to the request", JUMP],
    ]);
    // Told once.
    await w.notices();
    assert.equal(messages().length, REQUEST_NOTICES + 1);

    // The last file closes the request, so there is nothing to wait for.
    await send("6.txt");
    assert.equal(messages().length, REQUEST_NOTICES + 2);
    assert.equal(lines(messages().at(-1)!.body)[0], "### 1 more file has arrived");
    assert.equal(lines(messages().at(-1)!.body)[1], "It answers your request:");
    const closed = w.posts.findLast((post) => post.method === "PATCH")!.body;
    assert.equal(
      lines(closed).at(-1),
      `-# Closed. ${files} files have arrived. Anyone here can download it.`,
    );
    assert.deepEqual(buttons(closed), [["Open request", `${SITE}/share?m=${made.id}`]]);
  }, { requestFiles: files });
  // With direct messages closed, the group goes under the request's card instead.
  await world(async (w) => {
    discordFor(w, "dm");
    const made = await postedRequest(w, { note: "" });
    w.wait(5 * HOUR);
    for (let index = 1; index <= REQUEST_NOTICES + 2; index++) {
      const done = await upload(w, { request: made.id }, ben, bytes(64), `${index}.txt`);
      assert.equal(done.body.announced, true);
    }
    const before = w.posts.length;
    w.wait(NOTICE_QUIET_MS);
    await w.notices();
    assert.deepEqual(asked(w).slice(before), [
      "POST /users/@me/channels",
      "POST /channels/7001/messages",
      "POST /channels/300/messages",
    ]);
    const group = w.posts.at(-1)!.body;
    assert.deepEqual(lines(group), [
      "### 2 more files have arrived",
      "<@100>",
      // No note was given, so the request is named by when it was made.
      `They answer your file request from <t:${Math.floor(Date.UTC(2026, 11, 22, 12) / 1000)}:f>.`,
      "-# The request page lists each file, with its download and when it is deleted.",
    ]);
    assert.deepEqual(group.allowed_mentions, {
      parse: [],
      users: [ada.id],
      replied_user: false,
    });
    assert.equal(group.message_reference.message_id, "4000");
  }, { requestFiles: files });
});

Deno.test("nobody is written to about their own upload", async () => {
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w, { restricted: false });
    w.wait(5 * MINUTE);
    const done = await upload(w, { request: made.id }, ada, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    // The chat gets the file's card and calls nobody. No direct message.
    assert.deepEqual(asked(w), [
      "POST /webhooks/900/TOKEN",
      "PATCH /webhooks/900/TOKEN/messages/4000",
    ]);
    assert.deepEqual(w.posts[0]!.body.allowed_mentions, { parse: [] });
  });
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w, { restricted: false });
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ada, bytes(1024), "minutes.pdf");
    // Nothing went to the chat, so the page shows the link to pass on.
    assert.equal(done.body.announced, false);
    assert.deepEqual(asked(w), ["PATCH /channels/300/messages/4000"]);
  });
  // Their own uploads do not use up the messages other people's files bring.
  await world(async (w) => {
    discordFor(w);
    const made = await postedRequest(w, { restricted: false });
    w.wait(5 * HOUR);
    await upload(w, { request: made.id }, ada, bytes(64), "mine.txt");
    await upload(w, { request: made.id }, ben, bytes(64), "his.txt");
    assert.deepEqual(
      w.posts.filter((post) => post.url.endsWith("/channels/7001/messages"))
        .map((post) => lines(post.body)[1]),
      ["**his.txt** · 64 B"],
    );
  }, { requestFiles: 2 });
});

Deno.test("without a bot token the worker writes to nobody, and a /share upload never brings a direct message", async () => {
  await world(async (w) => {
    const made = await postedRequest(w);
    w.wait(5 * HOUR);
    const done = await upload(w, { request: made.id }, ben, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, false);
    assert.deepEqual(w.posts, []);
    assert.deepEqual(w.logs, []);
  });
  await world(async (w) => {
    discordFor(w);
    const { ticket } = await share(w);
    const done = await upload(w, { ticket }, ada, bytes(1024), "minutes.pdf");
    assert.equal(done.body.announced, true);
    assert.deepEqual(asked(w), ["POST /webhooks/900/TOKEN"]);
  });
});

Deno.test("the notices say what is known, in words that read right, and fit Discord's limits", () => {
  const file = {
    id: "a".repeat(26),
    name: `${"[".repeat(176)}.mkv`,
    size: 2 ** 31,
    expiresAt: 1_800_000_000_000,
    once: false,
    restricted: true,
  };
  const about = {
    id: "b".repeat(26),
    ownerId: "1".repeat(20),
    note: "",
    createdAt: 1_799_000_000_000,
  };
  // Nobody signed in to upload it, no note, and no card in a chat to go back to.
  const bare = arrivalNotice(file, about, SITE);
  assert.deepEqual(lines(bare).slice(2), [
    "From someone with the link.",
    "It answers your file request from <t:1799000000:f>.",
    "-# Deleted <t:1800000000:R>.",
  ]);
  assert.deepEqual(buttons(bare).map(([label]: string[]) => label), [
    "Download",
    "Open request",
  ]);
  const full = { ...about, note: "*".repeat(200), messageUrl: JUMP };
  for (
    const body of [
      arrivalNotice({ ...file, uploaderId: "2".repeat(20), once: true }, full, SITE),
      arrivalGroupNotice(12, full, SITE, true),
      requestCardBody({
        id: about.id,
        ownerId: about.ownerId,
        askedOfId: "2".repeat(20),
        note: full.note,
        maxFileBytes: 2 ** 31,
        closesAt: 1_800_000_000_000,
        restricted: true,
        received: 2,
        maxFiles: 5,
      }, SITE),
    ]
  ) {
    const text = JSON.stringify(body);
    assert.equal(body.flags, V2);
    assert.ok(lines(body).join("\n").length <= 4000);
    for (const [label, url] of buttons(body)) {
      assert.ok(label.length <= 80 && url.length <= 512);
    }
    // A relative time only ever follows a verb.
    for (const found of text.matchAll(/(\S+) <t:\d+:R>/g)) {
      assert.match(found[1]!, /^(Deleted|Closes)$/);
    }
    assert.ok(!text.includes("@everyone"));
  }
});
