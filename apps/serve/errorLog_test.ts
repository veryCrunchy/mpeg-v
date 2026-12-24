import { strict as assert } from "node:assert";
import {
  cleanReport,
  describeError,
  errorMark,
  scrub,
} from "../web/utils/core/errorReport.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-error-token");
const { areaOf, ErrorLog, errorLogCollection, handleErrors } = await import(
  "./errorLog.ts"
);
type ErrorRow = import("./errorLog.ts").ErrorRow;
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const report = (more: Record<string, unknown> = {}) => ({
  app: "bot",
  area: "/share",
  name: "TypeError",
  message: "Cannot read properties of undefined (reading 'id')",
  ...more,
});

Deno.test("nothing secret or personal survives in a report", () => {
  // Three dotted parts, as a bot token has. Put together here so that no
  // token-shaped text sits in this file.
  const madeUpToken = ["A".repeat(24), "GabcdE", "b".repeat(30)].join(".");
  const dirty = [
    "fetch failed for https://cdn.discordapp.com/attachments/123456/789012/my-private-song.mp3?ex=6a&is=6b&hm=abcdef",
    `Authorization: Bot ${madeUpToken}`,
    "Bearer synthetic-service-token-123",
    "POST /webhooks/123456789012345678/aW50ZXJhY3Rpb246MTIzNDU2Nzg5MDEyMzQ1Njc4OQ failed",
    "https://media.discordapp.net/ephemeral-attachments/1/2/holiday photo.png",
  ].join("\n");
  const clean = scrub(dirty);
  for (
    const gone of [
      "my-private-song",
      "hm=abcdef",
      madeUpToken,
      "A".repeat(24),
      "synthetic-service-token",
      "aW50ZXJhY3Rpb2",
      "holiday",
    ]
  ) assert.ok(!clean.includes(gone), gone);
  // What helps to understand the error is still there.
  assert.match(
    clean,
    /cdn\.discordapp\.com\/attachments\/123456\/789012\/\[file\]/,
  );
  assert.match(clean, /\/webhooks\/1078035315568164874\/\[removed\]/);

  const kept = cleanReport(report({
    message: dirty,
    detail: "x".repeat(9000),
    context: {
      tool: "audio",
      size: 12,
      big: true,
      nested: { no: 1 },
      link: "https://example.test/a?token=secret-value",
    },
    userId: "333333333333333333",
    guildId: "not an id",
    extra: "ignored",
  }));
  assert.ok(!kept.message.includes("my-private-song"));
  assert.equal(kept.detail?.length, 6000);
  assert.deepEqual(kept.context, {
    tool: "audio",
    size: 12,
    big: true,
    link: "https://example.test/a?[removed]",
  });
  assert.equal(kept.userId, "333333333333333333");
  assert.equal(kept.guildId, undefined);
  assert.ok(!("extra" in kept));

  for (
    const bad of [
      null,
      "text",
      [],
      {},
      report({ app: "phone" }),
      report({ message: "" }),
    ]
  ) {
    assert.throws(() => cleanReport(bad));
  }
});

Deno.test("an error says what it is, with Discord's own words where there are any", () => {
  const plain = describeError(new TypeError("no such thing"));
  assert.equal(plain.name, "TypeError");
  assert.equal(plain.message, "no such thing");
  assert.match(plain.detail ?? "", /TypeError: no such thing/);

  const discord = describeError(
    Object.assign(new Error("API_Forbidden_50013"), {
      metadata: { detail: "Missing Permissions 50013", status: 403 },
    }),
  );
  assert.equal(
    discord.message,
    "API_Forbidden_50013: Missing Permissions 50013",
  );
  assert.equal(discord.code, "403");
  assert.deepEqual(describeError("just text"), {
    name: "Thrown",
    message: "just text",
  });
  assert.equal(describeError({ a: 1 }).message, '{"a":1}');
});

Deno.test("the same error has the same mark whatever numbers it names", () => {
  const one = errorMark(
    cleanReport(report({ message: "Share 1234 not found after 30 s" })),
  );
  const two = errorMark(
    cleanReport(report({ message: "Share 98 not found after 5 s" })),
  );
  assert.equal(one, two);
  assert.match(one, /^[0-9a-f]{16}$/);
  assert.notEqual(
    one,
    errorMark(
      cleanReport(
        report({ area: "/request", message: "Share 1 not found after 3 s" }),
      ),
    ),
  );
  assert.notEqual(
    one,
    errorMark(
      cleanReport(
        report({ app: "web", message: "Share 1 not found after 3 s" }),
      ),
    ),
  );
});

Deno.test("an error that keeps happening is one row for every ten minutes, with a count", async () => {
  const rows: ErrorRow[] = [];
  const log = new ErrorLog((row) => (rows.push(row), true));
  const t = 1_800_000_000_000, minute = 60_000;

  assert.equal(await log.report(report(), t), true);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 1);
  assert.equal(rows[0].app, "bot");
  assert.equal(rows[0].area, "/share");
  assert.equal(rows[0].created_at, new Date(t).toISOString());
  assert.equal(rows[0].detail, null);
  // Every column of the collection is filled in, and nothing else.
  assert.deepEqual(
    Object.keys(rows[0]).sort(),
    errorLogCollection.columns.map((column) => column.name).sort(),
  );

  // Four more in the same ten minutes: counted, not written.
  for (let i = 1; i <= 4; i++) {
    assert.equal(
      await log.report(
        report({ userId: "444444444444444444" }),
        t + i * minute,
      ),
      false,
    );
  }
  // Another error is its own row at once.
  assert.equal(
    await log.report(report({ area: "/request" }), t + 5 * minute),
    true,
  );
  assert.equal(rows.length, 2);

  await log.flush(t + 9 * minute);
  assert.equal(rows.length, 2);
  await log.flush(t + 10 * minute);
  assert.equal(rows.length, 3);
  assert.equal(rows[2].count, 4);
  assert.equal(rows[2].mark, rows[0].mark);
  // The row carries the latest of them.
  assert.equal(rows[2].user_id, "444444444444444444");

  // Quiet since: nothing more is written, and the next one starts afresh.
  await log.flush(t + 30 * minute);
  assert.equal(rows.length, 3);
  assert.equal(await log.report(report(), t + 31 * minute), true);
  assert.equal(rows.at(-1)?.count, 1);
});

Deno.test("a flood of different errors stops at the limit and a failed write never throws", async () => {
  const rows: ErrorRow[] = [];
  const log = new ErrorLog((row) => (rows.push(row), true), {
    window: 600_000,
    most: 3,
  });
  const t = 1_800_000_000_000;
  for (let i = 0; i < 10; i++) {
    await log.report(report({ area: `/command-${"abcdefghij"[i]}` }), t + i);
  }
  assert.equal(rows.length, 3);
  // Room again once the ten minutes have passed.
  assert.equal(await log.report(report({ area: "/later" }), t + 600_001), true);

  const failing = new ErrorLog(() => {
    throw new Error("CMS is down");
  });
  assert.equal(await failing.report(report(), t), false);
});

Deno.test("reports from the bot and the website need the service token and a real report", async () => {
  const rows: ErrorRow[] = [];
  const log = new ErrorLog((row) => (rows.push(row), true));
  const post = (
    body: unknown,
    authorization = "Bearer synthetic-error-token",
  ) =>
    new Request("http://worker.example/errors", {
      method: "POST",
      headers: {
        Authorization: authorization,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await handleErrors(post(report(), "Bearer wrong"), log, () => true))
      .status,
    401,
  );
  assert.equal(
    (await handleErrors(post({ app: "bot" }), log, () => true)).status,
    400,
  );
  assert.equal(
    (await handleErrors(
      new Request("http://worker.example/errors", {
        headers: { Authorization: "Bearer synthetic-error-token" },
      }),
      log,
      () => true,
    )).status,
    405,
  );
  assert.equal(rows.length, 0);

  const kept = await handleErrors(
    post(report({ userId: "333333333333333333" })),
    log,
    () => true,
  );
  assert.deepEqual(await kept.json(), { kept: true });
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, "333333333333333333");

  // A worker that keeps no records says so and writes nothing.
  const off = await handleErrors(
    post(report({ area: "/other" })),
    log,
    () => false,
  );
  assert.deepEqual(await off.json(), { kept: false });
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(rows.length, 1);
});

Deno.test("a request is named by its route, without the IDs in its address", () => {
  const area = (method: string, path: string) =>
    areaOf(new Request(`http://worker.example${path}`, { method }));
  assert.equal(area("POST", "/generate"), "POST /generate");
  assert.equal(
    area("GET", "/metrics/user/1078035315568164874"),
    "GET /metrics/user/:id",
  );
  assert.equal(
    area("PUT", "/shares/3f2a9c1e-7b64-4d0e-9a51-0c2d8e6f7a1b/upload?part=2"),
    "PUT /shares/:id/upload",
  );
  assert.equal(area("GET", "/rooms/ab12cd34/state"), "GET /rooms/:id/state");
});
