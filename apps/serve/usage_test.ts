import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { fakeCms } from "./cmsFake.ts";
import { CmsSettingsStore } from "./cmsStore.ts";
import {
  setupCollections,
  usageRecords,
} from "./scripts/settings_collections.ts";
import { SqliteSettingsStore } from "./sqliteStore.ts";
import {
  deviceTools,
  metricSources,
  metricTools,
  recordDeviceToolsByDefault,
  sourceLabels,
  toolLabels,
  validateDeviceRun,
  validateMetricOptions,
} from "../web/utils/core/metrics.ts";
import { tools as toolbox } from "../web/utils/core/tools.ts";
import {
  namesProduction,
  settingValue,
} from "../web/utils/core/settingValue.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-settings-token");
const { handleMetrics, recordJob, recordingState } = await import(
  "./metrics.ts"
);
const { handlePendingOpen, PendingOpenStore } = await import(
  "./pendingOpen.ts"
);
type JobRecord = import("./metrics.ts").JobRecord;
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const run = {
  tool: "zip",
  format: "zip",
  origin: "web",
  inputSize: 4096,
  outputSize: 1024,
  milliseconds: 812.4,
};
/** The worker's metrics route over an in-memory store, with a list of what it recorded. */
function worker() {
  const store = new SqliteSettingsStore(":memory:");
  const recorded: JobRecord[] = [];
  const call = (
    path: string,
    method = "GET",
    body?: unknown,
    authorized = true,
  ) =>
    handleMetrics(
      new Request(`http://local/metrics/${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      () => store,
      () => authorized,
      fetch,
      (job) => {
        recorded.push(job);
        return true;
      },
    );
  return { store, recorded, call };
}

Deno.test("every tool and every way of starting one has a name to show", () => {
  for (const tool of metricTools) assert.ok(toolLabels[tool], tool);
  for (const source of metricSources) assert.ok(sourceLabels[source], source);
  // Each toolbox tool is recorded under a known name.
  for (const { id } of toolbox) {
    assert.ok(
      (metricTools as readonly string[]).includes(deviceTools[id]!),
      id,
    );
  }
  assert.equal(Object.keys(deviceTools).length, toolbox.length);
  // Tools on the device are recorded until a person switches that off.
  assert.equal(recordDeviceToolsByDefault, true);
});

Deno.test("a report of a run on the device is checked field by field", () => {
  assert.deepEqual(validateDeviceRun({ ...run, duration: 12.6 }), {
    tool: "zip",
    format: "zip",
    origin: "web",
    inputSize: 4096,
    outputSize: 1024,
    milliseconds: 812,
    duration: 13,
  });
  // Nothing else is carried along, whatever the page sends.
  assert.deepEqual(
    Object.keys(
      validateDeviceRun({ ...run, name: "Private name.zip", text: "secret" }),
    ),
    ["tool", "format", "origin", "inputSize", "outputSize", "milliseconds"],
  );
  for (
    const invalid of [
      null,
      [],
      { ...run, tool: "recognise" },
      { ...run, tool: "toString" },
      { ...run, format: "Private name.zip" },
      { ...run, format: "" },
      { ...run, origin: "slash" },
      { ...run, origin: undefined },
      { ...run, inputSize: -1 },
      { ...run, inputSize: "4096" },
      { ...run, outputSize: Infinity },
      { ...run, milliseconds: 90_000_000 },
      { ...run, duration: NaN },
    ]
  ) assert.throws(() => validateDeviceRun(invalid), JSON.stringify(invalid));
});

Deno.test("a tool run on the person's own device is recorded unless the account switched it off", async () => {
  const { store, recorded, call } = worker();
  const report = (userId = "100", body: unknown = run) =>
    call("record", "POST", { kind: "device", userId, run: body });
  try {
    assert.equal((await call("record", "POST", {}, false)).status, 401);
    assert.equal((await call("record")).status, 405);

    // Nothing chosen: the run is recorded, and the options say it is on.
    assert.deepEqual(await (await call("user/100?options=1")).json(), {
      options: { public: false, deviceTools: true },
    });
    assert.deepEqual(await (await report()).json(), {
      recorded: true,
      deviceTools: true,
    });
    assert.deepEqual(recorded, [{
      userId: "100",
      guildId: undefined,
      tool: "archive",
      type: "web",
      format: "zip",
      milliseconds: 812,
      inputSize: 4096,
      outputSize: 1024,
      duration: undefined,
    }]);

    // Switched off, like any other stats option, by the account itself: the
    // report is dropped, and the page is told to stop.
    assert.deepEqual(
      await (await call("user/100", "PATCH", {
        options: { deviceTools: false },
      })).json(),
      { options: { public: false, deviceTools: false } },
    );
    assert.deepEqual(await (await report()).json(), {
      recorded: false,
      deviceTools: false,
    });
    assert.equal(recorded.length, 1);
    // One account's choice is not another's.
    assert.equal((await (await report("101")).json()).recorded, true);
    assert.equal(recorded.length, 2);
    assert.equal(recorded[1]!.userId, "101");

    // What the page claims about the choice changes nothing.
    const claimed = await call("record", "POST", {
      kind: "device",
      userId: "100",
      run,
      deviceTools: true,
    });
    assert.deepEqual(await claimed.json(), {
      recorded: false,
      deviceTools: false,
    });
    assert.equal(recorded.length, 2);

    // The Activity is named as where it ran; nothing else may be.
    await call("user/100", "PATCH", { options: { deviceTools: true } });
    await report("100", { ...run, tool: "audio", origin: "activity", duration: 30 });
    assert.deepEqual(
      [recorded[2]!.tool, recorded[2]!.type, recorded[2]!.duration],
      ["audio-to-video", "activity", 30],
    );
    for (
      const invalid of [
        { ...run, tool: "send" },
        { ...run, format: "a/b" },
        { ...run, origin: "menu" },
      ]
    ) assert.equal((await report("100", invalid)).status, 400);
    assert.equal((await report("abc")).status, 400);
    assert.equal(recorded.length, 3);

    // A server has no such choice.
    const server = await call("guild/200", "PATCH", {
      options: { deviceTools: true },
    });
    assert.equal(server.status, 400);
    assert.equal((await server.json()).error, "Unknown stats option.");
    assert.throws(() => validateMetricOptions({ deviceTools: true }, "guild"));
    assert.deepEqual(await store.getStatsOptions("guild", "200"), {
      public: false,
      deviceTools: false,
    });
  } finally {
    store.close();
  }
});

Deno.test("what the website's server does for someone is recorded whatever they chose", async () => {
  const { store, recorded, call } = worker();
  const action = {
    kind: "server",
    userId: "100",
    guildId: "200",
    channelId: "300",
    tool: "send",
    origin: "activity",
    format: "png",
    milliseconds: 420,
    inputSize: 2048,
    outputSize: 2048,
  };
  try {
    // This account switched device tools off. That is the only choice there
    // is, and it does not reach what the server does.
    assert.equal(
      (await store.patchStatsOptions("user", "100", { deviceTools: false }))
        .deviceTools,
      false,
    );
    assert.deepEqual(
      await (await call("record", "POST", action)).json(),
      { recorded: true },
    );
    // A visit to a shared room: who, where from and for how long.
    assert.deepEqual(
      await (await call("record", "POST", {
        kind: "server",
        userId: "100",
        guildId: "200",
        tool: "together",
        origin: "activity",
        format: "none",
        milliseconds: 3_600_000,
      })).json(),
      { recorded: true },
    );
    assert.deepEqual(recorded, [{
      userId: "100",
      guildId: "200",
      channelId: "300",
      tool: "send",
      type: "activity",
      format: "png",
      milliseconds: 420,
      inputSize: 2048,
      outputSize: 2048,
    }, {
      userId: "100",
      guildId: "200",
      channelId: undefined,
      tool: "together",
      type: "activity",
      format: "none",
      milliseconds: 3_600_000,
      inputSize: 0,
      outputSize: 0,
    }]);
    // The website cannot file its reports as the bot's jobs, or under other tools.
    for (
      const invalid of [
        { ...action, tool: "image" },
        { ...action, tool: "audio-to-video" },
        { ...action, origin: "slash" },
        { ...action, format: "Private name.png" },
        { ...action, milliseconds: -1 },
        { ...action, userId: "me" },
        { ...action, guildId: "DM" },
        { ...action, kind: "other" },
      ]
    ) {
      assert.equal(
        (await call("record", "POST", invalid)).status,
        400,
        JSON.stringify(invalid),
      );
    }
    assert.equal(recorded.length, 2);
  } finally {
    store.close();
  }
});

Deno.test("records of the new kinds reach the CMS, and a refused one never throws", async () => {
  const previous = Deno.env.get("API");
  Deno.env.set("API", "https://cms.example");
  const posted: Record<string, unknown>[] = [];
  let status = 200;
  const fetcher = ((_input: string | URL | Request, init?: RequestInit) => {
    posted.push(JSON.parse(String(init!.body)));
    return Promise.resolve(Response.json({ data: {} }, { status }));
  }) as typeof fetch;
  const job = {
    userId: "100",
    guildId: "200",
    format: "none",
    milliseconds: 3_600_000,
    inputSize: 0,
    outputSize: 0,
  };
  try {
    for (
      const [tool, type] of [
        ["together", "activity"],
        ["send", "activity"],
        ["open", "menu"],
        ["recognise", "web"],
        ["image", "web"],
      ] as const
    ) assert.equal(await recordJob({ ...job, tool, type }, fetcher), true, tool);
    assert.deepEqual(
      posted.map((row) => [row.tool, row.type]),
      [
        ["together", "activity"],
        ["send", "activity"],
        ["open", "menu"],
        ["recognise", "web"],
        ["image", "web"],
      ],
    );
    // A room visit keeps its length as the time, and has no media length.
    assert.equal(posted[0]!.conversion_time, 3_600_000);
    assert.equal(posted[0]!.file_duration, 0);
    assert.equal(posted[0]!.file_name, null);
    // The CMS not knowing a new name yet is logged, and the job goes on.
    status = 400;
    const errors: unknown[] = [], original = console.error;
    console.error = (...args: unknown[]) => errors.push(args);
    try {
      assert.equal(
        await recordJob({ ...job, tool: "together", type: "activity" }, fetcher),
        false,
      );
      assert.equal(
        await recordJob(
          { ...job, tool: "together", type: "activity" },
          (() => Promise.reject(new TypeError("offline"))) as typeof fetch,
        ),
        false,
      );
    } finally {
      console.error = original;
    }
    assert.equal(errors.length, 2);
  } finally {
    if (previous === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previous);
  }
});

Deno.test("files handed to the Activity are recorded once, when they are collected, without names", async () => {
  const pending = new PendingOpenStore();
  const recorded: JobRecord[] = [];
  const call = (path: string, method: string, body?: unknown) =>
    handlePendingOpen(
      new Request(`http://local/pending-open/${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      pending,
      () => true,
      () => new SqliteSettingsStore(":memory:"),
      (job) => recorded.push(job),
    );
  const file = (name: string, size: number) => ({
    url: `https://cdn.discordapp.com/attachments/1/2/${name}?ex=1&hm=abc`,
    name,
    size,
    contentType: "application/octet-stream",
  });
  assert.equal(
    (await call("100", "PUT", {
      files: [file("Private_Name.FLAC", 1000), file("notes.pdf", 500)],
      source: { guildId: "200", channelId: "300", messageId: "400" },
      skipped: 0,
    })).status,
    200,
  );
  // Waiting files are not usage yet.
  assert.equal(recorded.length, 0);
  assert.ok((await (await call("100/claim", "POST")).json()).pending);
  assert.equal(recorded.length, 1);
  const { milliseconds, ...record } = recorded[0]!;
  assert.ok(milliseconds >= 0);
  assert.deepEqual(record, {
    tool: "open",
    type: "menu",
    format: "flac",
    userId: "100",
    guildId: "200",
    channelId: "300",
    inputSize: 1500,
    outputSize: 0,
  });
  // Collecting again finds nothing, and counts nothing.
  assert.equal((await (await call("100/claim", "POST")).json()).pending, null);
  assert.equal(recorded.length, 1);
});

Deno.test("the device tools choice is kept as chosen, and a settings file from before it gains the column", async () => {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-usage-test-" });
  const path = `${directory}/settings.sqlite`;
  try {
    // A file as an older build left it: no device column.
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE metrics_options (
      scope TEXT NOT NULL CHECK(scope IN ('user','guild')),
      owner_id TEXT NOT NULL,
      public INTEGER NOT NULL DEFAULT 0 CHECK(public IN (0,1)),
      recording INTEGER NOT NULL DEFAULT 1 CHECK(recording IN (0,1)),
      PRIMARY KEY(scope, owner_id)
    ) STRICT, WITHOUT ROWID;
    INSERT INTO metrics_options(scope,owner_id,public) VALUES('user','100',1);`);
    old.close();
    let store = new SqliteSettingsStore(path);
    // Nothing chosen yet, so the default applies.
    assert.deepEqual(await store.getStatsOptions("user", "100"), {
      public: true,
      deviceTools: true,
    });
    assert.deepEqual(
      await store.patchStatsOptions("user", "100", { deviceTools: false }),
      { public: true, deviceTools: false },
    );
    // Sharing and counting are separate choices.
    assert.deepEqual(
      await store.patchStatsOptions("user", "100", { public: false }),
      { public: false, deviceTools: false },
    );
    // An explicit "on" is kept too, so a later change of the default leaves it alone.
    await store.patchStatsOptions("user", "101", { deviceTools: true });
    const rows = () =>
      store.database.prepare(
        "SELECT owner_id, public, device FROM metrics_options ORDER BY owner_id",
      ).all().map((row) => ({ ...(row as Record<string, unknown>) }));
    assert.deepEqual(rows(), [
      { owner_id: "100", public: 0, device: 0 },
      { owner_id: "101", public: 0, device: 1 },
    ]);
    store.close();
    // Opening the file again changes nothing: the "off" is still off.
    store = new SqliteSettingsStore(path);
    assert.deepEqual(await store.getStatsOptions("user", "100"), {
      public: false,
      deviceTools: false,
    });
    // A server never has the choice, even if a row says so.
    store.database.exec(
      "INSERT INTO metrics_options(scope,owner_id,public,device) VALUES('guild','200',1,1)",
    );
    assert.deepEqual(await store.getStatsOptions("guild", "200"), {
      public: true,
      deviceTools: false,
    });
    store.close();
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});

Deno.test("a CMS without the device tools field keeps working, and gains it from the setup script", async () => {
  const authorization = "Bearer synthetic-settings-token";
  const cms = fakeCms(authorization);
  // The stats collection as the first release created it.
  await cms.fetcher("https://cms.example/collections", {
    method: "POST",
    headers: { Authorization: authorization },
    body: JSON.stringify({
      collection: "settings_stats",
      fields: [
        { field: "id", type: "string", schema: { is_primary_key: true } },
        { field: "scope", type: "string" },
        { field: "owner_id", type: "string" },
        { field: "is_public", type: "boolean" },
      ],
    }),
  });
  const open = () =>
    new CmsSettingsStore({
      base: "https://cms.example",
      authorization,
      fetcher: cms.fetcher,
    });
  const errors: unknown[] = [], original = console.error;
  console.error = (...args: unknown[]) => errors.push(args.join(" "));
  try {
    const before = open();
    // Sharing still reads and saves. Device tools read as off for everyone:
    // while the choice cannot be kept, nobody could decline, so nothing is
    // recorded on it.
    assert.deepEqual(await before.getStatsOptions("user", "100"), {
      public: false,
      deviceTools: false,
    });
    assert.deepEqual(
      await before.patchStatsOptions("user", "100", { public: true }),
      { public: true, deviceTools: false },
    );
    // A choice that cannot be kept is refused, and the operator is told why once.
    await assert.rejects(
      () => before.patchStatsOptions("user", "100", { deviceTools: true }),
      { status: 503 },
    );
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /record_device.*settings:setup/);
    // The field is looked for once, not before every request.
    assert.equal(
      cms.requests.filter((request) =>
        request.query.get("fields") === "record_device"
      ).length,
      1,
    );

    const lines: string[] = [];
    const setup = await setupCollections({
      base: "https://cms.example",
      authorization,
      fetcher: cms.fetcher,
      log: (line) => lines.push(line),
    });
    assert.deepEqual(setup.createdFields, ["settings_stats.record_device"]);
    assert.deepEqual(setup.problems, []);
    // The existing row was left as it was: shared, and nothing chosen about the device.
    assert.deepEqual(cms.rows("settings_stats"), [{
      id: "user:100",
      scope: "user",
      owner_id: "100",
      is_public: true,
      record_device: null,
    }]);
    const added = cms.requests.find((request) =>
      request.method === "POST" && request.path === "/fields/settings_stats"
    )!.body as { schema: Record<string, unknown> };
    assert.deepEqual(added.schema, { is_nullable: true });

    // A worker started after that goes by the default for a row with nothing
    // chosen, and keeps the choice.
    const after = open();
    assert.deepEqual(await after.getStatsOptions("user", "100"), {
      public: true,
      deviceTools: true,
    });
    assert.deepEqual(
      await after.patchStatsOptions("user", "100", { deviceTools: true }),
      { public: true, deviceTools: true },
    );
    assert.deepEqual(
      await after.patchStatsOptions("user", "101", { deviceTools: false }),
      { public: false, deviceTools: false },
    );
    assert.deepEqual(
      cms.rows("settings_stats").map((row) => [
        row.id,
        row.is_public,
        row.record_device,
      ]),
      [["user:100", true, true], ["user:101", false, false]],
    );
    // A server's row never carries the choice.
    assert.deepEqual(
      await after.patchStatsOptions("guild", "200", {
        public: true,
        deviceTools: true,
      }),
      { public: true, deviceTools: false },
    );
    assert.equal(cms.rows("settings_stats")[2]!.record_device, null);
    assert.equal(errors.length, 1);
  } finally {
    console.error = original;
  }
});

Deno.test("the setup script brings the usage records collection up to date and changes nothing on a second run", async () => {
  // A CMS reduced to its data model: the usage collection as it was first made.
  interface Field {
    field: string;
    type: string;
    schema: { max_length?: number; is_nullable?: boolean };
    meta: { options?: { choices?: unknown[]; allowOther?: boolean } | null };
  }
  const collections = new Map<string, Field[]>([[usageRecords.name, [
    {
      field: "type",
      type: "string",
      schema: { max_length: 6 },
      meta: {
        options: {
          allowOther: false,
          choices: [
            { text: "Automatic", value: "auto" },
            { text: "Slash command", value: "slash" },
            { text: "Message menu", value: "menu" },
            { text: "Button", value: "button" },
          ],
        },
      },
    },
    {
      field: "channel_id",
      type: "string",
      schema: { max_length: 255 },
      meta: { options: null },
    },
    {
      // Made for audio endings only: too short for "mvboard".
      field: "audio_format",
      type: "string",
      schema: { max_length: 5 },
      meta: { options: null },
    },
  ]]]);
  const writes: string[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname, method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const answer = (data: unknown) => Promise.resolve(Response.json({ data }));
    if (method !== "GET") writes.push(`${method} ${path}`);
    if (path === "/collections" && method === "GET") {
      return answer([...collections.keys()].map((collection) => ({ collection })));
    }
    if (path === "/collections") {
      collections.set(body.collection, body.fields);
      return answer({});
    }
    const [, name, field] = path.match(/^\/fields\/(\w+)(?:\/(\w+))?$/) ?? [];
    const fields = collections.get(name ?? "");
    if (!fields) return Promise.resolve(new Response(null, { status: 403 }));
    if (method === "GET") return answer(fields);
    if (method === "POST") {
      fields.push({ meta: {}, ...body });
      return answer({});
    }
    const target = fields.find((item) => item.field === field)!;
    Object.assign(target.schema, body.schema);
    Object.assign(target.meta, body.meta);
    return answer({});
  }) as typeof fetch;
  const run = async (dryRun = false) => {
    const lines: string[] = [];
    const result = await setupCollections({
      base: "https://cms.example",
      authorization: "Bearer synthetic-settings-token",
      fetcher,
      dryRun,
      log: (line) => lines.push(line),
    });
    return { result, lines };
  };

  const rehearsal = await run(true);
  assert.equal(writes.length, 0);
  assert.deepEqual(rehearsal.result.usageChanges, [
    "conversion_logs.type would have room for 64 characters",
    "conversion_logs.type would have the choice(s) web, activity",
    "conversion_logs.audio_format would have room for 64 characters",
  ]);

  const first = await run();
  assert.deepEqual(first.result.createdFields, ["conversion_logs.tool"]);
  assert.deepEqual(first.result.usageChanges, [
    "conversion_logs.type has room for 64 characters",
    "conversion_logs.type has the choice(s) web, activity",
    "conversion_logs.audio_format has room for 64 characters",
  ]);
  assert.deepEqual(first.result.problems, []);
  assert.deepEqual(writes.filter((write) => write.includes("conversion_logs")), [
    "POST /fields/conversion_logs",
    "PATCH /fields/conversion_logs/type",
    "PATCH /fields/conversion_logs/type",
    "PATCH /fields/conversion_logs/audio_format",
  ]);
  assert.equal(
    collections.get(usageRecords.name)!.find((item) =>
      item.field === "audio_format"
    )!.schema.max_length,
    64,
  );
  const fields = collections.get(usageRecords.name)!;
  const type = fields.find((item) => item.field === "type")!;
  assert.equal(type.schema.max_length, 64);
  // Existing choices stay as they were, in their order; new ones follow.
  assert.deepEqual(type.meta.options, {
    allowOther: false,
    choices: [
      { text: "Automatic", value: "auto" },
      { text: "Slash command", value: "slash" },
      { text: "Message menu", value: "menu" },
      { text: "Button", value: "button" },
      { text: "Website", value: "web" },
      { text: "Activity", value: "activity" },
    ],
  });
  // Older rows have no tool, so the new field may be empty.
  assert.deepEqual(fields.find((item) => item.field === "tool")!.schema, {
    is_nullable: true,
    max_length: 64,
  });

  const before = writes.length;
  const second = await run();
  assert.equal(writes.length, before);
  assert.deepEqual(second.result.usageChanges, []);
  assert.deepEqual(second.result.createdFields, []);
  assert.ok(second.lines.includes("collection conversion_logs is up to date"));

  // A field of another type is reported and left alone.
  type.type = "integer";
  const odd = await run();
  assert.deepEqual(odd.result.problems, [
    "conversion_logs.type exists as integer, expected string. It was left as it is.",
  ]);
  assert.equal(writes.length, before);
});

Deno.test("a note or quotes around a setting do not change what it says", () => {
  for (
    const [written, meant] of [
      ["production", "production"],
      ["  production  ", "production"],
      ["production                       # without this no usage is recorded", "production"],
      ['"production"', "production"],
      ["'production' # live", "production"],
      ["cms\t# the CMS", "cms"],
      ["# nothing chosen", ""],
      ["", ""],
      // Only a note that follows a space is cut: this is one word.
      ["a#b", "a#b"],
    ] as const
  ) assert.equal(settingValue(written), meant, written);
  assert.equal(settingValue(undefined), "");

  for (const live of ["production", "Production", "prod", '"production" # live']) {
    assert.equal(namesProduction(live), true, live);
  }
  for (const other of [undefined, "", "development", "productions", "# production"]) {
    assert.equal(namesProduction(other), false, String(other));
  }
});

Deno.test("the worker says whether it records usage, and why not", () => {
  assert.deepEqual(
    recordingState("production   # without this no usage is recorded", true),
    { on: true, note: "Usage is recorded in the CMS." },
  );
  assert.deepEqual(recordingState("development", true), {
    on: false,
    note:
      'Usage is not recorded: ENV is "development". Set ENV=production to record it.',
  });
  assert.deepEqual(recordingState(undefined, true), {
    on: false,
    note: "Usage is not recorded: ENV is empty. Set ENV=production to record it.",
  });
  assert.deepEqual(recordingState("production", false), {
    on: false,
    note: "Usage is not recorded: API and CMS_TOKEN are not both set.",
  });
});
