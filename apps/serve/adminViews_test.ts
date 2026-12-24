import { strict as assert } from "node:assert";
import { heavyFlags, heavyLimits } from "../web/utils/core/admin.ts";

const previous = {
  token: Deno.env.get("API_TOKEN"),
  api: Deno.env.get("API"),
};
Deno.env.set("API_TOKEN", "synthetic-admin-token");
Deno.env.set("API", "https://cms.example");
const {
  cmsRows,
  handleAdmin,
  loadErrors,
  loadInstalls,
  loadShares,
  loadUsage,
} = await import("./adminViews.ts");
if (previous.token === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previous.token);
const withApi = async <T>(work: () => Promise<T>) => {
  const before = Deno.env.get("API");
  Deno.env.set("API", "https://cms.example");
  try {
    return await work();
  } finally {
    if (before === undefined) Deno.env.delete("API");
    else Deno.env.set("API", before);
  }
};

type Row = Record<string, unknown>;
/** A CMS that answers each question with what `rows` gives for it, and keeps the questions. */
function cms(rows: (collection: string, query: URLSearchParams) => Row[]) {
  const asked: { collection: string; query: URLSearchParams }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const collection = url.pathname.split("/").at(-1)!;
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer synthetic-admin-token",
    );
    asked.push({ collection, query: url.searchParams });
    return Promise.resolve(Response.json({ data: rows(collection, url.searchParams) }));
  }) as typeof fetch;
  return { fetcher, asked };
}
const noBlocks = { listBlocks: () => Promise.resolve([]) };
const now = Date.UTC(2026, 11, 24, 15, 30);

Deno.test("heavy use is marked from the stated limits, with higher marks for servers", () => {
  const quiet = { count: 20, inputBytes: 1024, share: 0.5 };
  assert.deepEqual(heavyFlags("day", "user", quiet), []);
  assert.deepEqual(
    heavyFlags("day", "user", { ...quiet, count: heavyLimits.day.jobs }),
    ["200 or more jobs in a day", "50% of all jobs"],
  );
  // The same use by a whole server is ordinary.
  assert.deepEqual(
    heavyFlags("day", "guild", {
      count: heavyLimits.day.jobs,
      inputBytes: heavyLimits.day.bytes,
      share: 0.05,
    }),
    [],
  );
  assert.deepEqual(
    heavyFlags("week", "user", {
      count: 10,
      inputBytes: heavyLimits.week.bytes,
      share: 0,
    }),
    ["20 GB or more sent in"],
  );
});

Deno.test("usage is counted per day with empty days filled in, and heavy use is marked", () =>
  withApi(async () => {
    const { fetcher, asked } = cms((collection, query) => {
      assert.equal(collection, "conversion_logs");
      const groups = query.getAll("groupBy[]");
      if (groups.includes("day(date_created)")) {
        return [{
          date_created_year: 2026,
          date_created_month: 12,
          date_created_day: 23,
          count: { id: "7" },
        }, {
          date_created_year: 2026,
          date_created_month: 12,
          date_created_day: 24,
          count: { id: 3 },
        }];
      }
      if (groups[0] === "tool") {
        return [{ tool: "audio-to-video", count: { id: 9 } }, {
          tool: "recognise",
          count: { id: 1 },
        }];
      }
      if (groups[0] === "type") return [{ type: "menu", count: { id: 10 } }];
      if (groups[0] === "audio_format") {
        return [{ audio_format: "none", count: { id: 4 } }, {
          audio_format: "mp3",
          count: { id: 6 },
        }];
      }
      if (groups[0] === "user_id") {
        return [{
          user_id: "111111111111111111",
          count: { id: 250 },
          sum: { input_size: "1000", conversion_time: "5000" },
        }, {
          user_id: "222222222222222222",
          count: { id: 4 },
          sum: { input_size: 10, conversion_time: 20 },
        }];
      }
      if (groups[0] === "guild_id") {
        assert.equal(query.get("filter[guild_id][_neq]"), "DM");
        return [{
          guild_id: "333333333333333333",
          count: { id: 250 },
          sum: { input_size: 0, conversion_time: 0 },
        }];
      }
      if (query.has("aggregate[countDistinct]")) {
        return [{
          count: { id: 10 },
          sum: { input_size: 2048, output_size: 1024, conversion_time: 900 },
          countDistinct: { user_id: 4, guild_id: 2 },
        }];
      }
      return [{ count: { id: 500 } }];
    });
    const blocked = {
      listBlocks: () =>
        Promise.resolve([{
          scope: "user" as const,
          id: "222222222222222222",
          reason: "spam",
          createdAt: 1,
        }]),
    };
    const usage = await loadUsage(3, blocked, fetcher, now);
    assert.equal(usage.from, "2026-12-22");
    assert.deepEqual(usage.days, [
      { key: "2026-12-22", count: 0 },
      { key: "2026-12-23", count: 7 },
      { key: "2026-12-24", count: 3 },
    ]);
    assert.equal(usage.total, 10);
    assert.equal(usage.people, 4);
    assert.equal(usage.inputBytes, 2048);
    assert.deepEqual(usage.formats, [{ key: "mp3", count: 6 }]);
    assert.deepEqual(usage.heavy.map((window) => window.key), ["day", "week"]);
    const [first, second] = usage.heavy[0]!.users;
    assert.equal(first!.share, 0.5);
    assert.deepEqual(first!.flags, ["200 or more jobs in a day", "50% of all jobs"]);
    assert.equal(first!.blocked, false);
    assert.deepEqual(second!.flags, []);
    assert.equal(second!.blocked, true);
    // 250 jobs is ordinary for a server, but half of everything is not.
    assert.deepEqual(usage.heavy[0]!.guilds[0]!.flags, ["50% of all jobs"]);
    // Every question is limited to the days asked for or to its own period.
    assert.ok(asked.every(({ query }) => query.has("filter[date_created][_gte]")));
  }));

Deno.test("servers and accounts added and removed are told apart per day", () =>
  withApi(async () => {
    const { fetcher } = cms((_collection, query) => {
      if (query.has("aggregate[min]")) {
        return [{ min: { date_installed: "2023-10-05T10:00:00.000Z" } }];
      }
      if (query.has("groupBy[]")) {
        const day = (is_install: boolean, is_user: boolean, count: number) => ({
          date_installed_year: 2026,
          date_installed_month: 12,
          date_installed_day: 24,
          is_install,
          is_user,
          count: { id: count },
        });
        return [
          day(true, false, 5),
          day(false, false, 2),
          day(true, true, 4),
          day(false, true, 1),
        ];
      }
      return [{
        date_installed: "2026-12-24T12:00:00.000Z",
        is_install: false,
        is_user: false,
        guild_id: "333333333333333333",
        user_id: null,
      }, {
        date_installed: "2026-12-24T11:00:00.000Z",
        is_install: true,
        is_user: true,
        guild_id: null,
        user_id: "111111111111111111",
      }];
    });
    const installs = await loadInstalls(2, fetcher, now);
    assert.deepEqual(installs.days, [
      { key: "2026-12-23", added: 0, removed: 0, userAdded: 0, userRemoved: 0 },
      { key: "2026-12-24", added: 5, removed: 2, userAdded: 4, userRemoved: 1 },
    ]);
    assert.deepEqual(installs.totals, {
      added: 5,
      removed: 2,
      userAdded: 4,
      userRemoved: 1,
    });
    assert.equal(installs.first, "2023-10-05T10:00:00.000Z");
    // Months run from the first one with a record up to this one.
    assert.deepEqual(installs.months, [{
      key: "2026-12",
      added: 5,
      removed: 2,
      userAdded: 4,
      userRemoved: 1,
    }]);
    assert.deepEqual(installs.recent, [{
      at: "2026-12-24T12:00:00.000Z",
      install: false,
      user: false,
      guildId: "333333333333333333",
    }, {
      at: "2026-12-24T11:00:00.000Z",
      install: true,
      user: true,
      userId: "111111111111111111",
    }]);
  }));

Deno.test("errors that differ only in their numbers are one group", () =>
  withApi(async () => {
    const { fetcher } = cms((_collection, query) => {
      const groups = query.getAll("groupBy[]");
      if (groups.includes("mark")) {
        return [{
          mark: "aaa",
          app: "bot",
          area: "/share",
          name: "Error",
          message: "Upload 12 failed",
          sum: { count: 5 },
          min: { created_at: "2026-12-23T01:00:00.000Z" },
          max: { created_at: "2026-12-23T02:00:00.000Z" },
        }, {
          mark: "aaa",
          app: "bot",
          area: "/share",
          name: "Error",
          message: "Upload 97 failed",
          sum: { count: 2 },
          min: { created_at: "2026-12-22T01:00:00.000Z" },
          max: { created_at: "2026-12-24T02:00:00.000Z" },
        }, {
          mark: "bbb",
          app: "serve",
          area: "POST /generate",
          name: "TypeError",
          message: "boom",
          sum: { count: 9 },
          min: { created_at: "2026-12-24T01:00:00.000Z" },
          max: { created_at: "2026-12-24T01:00:00.000Z" },
        }];
      }
      if (groups[0] === "app") {
        return [{ app: "bot", sum: { count: 7 } }, {
          app: "serve",
          sum: { count: 9 },
        }];
      }
      return [{
        id: "7c0e7a3e-0000-4000-8000-000000000001",
        created_at: "2026-12-24T02:00:00.000Z",
        app: "bot",
        area: "/share",
        name: "Error",
        message: "Upload 97 failed",
        count: 2,
        mark: "aaa",
        detail: "a stack that a list does not need",
        context: '{"during":"upload"}',
        guild_id: "333333333333333333",
      }];
    });
    const errors = await loadErrors(7, fetcher, now);
    assert.equal(errors.total, 16);
    assert.deepEqual(errors.groups.map((group) => [group.mark, group.count]), [
      ["bbb", 9],
      ["aaa", 7],
    ]);
    const merged = errors.groups[1]!;
    assert.equal(merged.first, "2026-12-22T01:00:00.000Z");
    assert.equal(merged.last, "2026-12-24T02:00:00.000Z");
    // The wording shown is the latest one.
    assert.equal(merged.message, "Upload 97 failed");
    // A list holds no stack and no context.
    assert.equal(errors.recent[0]!.detail, undefined);
    assert.equal(errors.recent[0]!.context, undefined);
    assert.equal(errors.recent[0]!.guildId, "333333333333333333");
  }));

Deno.test("a CMS that refuses or does not answer is a 503 that says why", () =>
  withApi(async () => {
    const refused = (() =>
      Promise.resolve(new Response("{}", { status: 403 }))) as typeof fetch;
    await assert.rejects(
      cmsRows("error_logs", {}, refused),
      /may not read error_logs/,
    );
    const down = (() => Promise.reject(new Error("offline"))) as typeof fetch;
    await assert.rejects(cmsRows("error_logs", {}, down), /did not answer/);
  }));

Deno.test("stored files are passed on without their tickets, newest first", async () => {
  const person = (id: string) => ({ id, name: `name of ${id}` });
  const shares = await loadShares(() =>
    Promise.resolve({
      storedBytes: 300,
      limits: { maxStoredBytes: 1000 },
      files: [{
        id: "old",
        name: "a.zip",
        state: "ready",
        size: 100,
        owner: person("1"),
        createdAt: 10,
        expiresAt: 50,
        site: "https://example.test",
        followUp: undefined,
      }, {
        id: "new",
        name: "x".repeat(400),
        state: "ready",
        size: 200,
        owner: person("1"),
        uploader: person("2"),
        requestId: "req",
        createdAt: 20,
      }],
      requests: [{
        id: "req",
        owner: person("1"),
        createdAt: 5,
        closesAt: 90,
        note: "private words",
      }],
      reports: [{
        at: "2026-12-24T01:00:00.000Z",
        shareId: "gone",
        reason: "other",
        detail: "d",
        ownerId: "1",
        size: 1,
      }, {
        at: "2026-12-24T02:00:00.000Z",
        shareId: "new",
        reason: "illegal",
        detail: "e",
        ownerId: "1",
        size: 200,
      }],
      // deno-lint-ignore no-explicit-any
    } as any)
  );
  assert.deepEqual(shares.files.map((file) => file.id), ["new", "old"]);
  assert.equal(shares.files[0]!.name.length, 120);
  assert.equal(shares.files[0]!.uploaderId, "2");
  assert.equal(shares.requests[0]!.files, 1);
  assert.deepEqual(shares.reports.map((report) => [report.shareId, report.stored]), [
    ["new", true],
    ["gone", false],
  ]);
  const passed = JSON.stringify(shares);
  for (const kept of ["name of", "private words", "example.test", "ticket"]) {
    assert.ok(!passed.includes(kept), kept);
  }
  assert.deepEqual(shares.counts, { files: 2, requests: 1, reports: 2 });
});

Deno.test("the admin routes need the token, only read, and keep the days asked for within bounds", () =>
  withApi(async () => {
    const { fetcher, asked } = cms(() => []);
    const store = () => noBlocks as never;
    const ask = (path: string, method = "GET", allowed = true) =>
      handleAdmin(
        new Request(`http://worker.test/admin${path}`, { method }),
        store,
        fetcher,
        () => allowed,
      );
    const refused = await ask("/usage", "GET", false);
    assert.equal(refused.status, 401);
    assert.equal(asked.length, 0);
    assert.equal((await ask("/usage", "POST")).status, 405);
    assert.equal((await ask("/nothing")).status, 404);
    assert.equal((await ask("/subject/user/abc")).status, 404);
    assert.equal((await ask("/subject/channel/123")).status, 404);

    const wide = await (await ask("/installs?days=99999")).json();
    assert.equal(wide.days.length, 365);
    const narrow = await (await ask("/installs?days=-4")).json();
    assert.equal(narrow.days.length, 1);
    const unreadable = await (await ask("/installs?days=many")).json();
    assert.equal(unreadable.days.length, 90);
    const answer = await ask("/errors?days=2");
    assert.equal(answer.headers.get("Cache-Control"), "no-store");
    assert.deepEqual((await answer.json()).groups, []);
    assert.equal((await ask("/errors/7c0e7a3e-0000-4000-8000-000000000001")).status, 404);
  }));
if (previous.api === undefined) Deno.env.delete("API");
else Deno.env.set("API", previous.api);
