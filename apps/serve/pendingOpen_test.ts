import { strict as assert } from "node:assert";
import { PreferencesStore } from "./preferencesStore.ts";
import { addBlock } from "./settingsStore.ts";
import {
  discordAttachmentUrl,
  PENDING_OPEN_MAX_BYTES,
  selectPendingFiles,
  validatePendingOpen,
} from "../mpeg-v/types/pendingOpen.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-handoff-token");
const { handlePendingOpen, PendingOpenStore } = await import(
  "./pendingOpen.ts"
);
const { handleRequest } = await import("./main.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const file = (name = "song.mp3", size = 1000) => ({
  url: `https://cdn.discordapp.com/attachments/1/2/${name}?ex=1&hm=abc`,
  name,
  size,
  contentType: "audio/mpeg",
});
const input = (files = [file()]) => ({
  files,
  source: { guildId: "200", channelId: "300", messageId: "400" },
  skipped: 0,
});

Deno.test("attachment URLs are limited to Discord's attachment hosts and paths", () => {
  for (
    const url of [
      "https://cdn.discordapp.com/attachments/1/2/a.mp3?ex=1",
      "https://media.discordapp.net/attachments/1/2/a.png",
      "https://cdn.discordapp.com/ephemeral-attachments/1/2/a.mp3",
    ]
  ) assert.ok(discordAttachmentUrl(url), url);
  for (
    const url of [
      "http://cdn.discordapp.com/attachments/1/2/a.mp3",
      "https://cdn.discordapp.com.evil.test/attachments/1/2/a",
      "https://cdn.discordapp.com@evil.test/attachments/1/2/a",
      "https://cdn.discordapp.com:444/attachments/1/2/a",
      "https://cdn.discordapp.com/avatars/1/2.png",
      "https://cdn.discordapp.com/attachments/1/2/a/b",
      "https://discord.com/attachments/1/2/a",
      "https://127.0.0.1/attachments/1/2/a",
      "file:///etc/passwd",
      "",
      42,
      `https://cdn.discordapp.com/attachments/1/2/${"a".repeat(5000)}`,
    ]
  ) assert.equal(discordAttachmentUrl(url), undefined, String(url));
});

Deno.test("handoff validation bounds the files, their total size and the source", () => {
  assert.deepEqual(validatePendingOpen(input()), input());
  assert.deepEqual(
    validatePendingOpen({ files: [file()] }),
    { files: [file()], source: {}, skipped: 0 },
  );
  for (
    const value of [
      null,
      [],
      { files: [] },
      { files: Array.from({ length: 11 }, () => file()) },
      { files: [{ ...file(), url: "https://example.com/attachments/1/2/a" }] },
      { files: [{ ...file(), name: "" }] },
      { files: [{ ...file(), name: "../secret" }] },
      { files: [{ ...file(), size: 0 }] },
      { files: [{ ...file(), size: 1.5 }] },
      { files: [{ ...file(), contentType: "text/html\r\nX: 1" }] },
      { files: [file("a", PENDING_OPEN_MAX_BYTES), file("b", 1)] },
      { files: [file()], source: { guildId: "abc" } },
      { files: [file()], source: [] },
      { files: [file()], skipped: -1 },
    ]
  ) assert.throws(() => validatePendingOpen(value), Error);
});

Deno.test("attachments are chosen in order within the count and size budget", () => {
  const attachment = (filename: string, size: number, url?: string) => ({
    filename,
    size,
    url: url ?? `https://cdn.discordapp.com/attachments/1/2/${filename}`,
    contentType: "audio/mpeg",
  });
  const chosen = selectPendingFiles([
    attachment("a.mp3", 60 * 1024 * 1024),
    attachment("big.wav", 80 * 1024 * 1024),
    attachment("b.mp3", 10),
    attachment("elsewhere.mp3", 10, "https://example.com/a.mp3"),
    {
      ...attachment(
        "odd/name.mp3",
        10,
        "https://cdn.discordapp.com/attachments/1/2/odd_name.mp3",
      ),
      contentType: null,
    },
  ]);
  assert.deepEqual(chosen.files.map((item) => item.name), [
    "a.mp3",
    "b.mp3",
    "odd_name.mp3",
  ]);
  assert.equal(chosen.files[2]!.contentType, "");
  assert.equal(chosen.skipped, 2);
  const many = selectPendingFiles(
    Array.from({ length: 12 }, (_, index) => attachment(`${index}.mp3`, 1)),
  );
  assert.equal(many.files.length, 10);
  assert.equal(many.skipped, 2);
  // Whatever is chosen always passes the worker's own validation.
  validatePendingOpen({ ...chosen, source: {} });
});

Deno.test("a handoff is collected once, stays downloadable briefly and then expires", () => {
  const store = new PendingOpenStore(10_000, 3_000);
  const first = store.put("100", input(), 0);
  assert.equal(first.expiresAt, 10_000);
  // A record cannot be fetched by id before its owner has collected it.
  assert.equal(store.get("100", first.id, 1), undefined);
  // A newer handoff replaces the one still waiting.
  const second = store.put("100", input([file("new.mp3")]), 1_000);
  assert.notEqual(second.id, first.id);
  assert.equal(store.size, 1);
  assert.equal(store.claim("101", 2_000), undefined);
  const claimed = store.claim("100", 2_000)!;
  assert.equal(claimed.id, second.id);
  assert.equal(claimed.files[0]!.name, "new.mp3");
  assert.equal(claimed.expiresAt, 5_000);
  assert.equal("claimed" in claimed, false);
  assert.equal(store.claim("100", 2_001), undefined);
  assert.equal(store.get("100", first.id, 2_002), undefined);
  assert.equal(store.get("101", second.id, 2_002), undefined);
  assert.equal(store.get("100", second.id, 4_999)!.id, second.id);
  assert.equal(store.get("100", second.id, 5_000), undefined);
  assert.equal(store.size, 0);
  // Uncollected handoffs expire on their own.
  store.put("100", input(), 0);
  assert.equal(store.claim("100", 10_000), undefined);
  // Removal can be tied to a record id so a newer handoff is not dropped.
  const kept = store.put("100", input(), 20_000);
  assert.equal(store.remove("100", first.id), false);
  assert.equal(store.remove("100", kept.id), true);
  assert.equal(store.remove("100"), false);
});

Deno.test("the handoff store refuses new people when it is full", () => {
  const store = new PendingOpenStore(10_000, 3_000, 2);
  store.put("1", input(), 0);
  store.put("2", input(), 0);
  assert.throws(() => store.put("3", input(), 1), /Too many/);
  // Replacing your own waiting handoff is still allowed.
  store.put("2", input(), 1);
  // Expired records free their place.
  store.put("3", input(), 10_000);
  assert.throws(() => store.put("abc", input(), 0), /Invalid user/);
});

Deno.test("pending-open routes need the service token and follow the claim lifecycle", async () => {
  const database = new PreferencesStore(":memory:");
  const store = new PendingOpenStore();
  const call = (path: string, method = "GET", body?: unknown, ok = true) =>
    handlePendingOpen(
      new Request(`http://worker.example${path}`, {
        method,
        body: body === undefined || method === "GET"
          ? undefined
          : JSON.stringify(body),
      }),
      store,
      () => ok,
      () => database,
    );
  try {
    assert.equal((await call("/pending-open/100", "PUT", input(), false)).status, 401);
    // The public entry point routes here and rejects a missing token.
    assert.equal(
      (await handleRequest(
        new Request("http://worker.example/pending-open/100/claim", {
          method: "POST",
        }),
      )).status,
      401,
    );
    for (
      const [path, method] of [
        ["/pending-open/abc", "PUT"],
        ["/pending-open/100/claim/extra", "POST"],
        ["/pending-open/100/not-a-record-id", "GET"],
      ]
    ) assert.equal((await call(path, method, input())).status, 404, path);
    assert.equal((await call("/pending-open/100", "POST", input())).status, 405);
    assert.equal((await call("/pending-open/100/claim", "GET")).status, 405);
    const invalid = await call("/pending-open/100", "PUT", {
      files: [{ ...file(), url: "https://example.com/a.mp3" }],
    });
    assert.equal(invalid.status, 400);
    assert.match((await invalid.json()).error, /Discord attachment/);
    assert.equal(
      (await (await call("/pending-open/100/claim", "POST")).json()).pending,
      null,
    );

    const saved = await call("/pending-open/100", "PUT", input());
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get("Cache-Control"), "no-store");
    const { id, files, expiresAt } = await saved.json();
    assert.equal(files, 1);
    assert.ok(expiresAt > Date.now());
    assert.equal((await call(`/pending-open/100/${id}`)).status, 404);
    const claimed = await (await call("/pending-open/100/claim", "POST")).json();
    assert.equal(claimed.pending.id, id);
    assert.equal(claimed.pending.userId, "100");
    assert.deepEqual(claimed.pending.source, input().source);
    assert.equal(
      (await (await call("/pending-open/100/claim", "POST")).json()).pending,
      null,
    );
    // Another account cannot read the record, even with its id.
    assert.equal((await call(`/pending-open/101/${id}`)).status, 404);
    const record = await (await call(`/pending-open/100/${id}`)).json();
    assert.equal(record.files[0].url, file().url);
    assert.deepEqual(
      await (await call(`/pending-open/100/${id}`, "DELETE")).json(),
      { removed: true },
    );
    assert.equal((await call(`/pending-open/100/${id}`)).status, 404);

    // Blocked accounts and servers cannot hand files over.
    await addBlock(database, "user", "100", "abuse");
    const blockedUser = await call("/pending-open/100", "PUT", input());
    assert.equal(blockedUser.status, 403);
    assert.match((await blockedUser.json()).error, /terms of service/);
    await addBlock(database, "guild", "200", "abuse");
    assert.equal((await call("/pending-open/101", "PUT", input())).status, 403);
    assert.equal(
      (await call("/pending-open/101", "PUT", { files: [file()] })).status,
      200,
    );
    assert.equal(store.size, 1);
  } finally {
    database.close();
  }
});

Deno.test("a handoff can name a page of the site instead of files, and nothing else", () => {
  const store = new PendingOpenStore();
  const record = store.put("100", { ...input([]), page: "/share?r=abc123" });
  assert.deepEqual([record.files, record.page], [[], "/share?r=abc123"]);
  assert.equal(store.claim("100")?.page, "/share?r=abc123");
  // Neither files nor a page is still nothing to hand over.
  assert.throws(() => validatePendingOpen(input([])), /attachments/);
  for (const page of ["/settings", "https://example.com/share", "//example.com/share", 7]) {
    assert.throws(
      () => validatePendingOpen({ ...input([]), page }),
      /cannot be opened/,
      String(page),
    );
  }
  // With files the page is carried too, and the files are what opens.
  assert.equal(validatePendingOpen({ ...input(), page: "/stats" }).page, "/stats");
});

Deno.test("a handoff can carry the words of a message that has no files", () => {
  const store = new PendingOpenStore();
  const text = { name: "snippet.js", content: "const a = 1;" };
  store.put("100", { ...input([]), text });
  // Handed over once, like files.
  assert.deepEqual(store.claim("100")?.text, text);
  assert.equal(store.claim("100"), undefined);
  for (
    const bad of [
      { name: "../x.txt", content: "a" },
      { name: "a.txt", content: "   " },
      { name: "a.txt", content: "a".repeat(8001) },
      { name: "a.txt" },
      "words",
    ]
  ) {
    assert.throws(
      () => validatePendingOpen({ ...input([]), text: bad }),
      /cannot be opened/,
      JSON.stringify(bad).slice(0, 40),
    );
  }
});
