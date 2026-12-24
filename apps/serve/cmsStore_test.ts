import { strict as assert } from "node:assert";
import { fakeCms, fakeCmsStore, type FakeRequest } from "./cmsFake.ts";
import { cmsCollections } from "./cmsStore.ts";
import { setupCollections } from "./scripts/settings_collections.ts";
import { importSettings } from "./scripts/settings_import.ts";
import { storeConfig } from "./settings.ts";
import { readSettingsFile, SqliteSettingsStore } from "./sqliteStore.ts";
import { recordDeviceToolsByDefault as usual } from "../web/utils/core/metrics.ts";

const { preferences, channels, blocks, stats } = cmsCollections;
/** Plays another writer: runs once, just before the next request of that method. */
function interfere(
  cms: Awaited<ReturnType<typeof fakeCmsStore>>["cms"],
  method: string,
  change: (request: FakeRequest) => void,
) {
  cms.before = (request) => {
    if (request.method !== method) return;
    cms.before = undefined;
    change(request);
  };
}
/** Silences the adapter's one log line per outage. */
async function quietly<T>(work: () => Promise<T>): Promise<T> {
  const original = console.error;
  console.error = () => {};
  try {
    return await work();
  } finally {
    console.error = original;
  }
}

Deno.test("CMS rows are flat, keyed by owner and fetched with equality filters only", async () => {
  const { cms, store } = await fakeCmsStore();
  const saved = await store.putPreference("user", "100", { fps: 30 }, null);
  await store.patchChannelRules("200", {
    server: { autoConvert: false },
    channels: { "5": { autoConvert: true } },
  });
  await store.putBlock("guild", "77", "abuse", 1_700_000_000_000);
  await store.patchStatsOptions("user", "100", { public: true });

  const [look] = cms.rows(preferences.name);
  assert.deepEqual({ ...look, date_updated: null }, {
    id: "user:100",
    scope: "user",
    owner_id: "100",
    settings: '{"fps":30}',
    revision: saved.revision,
    date_updated: null,
  });
  assert.ok(Number.isFinite(Date.parse(look!.date_updated as string)));
  // The server default sits under channel 0, which is never a Discord ID.
  assert.deepEqual(
    cms.rows(channels.name).map((
      row,
    ) => [row.id, row.guild_id, row.channel_id, row.settings]),
    [
      ["200:0", "200", "0", '{"autoConvert":false}'],
      ["200:5", "200", "5", '{"autoConvert":true}'],
    ],
  );
  assert.deepEqual(cms.rows(blocks.name), [{
    id: "guild:77",
    scope: "guild",
    subject_id: "77",
    reason: "abuse",
    created_at: "2023-11-14T22:13:20.000Z",
  }]);
  assert.deepEqual(cms.rows(stats.name), [{
    id: "user:100",
    scope: "user",
    owner_id: "100",
    is_public: true,
    // Not chosen: the default applies, whatever it is at the time.
    record_device: null,
  }]);

  cms.requests.length = 0;
  await store.getPreference("user", "100");
  await store.getChannelRules("200");
  await store.listBlocks();
  assert.deepEqual(
    cms.requests.map((
      request,
    ) => [request.method, request.path, request.query.toString()]),
    [
      [
        "GET",
        "/items/settings_preferences",
        new URLSearchParams({
          fields: "id,scope,owner_id,settings,revision,date_updated",
          limit: "1",
          "filter[id][_eq]": "user:100",
        }).toString(),
      ],
      [
        "GET",
        "/items/settings_channels",
        new URLSearchParams({
          fields: "id,guild_id,channel_id,settings,revision,date_updated",
          limit: "1000",
          "filter[guild_id][_eq]": "200",
        }).toString(),
      ],
      [
        "GET",
        "/items/settings_blocks",
        new URLSearchParams({
          fields: "id,scope,subject_id,reason,created_at",
          limit: "1000",
          sort: "-created_at",
        }).toString(),
      ],
    ],
  );
});

Deno.test("a CMS save is a filtered update on the expected revision, and no match is a conflict", async () => {
  const { cms, store } = await fakeCmsStore();
  const first = await store.putPreference("user", "100", { fps: 24 }, null);
  const row = () => cms.rows(preferences.name)[0]!;

  cms.requests.length = 0;
  const second = await store.putPreference(
    "user",
    "100",
    { fps: 30 },
    first.revision,
  );
  const update = cms.requests.find((request) => request.method === "PATCH")!;
  assert.equal(update.path, "/items/settings_preferences");
  assert.deepEqual((update.body as { query: unknown }).query, {
    filter: { id: { _eq: "user:100" }, revision: { _eq: first.revision } },
  });
  assert.equal(row().revision, second.revision);

  // Another worker saves between this worker's read and its write.
  interfere(cms, "PATCH", () => {
    Object.assign(row(), { settings: '{"fps":15}', revision: "theirs" });
  });
  await assert.rejects(
    () =>
      store.putPreference("user", "100", { color: "#ffffff" }, second.revision),
    { status: 409, message: /changed elsewhere/ },
  );
  assert.equal(row().settings, '{"fps":15}');
  assert.equal(row().revision, "theirs");

  // The same for a reset: the row with the newer revision stays.
  interfere(
    cms,
    "DELETE",
    () => Object.assign(row(), { revision: "theirs again" }),
  );
  await assert.rejects(() => store.putPreference("user", "100", {}, "theirs"), {
    status: 409,
  });
  assert.equal(cms.rows(preferences.name).length, 1);
  await store.putPreference("user", "100", {}, "theirs again");
  assert.equal(cms.rows(preferences.name).length, 0);

  // Two first saves collide on the natural key instead of making two rows.
  interfere(cms, "POST", (request) => {
    cms.rows(preferences.name).push({
      ...(request.body as Record<string, unknown>),
      settings: '{"fps":24}',
      revision: "first",
    });
  });
  await assert.rejects(
    () => store.putPreference("user", "100", { fps: 30 }, null),
    {
      status: 409,
    },
  );
  assert.deepEqual(cms.rows(preferences.name).map((item) => item.revision), [
    "first",
  ]);
  // A CMS that words the refusal differently is still understood.
  interfere(cms, "POST", (request) => {
    cms.rows(preferences.name).push({
      ...(request.body as Record<string, unknown>),
      revision: "first",
    });
  });
  const inner = cms.fetcher;
  cms.fetcher = (async (input, init) => {
    const response = await inner(input, init);
    return init?.method === "POST" && !response.ok
      ? Response.json({ errors: [{ message: "Duplicate." }] }, { status: 400 })
      : response;
  }) as typeof fetch;
  const { CmsSettingsStore } = await import("./cmsStore.ts");
  const other = new CmsSettingsStore({
    base: "https://cms.example",
    authorization: "Bearer synthetic-settings-token",
    fetcher: cms.fetcher,
  });
  await assert.rejects(
    () => other.putPreference("guild", "100", { fps: 30 }, null),
    {
      status: 409,
    },
  );
});

Deno.test("a channel save notices another worker's save and merges again on top of it", async () => {
  const { cms, store } = await fakeCmsStore();
  await store.patchChannelRules("200", {
    channels: { "5": { autoConvert: true } },
  });
  const row = () =>
    cms.rows(channels.name).find((item) => item.id === "200:5")!;

  cms.requests.length = 0;
  interfere(cms, "PATCH", () => Object.assign(row(), { revision: "theirs" }));
  assert.deepEqual(
    await store.patchChannelRules("200", {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: false }, "6": { autoConvert: false } },
    }),
    {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: false }, "6": { autoConvert: false } },
    },
  );
  // Read, refused write, read again, then only the row that was refused.
  assert.equal(
    cms.requests.filter((request) => request.method === "GET").length,
    2,
  );
  assert.equal(
    cms.requests.filter((request) => request.method === "PATCH").length,
    2,
  );
  assert.equal(
    cms.requests.filter((request) => request.method === "POST").length,
    2,
  );
  assert.equal(row().settings, '{"autoConvert":false}');
  assert.notEqual(row().revision, "theirs");

  // Saves to one server wait for each other inside the worker.
  const [one, two] = await Promise.all([
    store.patchChannelRules("200", {
      channels: { "7": { autoConvert: true } },
    }),
    store.patchChannelRules("200", {
      channels: { "8": { autoConvert: true } },
    }),
  ]);
  assert.equal(one.channels["8"], undefined);
  assert.deepEqual(two.channels["7"], { autoConvert: true });

  // Someone who keeps winning ends the attempt with a conflict, not a loop.
  let turn = 0;
  cms.before = (request) => {
    if (request.method === "PATCH") row().revision = `theirs ${turn++}`;
  };
  await assert.rejects(
    () =>
      store.patchChannelRules("200", {
        channels: { "5": { autoConvert: true } },
      }),
    { status: 409 },
  );
  assert.equal(turn, 3);
  cms.before = undefined;
  assert.equal(row().settings, '{"autoConvert":false}');
});

Deno.test("options and blocks are upserts that survive a racing insert", async () => {
  const { cms, store } = await fakeCmsStore();
  interfere(cms, "POST", (request) => {
    cms.rows(stats.name).push({
      ...(request.body as Record<string, unknown>),
      is_public: false,
    });
  });
  assert.deepEqual(
    await store.patchStatsOptions("guild", "200", { public: true }),
    { public: true, deviceTools: false },
  );
  assert.deepEqual(cms.rows(stats.name).map((row) => row.is_public), [true]);
  // Databases without a native boolean answer 0 and 1.
  Object.assign(cms.rows(stats.name)[0]!, { is_public: 1 });
  assert.deepEqual(await store.getStatsOptions("guild", "200"), {
    public: true,
    deviceTools: false,
  });

  await store.putBlock("user", "55", "spam", 1_700_000_000_000);
  cms.requests.length = 0;
  assert.equal(await store.removeBlock("user", "56"), false);
  assert.deepEqual(cms.requests.map((request) => request.method), ["GET"]);
  assert.equal(await store.removeBlock("user", "55"), true);
  assert.deepEqual(cms.rows(blocks.name), []);
});

Deno.test("an unreachable or misbehaving CMS fails reads and saves with 503 and never guesses", async () => {
  const { cms, store } = await fakeCmsStore();
  const saved = await store.putPreference("user", "100", { fps: 24 }, null);
  await quietly(async () => {
    for (const failure of ["offline", 500, 403] as const) {
      cms.failure = failure;
      for (
        const work of [
          () => store.getPreference("user", "100"),
          () => store.putPreference("user", "100", { fps: 30 }, saved.revision),
          () => store.putPreference("user", "101", { fps: 30 }, null),
          () => store.putPreference("user", "100", {}, saved.revision),
          () => store.getChannelRules("200"),
          () =>
            store.patchChannelRules("200", { server: { autoConvert: false } }),
          () => store.getBlock("user", "100"),
          () => store.listBlocks(),
          () => store.putBlock("user", "100", "spam", 1),
          () => store.removeBlock("user", "100"),
          () => store.getStatsOptions("user", "100"),
          () => store.patchStatsOptions("user", "100", { public: true }),
        ]
      ) {
        await assert.rejects(work, {
          status: 503,
          message: "Saved settings are unavailable. Please try again later.",
        });
      }
    }
    cms.failure = undefined;
    assert.deepEqual(await store.getPreference("user", "100"), saved);

    // An answer in an unexpected shape is a failure, not "no rows".
    const inner = cms.fetcher;
    const { CmsSettingsStore } = await import("./cmsStore.ts");
    const odd = new CmsSettingsStore({
      base: "https://cms.example",
      authorization: "Bearer synthetic-settings-token",
      fetcher: (async (input, init) => {
        await inner(input, init);
        return Response.json({ data: null });
      }) as typeof fetch,
    });
    await assert.rejects(() => odd.getBlock("user", "100"), { status: 503 });
    await assert.rejects(
      () => odd.putPreference("user", "100", { fps: 30 }, saved.revision),
      { status: 503 },
    );
    // A wrong token is not mistaken for "nothing saved".
    const stranger = new CmsSettingsStore({
      base: "https://cms.example",
      authorization: "Bearer someone-else",
      fetcher: inner,
    });
    await assert.rejects(() => stranger.getBlock("user", "100"), {
      status: 503,
    });
  });

  // Rows that do not validate fail closed instead of reading as defaults.
  Object.assign(cms.rows(preferences.name)[0]!, { settings: '{"fps":99}' });
  await assert.rejects(() => store.getPreference("user", "100"), /fps/);
  await store.putBlock("user", "55", "spam", 1_700_000_000_000);
  Object.assign(cms.rows(blocks.name)[0]!, { created_at: "soon" });
  await assert.rejects(() => store.getBlock("user", "55"), /date/);
  assert.throws(
    () =>
      new (store
        .constructor as typeof import("./cmsStore.ts").CmsSettingsStore)({
        base: " ",
        authorization: "Bearer x",
      }),
    /API and CMS_TOKEN/,
  );
});

Deno.test("the setup script creates what is missing, says what it did and changes nothing on a second run", async () => {
  const authorization = "Bearer synthetic-settings-token";
  const cms = fakeCms(authorization);
  const run = async (dryRun = false) => {
    const lines: string[] = [];
    const result = await setupCollections({
      base: "https://cms.example/",
      authorization,
      fetcher: cms.fetcher,
      dryRun,
      log: (line) => lines.push(line),
    });
    return { lines, result };
  };
  const writes = () =>
    cms.requests.filter((request) => request.method !== "GET").length;

  const rehearsal = await run(true);
  assert.equal(writes(), 0);
  assert.match(
    rehearsal.lines.at(-1)!,
    /^Dry run, nothing was changed\. Would create 5 collection/,
  );

  const first = await run();
  assert.deepEqual(first.result, {
    createdCollections: [
      "settings_preferences",
      "settings_channels",
      "settings_blocks",
      "settings_stats",
      // The error log is created with the rest.
      "error_logs",
    ],
    createdFields: [],
    usageChanges: [],
    problems: [],
  });
  assert.equal(
    first.lines[0],
    "created collection settings_preferences with fields id, scope, owner_id, settings, revision, date_updated",
  );
  assert.equal(
    first.lines.at(-1),
    "Created 5 collection(s) and 0 field(s) in existing collections. 0 problem(s).",
  );
  assert.equal(writes(), 5);
  // The key is ours to write, and the columns are plain: nothing generated or related.
  const created = cms.requests.find((request) => request.method === "POST")!
    .body as { schema: unknown; fields: Record<string, unknown>[] };
  assert.deepEqual(created.schema, {});
  assert.deepEqual(created.fields[0]!.schema, {
    is_nullable: false,
    is_primary_key: true,
    has_auto_increment: false,
    max_length: 64,
  });
  assert.deepEqual(
    [
      ...new Set(
        Object.values(cmsCollections).flatMap((collection) =>
          collection.columns.map((column) => column.type as string)
        ),
      ),
    ].sort(),
    ["boolean", "string", "text", "timestamp"],
  );

  const second = await run();
  assert.deepEqual(second.result, {
    createdCollections: [],
    createdFields: [],
    usageChanges: [],
    problems: [],
  });
  assert.equal(writes(), 5);
  assert.equal(
    second.lines[0],
    "collection settings_preferences already exists, nothing added",
  );

  // A collection from an older setup gains only the column it lacks.
  const older = fakeCms(authorization);
  await older.fetcher("https://cms.example/collections", {
    method: "POST",
    headers: { Authorization: authorization },
    body: JSON.stringify({
      collection: "settings_stats",
      fields: [
        { field: "id", type: "string", schema: { is_primary_key: true } },
        { field: "scope", type: "integer" },
        { field: "owner_id", type: "string" },
      ],
    }),
  });
  const lines: string[] = [];
  const patched = await setupCollections({
    base: "https://cms.example",
    authorization,
    fetcher: older.fetcher,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(patched.createdFields, [
    "settings_stats.is_public",
    "settings_stats.record_device",
  ]);
  assert.equal(patched.createdCollections.length, 4);
  assert.deepEqual(patched.problems, [
    "settings_stats.scope exists as integer, expected string. It was left as it is.",
  ]);
  assert.ok(lines.includes("created field settings_stats.is_public"));
  assert.ok(lines.includes(`PROBLEM: ${patched.problems[0]}`));

  // Without rights the script stops with the reason, before creating anything.
  await assert.rejects(
    () =>
      setupCollections({
        base: "https://cms.example",
        authorization: "Bearer someone-else",
        fetcher: cms.fetcher,
        log: () => {},
      }),
    /GET \/collections answered 401.*administrator/,
  );
});

Deno.test("the import copies a SQLite file once, keeps what the target already has and drops recording opt-outs", async () => {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-import-test-" });
  const path = `${directory}/settings.sqlite`;
  try {
    const source = new SqliteSettingsStore(path);
    source.put("user", "100", { fps: 30, color: "#112233" }, null);
    source.put("guild", "200", { visualization: "bars" }, null);
    source.patchChannels("200", {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: true }, "6": { autoConvert: false } },
    });
    source.patchChannels("201", { channels: { "7": { autoConvert: false } } });
    source.addBlock("user", "55", "spam", 1_700_000_000_000);
    source.patchStats("guild", "200", { public: true });
    // Two accounts chose about tools on their own device: one yes, one no.
    source.patchStats("user", "102", { deviceTools: true });
    source.patchStats("user", "103", { deviceTools: false });
    // Rows an older build wrote: one opted out of recording, one did both.
    source.database.exec(
      "INSERT INTO metrics_options(scope,owner_id,public,recording) VALUES('user','100',0,0),('user','101',1,0)",
    );
    source.close();
    const before = await Deno.readFile(path);
    const dump = readSettingsFile(path);
    assert.deepEqual(await Deno.readFile(path), before);
    assert.equal(dump.retiredOptOuts, 2);
    assert.throws(
      () => readSettingsFile(`${directory}/missing.sqlite`),
      /No settings file/,
    );

    for (const kind of ["CMS", "SQLite"]) {
      const target = kind === "CMS"
        ? (await fakeCmsStore()).store
        : new SqliteSettingsStore(":memory:");
      try {
        // The target already has one record that matches and one that differs.
        await target.putPreference(
          "guild",
          "200",
          { visualization: "bars" },
          null,
        );
        await target.patchChannelRules("200", {
          channels: { "6": { autoConvert: true } },
        });
        const lines: string[] = [];
        const log = (line: string) => lines.push(line);

        const rehearsal = await importSettings(dump, target, {
          dryRun: true,
          log,
        });
        assert.equal(rehearsal.looks.copied, 1);
        assert.equal(lines.at(-1), "Dry run, nothing was changed.");
        assert.equal(
          (await target.getPreference("user", "100")).revision,
          null,
        );

        lines.length = 0;
        assert.deepEqual(await importSettings(dump, target, { log }), {
          looks: { copied: 1, same: 1, kept: 0 },
          channelRules: { copied: 3, same: 0, kept: 1 },
          blocks: { copied: 1, same: 0, kept: 0 },
          sharing: { copied: 2, same: 0, kept: 0 },
          deviceChoices: { copied: 1, same: 1, kept: 0 },
          retiredOptOuts: 2,
        }, kind);
        assert.deepEqual(lines, [
          "copied look of user 100",
          "kept the target's rules of channel 6 in server 200, which differ",
          "copied default rules of server 200",
          "copied rules of channel 5 in server 200",
          "copied rules of channel 7 in server 201",
          "copied block of user 55",
          "copied shared stats of guild 200",
          "copied shared stats of user 101",
          // Only the choice that differs from the default needs writing.
          `copied device tools choice of user ${usual ? "103" : "102"}`,
          "Looks: 1 copied, 1 already in the target, 0 kept as the target has them",
          "Channel rules: 3 copied, 0 already in the target, 1 kept as the target has them",
          "Blocks: 1 copied, 0 already in the target, 0 kept as the target has them",
          "Shared stats: 2 copied, 0 already in the target, 0 kept as the target has them",
          "Device tools choices: 1 copied, 1 already in the target, 0 kept as the target has them",
          "2 stored choice(s) to stop usage recording were not copied: recording can no longer be turned off.",
        ], kind);
        assert.deepEqual((await target.getPreference("user", "100")).values, {
          fps: 30,
          color: "#112233",
        });
        assert.deepEqual(await target.getChannelRules("200"), {
          server: { autoConvert: false },
          channels: { "5": { autoConvert: true }, "6": { autoConvert: true } },
        });
        assert.equal(
          (await target.getBlock("user", "55"))!.createdAt,
          1_700_000_000_000,
        );
        assert.deepEqual(await target.getStatsOptions("user", "100"), {
          public: false,
          deviceTools: usual,
        });
        // A choice about tools on the account's own device moves with it,
        // a "no" as much as a "yes".
        assert.deepEqual(await target.getStatsOptions("user", "102"), {
          public: false,
          deviceTools: true,
        });
        assert.deepEqual(await target.getStatsOptions("user", "103"), {
          public: false,
          deviceTools: false,
        });

        // Later choices in the target survive a second run, which copies nothing.
        const mine = await target.getPreference("user", "100");
        await target.putPreference("user", "100", { fps: 15 }, mine.revision);
        const again = await importSettings(dump, target, { log: () => {} });
        assert.deepEqual(again, {
          looks: { copied: 0, same: 1, kept: 1 },
          channelRules: { copied: 0, same: 3, kept: 1 },
          blocks: { copied: 0, same: 1, kept: 0 },
          sharing: { copied: 0, same: 2, kept: 0 },
          deviceChoices: { copied: 0, same: 2, kept: 0 },
          retiredOptOuts: 2,
        }, kind);
        assert.deepEqual((await target.getPreference("user", "100")).values, {
          fps: 15,
        });
      } finally {
        target.close();
      }
    }
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("the store is chosen by SETTINGS_STORE, defaults to the CMS when it is configured and rejects typos", () => {
  const config = (store?: string, cms = false, cache?: string) =>
    storeConfig({ store, cms, cache });
  assert.deepEqual(config(undefined, false), {
    kind: "sqlite",
    cacheSeconds: 30,
  });
  assert.deepEqual(config("", true), { kind: "cms", cacheSeconds: 30 });
  assert.equal(config("sqlite", true).kind, "sqlite");
  assert.equal(config(" CMS ", true).kind, "cms");
  assert.equal(config("cms   # the CMS keeps them", true).kind, "cms");
  assert.equal(config(undefined, true, "5 # seconds").cacheSeconds, 5);
  assert.equal(config(undefined, true, "5").cacheSeconds, 5);
  assert.equal(config(undefined, true, "0").cacheSeconds, 0);
  assert.throws(
    () => config("postgres", true),
    { message: 'SETTINGS_STORE must be "cms" or "sqlite", not "postgres".' },
  );
  assert.throws(() => config("cms", false), /needs both API and CMS_TOKEN/);
  for (const cache of ["soon", "-1", "86400"]) {
    assert.throws(
      () => config(undefined, true, cache),
      /SETTINGS_CACHE_SECONDS/,
    );
  }
});
