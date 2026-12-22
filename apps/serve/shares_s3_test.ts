import { strict as assert } from "node:assert";
import { EMPTY_HASH, S3, s3Config, sha256, signedHeaders } from "./s3.ts";
import type { SettingsStore } from "./settingsStore.ts";
import { FakeBucket } from "./s3Fake.ts";
import {
  BucketKeep,
  DiskKeep,
  PIECES_IN_MEMORY,
  shareKeep,
} from "./shareKeep.ts";
import { ShareStore } from "./shareStore.ts";
import {
  SHARE_CHUNK_BYTES,
  shareDefaults,
  type ShareLimits,
  shareText,
} from "../web/utils/core/share.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-share-token");
const { handleShares } = await import("./shares.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

// Made-up settings. Nothing here reaches a real bucket.
const config = {
  endpoint: "https://storage.example",
  region: "us-east-1",
  bucket: "shares-test",
  accessKey: "synthetic-access-key",
  secretKey: "synthetic-secret-key",
};
const SITE = "https://mpeg-v.example";
const ada = { id: "100", name: "Ada" }, ben = { id: "555", name: "Ben" };
const HOUR = 3_600_000;

interface World {
  bucket: FakeBucket;
  store: ShareStore;
  wait(milliseconds: number): void;
  logs: string[];
  call(method: string, path: string, body?: unknown): Promise<Response>;
  /** A second store over the same bucket, as after a restart. */
  restart(): ShareStore;
}
/** The share routes over a store that keeps everything in a bucket held in memory. */
async function world(
  work: (world: World) => Promise<void>,
  limits: Partial<ShareLimits> = {},
) {
  const bucket = new FakeBucket(config);
  let now = Date.UTC(2026, 11, 22, 12);
  const logs: string[] = [];
  const stores: ShareStore[] = [];
  const make = () => {
    const store = new ShareStore(
      // Retries do not wait in tests.
      new BucketKeep(
        new S3(config, bucket.fetch, () => new Date(now), () => Promise.resolve()),
      ),
      { ...shareDefaults, ...limits },
      () => now,
      (message) => logs.push(message),
    );
    stores.push(store);
    return store;
  };
  const state: World = {
    bucket,
    store: make(),
    wait: (milliseconds) => now += milliseconds,
    logs,
    restart: make,
    call: (method, path, body) =>
      handleShares(
        new Request(`http://worker.example${path}`, {
          method,
          ...(body === undefined
            ? {}
            : body instanceof Uint8Array
            ? { body: body as BodyInit }
            : {
              body: JSON.stringify(body),
              headers: { "Content-Type": "application/json" },
            }),
        }),
        {
          store: () => state.store,
          authorized: () => true,
          // Nobody is blocked here, and the real block list is never asked.
          getBlocks: () =>
            ({ getBlock: () => Promise.resolve(undefined) }) as unknown as SettingsStore,
          record: () => {},
          fetcher: (() =>
            Promise.resolve(Response.json({ id: "1", flags: 1 << 15 }))) as typeof fetch,
          botToken: () => undefined,
          log: (message) => logs.push(message),
        },
      ),
  };
  try {
    await work(state);
  } finally {
    for (const store of stores) {
      await store.settled();
      store.close();
    }
  }
}
const answer = async (response: Response) => ({
  status: response.status,
  body: await response.json(),
});
async function share(w: World, body: Record<string, unknown> = {}) {
  const made = await answer(
    await w.call("POST", "/shares", {
      owner: ada,
      guildId: "200",
      channelId: "300",
      site: SITE,
      ...body,
    }),
  );
  assert.equal(made.status, 200, JSON.stringify(made.body));
  return made.body as { id: string; ticket: string };
}
const bytes = (length: number, seed = 7) => {
  const data = new Uint8Array(length);
  for (let index = 0; index < length; index++) data[index] = (index * 31 + seed) % 251;
  return data;
};
const start = (w: World, ticket: string, data: Uint8Array, user = ada) =>
  w.call("POST", "/shares/uploads", {
    ticket,
    user,
    name: "film.mkv",
    size: data.length,
  }).then(answer);
const piece = (w: World, ticket: string, index: number, data: Uint8Array, user = ada) =>
  w.call(
    "PUT",
    `/shares/uploads/${ticket}/${index}?userId=${user.id}`,
    data.slice(index * SHARE_CHUNK_BYTES, (index + 1) * SHARE_CHUNK_BYTES),
  ).then(answer);
const finish = (w: World, ticket: string, user = ada) =>
  w.call("POST", `/shares/uploads/${ticket}/finish`, { userId: user.id }).then(answer);
/** Sends a whole file through the routes, piece by piece, and finishes it. */
async function upload(w: World, ticket: string, data: Uint8Array, user = ada) {
  const started = await start(w, ticket, data, user);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  for (let index = 0; index < started.body.chunks; index++) {
    const sent = await piece(w, started.body.upload, index, data, user);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
  }
  return finish(w, started.body.upload, user);
}
const download = (w: World, id: string, headers: Record<string, string> = {}) =>
  handleShares(
    new Request(`http://worker.example/shares/files/${id}/content`, { headers }),
    { store: () => w.store, authorized: () => true },
  );
const same = async (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && await sha256(a) === await sha256(b);
/** A file of two pieces: one full piece and a little more. */
const twoPieces = () => bytes(SHARE_CHUNK_BYTES + 5);

Deno.test("requests are signed the way the S3 documentation works its examples out", async () => {
  // The account and key of the worked examples in the S3 documentation.
  const example = {
    region: "us-east-1",
    accessKey: "AKIAIOSFODNN7EXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  };
  const now = new Date("2013-05-24T00:00:00Z");
  const signature = async (input: Parameters<typeof signedHeaders>[1]) =>
    (await signedHeaders(example, { ...input, now })).Authorization;
  const read = await signature({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    headers: { Range: "bytes=0-9" },
  });
  assert.equal(
    read,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
      "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
  const write = await signature({
    method: "PUT",
    url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"),
    headers: {
      Date: "Fri, 24 May 2013 00:00:00 GMT",
      "x-amz-storage-class": "REDUCED_REDUNDANCY",
    },
    payloadHash: await sha256("Welcome to Amazon S3."),
  });
  assert.match(
    write,
    /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/,
  );
  const listing = await signature({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"),
  });
  assert.match(
    listing,
    /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/,
  );
  // A query name without a value is signed as "name=".
  const bare = await signature({
    method: "GET",
    url: new URL("https://examplebucket.s3.amazonaws.com/?lifecycle"),
  });
  assert.match(
    bare,
    /Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/,
  );
  assert.equal(await sha256(""), EMPTY_HASH);
});

Deno.test("files go to a bucket only when all of its settings are there", () => {
  const env = (values: Record<string, string>) => (name: string) => values[name];
  // Nothing set: the directory on this machine, as before.
  assert.equal(s3Config(env({})), undefined);
  assert.ok(shareKeep(env({ SHARE_DIR: "somewhere" })) instanceof DiskKeep);
  const all = {
    SHARE_S3_ENDPOINT: "https://storage.example/",
    SHARE_S3_BUCKET: "shares-test",
    SHARE_S3_ACCESS_KEY: "synthetic-access-key",
    SHARE_S3_SECRET_KEY: "synthetic-secret-key",
  };
  assert.deepEqual(s3Config(env(all)), {
    endpoint: "https://storage.example/",
    region: "us-east-1",
    bucket: "shares-test",
    accessKey: "synthetic-access-key",
    secretKey: "synthetic-secret-key",
  });
  assert.equal(s3Config(env({ ...all, SHARE_S3_REGION: "eu-west-1" }))!.region, "eu-west-1");
  const kept = shareKeep(env({ ...all, SHARE_DIR: "somewhere" }));
  assert.ok(kept instanceof BucketKeep);
  assert.equal(kept.place, "the bucket shares-test at https://storage.example/");
  // Half a set-up must not quietly keep files somewhere else.
  const { SHARE_S3_SECRET_KEY: _secret, ...partly } = all;
  assert.throws(
    () => shareKeep(env(partly)),
    /only partly set up: SHARE_S3_SECRET_KEY is missing\.$/,
  );
  assert.throws(
    () => s3Config(env({ SHARE_S3_BUCKET: "shares-test" })),
    /SHARE_S3_ENDPOINT, SHARE_S3_ACCESS_KEY, SHARE_S3_SECRET_KEY are missing\.$/,
  );
  assert.throws(() => s3Config(env({ SHARE_S3_REGION: "eu-west-1" })), /partly set up/);
  assert.throws(
    () => s3Config(env({ ...all, SHARE_S3_ENDPOINT: "storage.example" })),
    /SHARE_S3_ENDPOINT must be an address/,
  );
  assert.throws(
    () => s3Config(env({ ...all, SHARE_S3_BUCKET: "Not A Bucket" })),
    /SHARE_S3_BUCKET must be the name of a bucket/,
  );
  // The message names variables, never their values.
  try {
    s3Config(env({ ...partly, SHARE_S3_ENDPOINT: "storage.example", SHARE_S3_SECRET_KEY: "x" }));
    assert.fail("A bad address was accepted.");
  } catch (error) {
    assert.doesNotMatch((error as Error).message, /synthetic-access-key/);
  }
});

Deno.test("a file's pieces become one upload in parts, and the bucket then holds the whole file", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w);
    const data = twoPieces();
    const done = await upload(w, ticket, data);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.id, id);
    // One upload in parts: started, two parts, put together.
    assert.deepEqual(
      w.bucket.calls.filter((call) => call.includes(`files/${id}`)).map((call) =>
        call.replace(/uploadId=[^&]+/, "uploadId=…")
      ).filter((call) => !call.startsWith("HEAD")),
      [
        `POST files/${id}?uploads=`,
        `PUT files/${id}?partNumber=1&uploadId=…`,
        `PUT files/${id}?partNumber=2&uploadId=…`,
        `POST files/${id}?uploadId=…`,
      ],
    );
    assert.ok(await same(w.bucket.objects.get(`files/${id}`)!, data));
    assert.equal(w.bucket.uploads.size, 0);
    await w.store.settled();
    // The facts sit beside it, so nothing is on this machine.
    assert.deepEqual([...w.bucket.objects.keys()].sort(), [
      `facts/${id}.json`,
      "facts/ledger.json",
      `files/${id}`,
    ].sort());
    const facts = JSON.parse(
      new TextDecoder().decode(w.bucket.objects.get(`facts/${id}.json`)),
    );
    assert.equal(facts.state, "ready");
    // What was only needed to put the file together is not kept.
    assert.equal(facts.upload, undefined);
    assert.equal(facts.parts, undefined);

    const whole = await download(w, id);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("content-length"), String(data.length));
    assert.ok(await same(new Uint8Array(await whole.arrayBuffer()), data));
    // A part of it comes from the bucket as that part, across the join of the two pieces.
    const from = SHARE_CHUNK_BYTES - 3, to = SHARE_CHUNK_BYTES + 2;
    const part = await download(w, id, { Range: `bytes=${from}-${to}` });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), `bytes ${from}-${to}/${data.length}`);
    assert.deepEqual(new Uint8Array(await part.arrayBuffer()), data.slice(from, to + 1));
    assert.ok(w.bucket.calls.includes(`GET files/${id}`));
  });
});

Deno.test("a piece sent again replaces the one before it, and a piece of the wrong size is stored nowhere", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w);
    const data = twoPieces();
    const started = await start(w, ticket, data);
    const key = started.body.upload as string;
    const parts = () => [...w.bucket.uploads.values()][0]!.parts;
    // Too short and too long: refused before anything is sent on.
    const short = await answer(
      await w.call("PUT", `/shares/uploads/${key}/0?userId=100`, data.slice(0, 1000)),
    );
    assert.deepEqual([short.status, short.body.code], [400, "size"]);
    const long = await answer(
      await w.call("PUT", `/shares/uploads/${key}/1?userId=100`, data.slice(0, 1000)),
    );
    assert.deepEqual([long.status, long.body.code], [409, "order"]);
    assert.equal(parts().size, 0);

    assert.equal((await piece(w, key, 0, data)).status, 200);
    const first = parts().get(1)!.tag;
    // The answer was lost, say: the same piece comes again, with other bytes this time.
    const again = bytes(SHARE_CHUNK_BYTES + 5, 99);
    assert.equal((await piece(w, key, 0, again)).status, 200);
    assert.notEqual(parts().get(1)!.tag, first);
    assert.equal((await piece(w, key, 1, again)).status, 200);
    assert.equal((await finish(w, key)).status, 200);
    // The file is made of the pieces as they were last sent.
    assert.ok(await same(w.bucket.objects.get(`files/${id}`)!, again));
  });
});

Deno.test("a piece the storage does not take is tried again, and then the browser is told to send it again", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w);
    const data = twoPieces();
    const key = (await start(w, ticket, data)).body.upload as string;
    // The storage fails twice and then works: nobody notices.
    let failures = 2;
    w.bucket.fail = (call) =>
      call.startsWith("PUT files/") && failures-- > 0 ? 503 : undefined;
    assert.equal((await piece(w, key, 0, data)).status, 200);
    assert.equal(w.bucket.calls.filter((call) => call.includes("partNumber=1")).length, 3);

    // It stays away: the piece is refused in a way that asks for it again.
    w.bucket.fail = (call) => call.startsWith("PUT files/") ? "down" : undefined;
    const lost = await answer(
      await w.call(
        "PUT",
        `/shares/uploads/${key}/1?userId=100`,
        data.slice(SHARE_CHUNK_BYTES),
      ),
    );
    assert.deepEqual([lost.status, lost.body.code], [503, "retry"]);
    assert.ok(w.logs.some((line) => /could not be stored/.test(line)));
    // No key and no address in what is logged.
    assert.ok(!w.logs.some((line) => /synthetic-secret-key|synthetic-access-key/.test(line)));
    w.bucket.fail = undefined;
    assert.equal((await piece(w, key, 1, data)).status, 200);

    // Putting it together fails once: nothing is lost, and asking again works.
    w.bucket.fail = (call) => call.startsWith("POST files/") ? 500 : undefined;
    const failed = await finish(w, key);
    assert.deepEqual([failed.status, failed.body.error], [503, shareText.unavailable]);
    w.bucket.fail = undefined;
    const done = await finish(w, key);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.ok(await same(w.bucket.objects.get(`files/${id}`)!, data));
  });
});

Deno.test("finishing twice at the same moment makes one file and one card", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w, {
      followUp: { applicationId: "900", token: "synthetic-interaction-token" },
    });
    const data = twoPieces();
    const key = (await start(w, ticket, data)).body.upload as string;
    await piece(w, key, 0, data);
    await piece(w, key, 1, data);
    const [one, two] = await Promise.all([finish(w, key), finish(w, key)]);
    assert.deepEqual([one.status, two.status], [200, 200]);
    assert.deepEqual(one.body.id, id);
    assert.equal(
      w.bucket.calls.filter((call) => call.startsWith(`POST files/${id}?uploadId`)).length,
      1,
    );
    // The answer that got lost can still be asked for.
    assert.equal((await finish(w, key)).body.id, id);
  });
});

Deno.test("deleting, expiry, the first download and a take-down all remove the object from the bucket", async () => {
  await world(async (w) => {
    const stored = async (options: Record<string, unknown> = {}, owner = ada) => {
      const { id, ticket } = await share(w, { owner, ...options });
      assert.equal((await upload(w, ticket, bytes(2000), owner)).status, 200);
      assert.ok(w.bucket.objects.has(`files/${id}`));
      return id;
    };
    const gone = async (id: string) => {
      await w.store.settled();
      assert.ok(!w.bucket.objects.has(`files/${id}`), "the bytes are still there");
      assert.ok(!w.bucket.objects.has(`facts/${id}.json`), "the facts are still there");
      assert.equal((await download(w, id)).status, 410);
    };
    // Deleted by its sender.
    const deleted = await stored();
    assert.equal((await w.call("DELETE", `/shares/files/${deleted}?userId=555`)).status, 403);
    assert.ok(w.bucket.objects.has(`files/${deleted}`));
    assert.equal((await w.call("DELETE", `/shares/files/${deleted}?userId=100`)).status, 200);
    await gone(deleted);

    // Taken down by the operator.
    const reported = await stored();
    assert.equal((await w.call("DELETE", `/shares/admin/${reported}`)).status, 200);
    await gone(reported);

    // Downloaded once, to the end.
    const once = await stored({ once: true });
    const cut = await download(w, once, { Range: "bytes=0-99" });
    await cut.arrayBuffer();
    await w.store.settled();
    assert.ok(w.bucket.objects.has(`files/${once}`));
    const rest = await download(w, once, { Range: "bytes=100-1999" });
    await rest.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await gone(once);

    // Out of time, with nobody asking for it.
    const late = await stored({ lifetime: "1h" }, ben);
    w.wait(HOUR + 1);
    await w.store.sweep();
    await gone(late);
    await w.store.settled();
    assert.deepEqual(
      [...w.bucket.objects.keys()].filter((key) => key.startsWith("files/")),
      [],
    );
  });
});

Deno.test("an upload that is cancelled or left unfinished is given up in the bucket too", async () => {
  await world(async (w) => {
    const data = twoPieces();
    const cancelled = await share(w);
    const key = (await start(w, cancelled.ticket, data)).body.upload as string;
    await piece(w, key, 0, data);
    assert.equal(w.bucket.uploads.size, 1);
    assert.equal((await w.call("DELETE", `/shares/uploads/${key}?userId=100`)).status, 200);
    await w.store.settled();
    assert.equal(w.bucket.uploads.size, 0);
    // The link can be used again, and starts a new upload in parts.
    assert.equal((await start(w, cancelled.ticket, data)).status, 200);
    assert.equal(w.bucket.uploads.size, 1);
    // Starting over on the same link gives the earlier one up.
    const before = [...w.bucket.uploads.keys()][0];
    assert.equal((await start(w, cancelled.ticket, data)).status, 200);
    assert.deepEqual(w.bucket.uploads.size, 1);
    assert.notEqual([...w.bucket.uploads.keys()][0], before);

    // Nothing arrives for a while: the upload and its place go.
    w.wait(shareDefaults.stalledMinutes * 60_000 + 1);
    await w.store.sweep();
    await w.store.settled();
    assert.equal(w.bucket.uploads.size, 0);
    assert.deepEqual([...w.bucket.objects.keys()], ["facts/ledger.json"]);
  });
});

Deno.test("a restart reads everything back from the bucket and clears what belongs to nothing", async () => {
  await world(async (w) => {
    const data = twoPieces();
    const kept = await share(w);
    assert.equal((await upload(w, kept.ticket, data)).status, 200);
    // Half an upload, to be carried on after the restart.
    const half = await share(w);
    const key = (await start(w, half.ticket, data)).body.upload as string;
    assert.equal((await piece(w, key, 0, data)).status, 200);
    // A file whose bytes went missing behind the store's back.
    const lost = await share(w);
    assert.equal((await upload(w, lost.ticket, bytes(900))).status, 200);
    await w.store.settled();
    w.bucket.objects.delete(`files/${lost.id}`);
    // Bytes without facts, an upload nothing refers to, and other people's things.
    const stray = "b".repeat(26);
    w.bucket.objects.set(`files/${stray}`, bytes(10));
    w.bucket.uploads.set("upload-of-nobody", { key: `files/${stray}`, parts: new Map() });
    w.bucket.objects.set("facts/README.txt", bytes(3));
    w.bucket.objects.set("other/thing", bytes(3));

    const next = w.restart();
    const swept = await next.open();
    await next.settled();
    assert.deepEqual(swept, { expired: 0, unfinished: 0, orphans: 3 });
    assert.deepEqual([...w.bucket.objects.keys()].sort(), [
      "facts/README.txt",
      `facts/${half.id}.json`,
      `facts/${kept.id}.json`,
      "facts/ledger.json",
      `files/${kept.id}`,
      "other/thing",
    ].sort());
    assert.deepEqual([...w.bucket.uploads.keys()].length, 1);

    w.store = next;
    // What was kept still downloads, and the half upload goes on where it stopped.
    assert.ok(
      await same(new Uint8Array(await (await download(w, kept.id)).arrayBuffer()), data),
    );
    assert.equal((await piece(w, key, 1, data)).status, 200);
    assert.equal((await finish(w, key)).status, 200);
    assert.ok(await same(w.bucket.objects.get(`files/${half.id}`)!, data));
    assert.equal(w.bucket.uploads.size, 0);
  });
});

Deno.test("while the storage is away nothing is lost, and what could not be deleted is deleted later", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w);
    assert.equal((await upload(w, ticket, bytes(2000))).status, 200);
    w.bucket.fail = () => "down";
    // A download says to try later, and the file is not given up as gone.
    const away = await download(w, id);
    assert.equal(away.status, 503);
    await away.body?.cancel();
    // Deleting takes effect at once for everyone, even though the bucket did not hear it.
    assert.equal((await w.call("DELETE", `/shares/files/${id}?userId=100`)).status, 200);
    await w.store.settled();
    assert.ok(w.bucket.objects.has(`files/${id}`));
    w.bucket.fail = undefined;
    assert.equal((await download(w, id)).status, 410);
    // The next sweep finishes the job.
    await w.store.sweep();
    await w.store.settled();
    assert.ok(!w.bucket.objects.has(`files/${id}`));
    assert.ok(!w.bucket.objects.has(`facts/${id}.json`));

    // A new upload cannot start while it is away, and nothing is set aside for it.
    const next = await share(w);
    w.bucket.fail = () => "down";
    const refused = await start(w, next.ticket, bytes(500));
    assert.deepEqual([refused.status, refused.body.error], [503, shareText.unavailable]);
    assert.equal(w.store.storedBytes(), 0);
    w.bucket.fail = undefined;
    assert.equal((await upload(w, next.ticket, bytes(500))).status, 200);
  });
});

Deno.test("a bucket that cannot be opened leaves file sharing unavailable, and says why without the keys", async () => {
  const bucket = new FakeBucket(config);
  // The wrong secret: every request is refused.
  const store = new ShareStore(
    new BucketKeep(new S3({ ...config, secretKey: "another-secret" }, bucket.fetch)),
    shareDefaults,
  );
  await assert.rejects(
    () => store.open(),
    (error: Error) => {
      assert.match(error.message, /^Object storage answered 403 SignatureDoesNotMatch/);
      assert.doesNotMatch(error.message, /another-secret|synthetic/);
      return true;
    },
  );
  store.close();
});

Deno.test("listings longer than one page are read to the end", async () => {
  const bucket = new FakeBucket(config);
  bucket.pageSize = 2;
  const s3 = new S3(config, bucket.fetch);
  for (const name of ["a", "b", "c", "d", "e"]) await s3.put(`facts/${name}`, name);
  await s3.put("files/x", "bytes");
  assert.deepEqual(
    (await s3.list("facts/")).map((object) => [object.key, object.size]),
    [["facts/a", 1], ["facts/b", 1], ["facts/c", 1], ["facts/d", 1], ["facts/e", 1]],
  );
  const ids = [];
  for (const name of ["p", "q", "r"]) ids.push(await s3.startUpload(`files/${name}`));
  assert.deepEqual(
    (await s3.uploads("files/")).map((upload) => upload.uploadId).sort(),
    [...ids].sort(),
  );
  assert.equal(bucket.calls.filter((call) => call.includes("list-type=2")).length, 3);
  // Reading and removing what is not there is not an error.
  assert.equal(await s3.text("facts/none"), undefined);
  assert.equal(await s3.size("facts/none"), undefined);
  await s3.remove("facts/none");
  await s3.abortUpload("files/none", "upload-none");
  assert.equal(await s3.text("facts/c"), "c");
  assert.equal(await s3.size("files/x"), 5);
});

Deno.test("a report is one small object in the bucket, and the operator can read them back", async () => {
  await world(async (w) => {
    const { id, ticket } = await share(w);
    assert.equal((await upload(w, ticket, bytes(2000))).status, 200);
    const sent = await w.call("POST", `/shares/files/${id}/report`, {
      reason: "malware",
      detail: "pretends to be a film",
      from: "visitor-1",
    });
    assert.equal(sent.status, 200);
    await w.store.settled();
    const keys = [...w.bucket.objects.keys()].filter((key) => key.startsWith("reports/"));
    assert.equal(keys.length, 1);
    assert.match(keys[0]!, /^reports\/\d{15}-[a-z2-7]{8}\.json$/);
    const overview = await (await w.call("GET", "/shares/admin")).json();
    assert.equal(overview.reports.length, 1);
    assert.deepEqual(
      [overview.reports[0].shareId, overview.reports[0].reason, overview.reports[0].uploaderId],
      [id, "malware", "100"],
    );
    // The operator's view shows nothing that could be used to upload or to post.
    assert.doesNotMatch(JSON.stringify(overview), /ticket|upload-\d|followUp/);
  });
});

Deno.test("only a few pieces are held in memory at once on their way to the bucket", async () => {
  const bucket = new FakeBucket(config);
  // The bucket takes its time with every part, so pieces pile up.
  let inFlight = 0, most = 0;
  const release: (() => void)[] = [];
  const real = bucket.fetch;
  bucket.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (init?.method !== "PUT") return real(input, init);
    most = Math.max(most, ++inFlight);
    await new Promise<void>((resolve) => release.push(resolve));
    inFlight--;
    return real(input, init);
  }) as typeof fetch;
  const keep = new BucketKeep(new S3(config, bucket.fetch));
  const ids = Array.from({ length: PIECES_IN_MEMORY + 3 }, (_, index) =>
    String.fromCharCode(97 + index).repeat(26));
  const handles = await Promise.all(ids.map((id) => keep.begin(id)));
  const sending = ids.map((id, index) =>
    keep.writePiece(
      { id, handle: handles[index], index: 0, length: 4 },
      new Response(bytes(4)).body!,
      () => {},
    )
  );
  // Let everything that can start, start.
  for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(most, PIECES_IN_MEMORY);
  // The ones that waited start only once an earlier one is through.
  let through = false;
  const all = Promise.all(sending).then(() => through = true);
  while (!through) {
    release.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  await all;
  assert.equal(most, PIECES_IN_MEMORY);
  assert.equal(
    [...bucket.uploads.values()].filter((upload) => upload.parts.size === 1).length,
    ids.length,
  );
});
