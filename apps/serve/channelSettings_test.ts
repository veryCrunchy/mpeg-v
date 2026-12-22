import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { PreferencesStore, SCHEMA_VERSION } from "./preferencesStore.ts";
import { ChannelSettingsStore } from "./channelSettingsStore.ts";
import { addBlock, assertAllowed } from "./settingsStore.ts";
import { recordDeviceToolsByDefault as usual } from "../web/utils/core/metrics.ts";
import {
  resolveChannelSettings,
  validateGuildChannelChanges,
} from "../web/utils/core/channelSettings.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-settings-token");
const { handleBlocks, handleChannelSettings } = await import(
  "./channelSettings.ts"
);
const { handleMetrics, inputFormat, loadSummary, MetricOptionsStore, recordJob } =
  await import("./metrics.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

Deno.test("channel settings inherit from the server, then a thread's parent, then the channel itself", () => {
  assert.equal(resolveChannelSettings(undefined, ["1"]).autoConvert, true);
  const settings = {
    server: { autoConvert: false },
    channels: { "10": { autoConvert: true }, "20": {} },
  };
  assert.equal(resolveChannelSettings(settings, ["99"]).autoConvert, false);
  assert.equal(resolveChannelSettings(settings, ["10"]).autoConvert, true);
  assert.equal(
    resolveChannelSettings(settings, ["99", "10"]).autoConvert,
    true,
  );
  assert.equal(
    resolveChannelSettings(
      { server: {}, channels: { "10": { autoConvert: false } } },
      ["11", "10"],
    ).autoConvert,
    false,
  );
  assert.equal(
    resolveChannelSettings({
      server: {},
      channels: { "10": { autoConvert: false }, "11": { autoConvert: true } },
    }, ["11", "10"]).autoConvert,
    true,
  );
  for (
    const value of [
      { server: { autoConvert: "yes" } },
      { server: { unknown: true } },
      { channels: { abc: { autoConvert: true } } },
      { channels: [] },
      { other: {} },
      null,
      [],
      {
        channels: Object.fromEntries(
          Array.from({ length: 101 }, (_, index) => [String(index + 1), {}]),
        ),
      },
    ]
  ) assert.throws(() => validateGuildChannelChanges(value));
});
Deno.test("channel overrides persist per server, reset to inherit and stay bounded", async () => {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-channels-test-" });
  const path = `${directory}/settings.sqlite`;
  let database: PreferencesStore | undefined;
  try {
    database = new PreferencesStore(path);
    let store = new ChannelSettingsStore(database);
    assert.deepEqual(store.get("100"), { server: {}, channels: {} });
    store.patch("100", {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: true }, "6": { autoConvert: false } },
    });
    store.patch("200", { channels: { "5": { autoConvert: false } } });
    database.close();
    database = new PreferencesStore(path);
    store = new ChannelSettingsStore(database);
    assert.deepEqual(store.get("100"), {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: true }, "6": { autoConvert: false } },
    });
    assert.deepEqual(
      store.patch("100", {
        server: { autoConvert: null },
        channels: { "6": { autoConvert: null } },
      }),
      { server: {}, channels: { "5": { autoConvert: true } } },
    );
    assert.deepEqual(store.get("200").channels, { "5": { autoConvert: false } });
    assert.throws(() => store.patch("100", { server: { autoConvert: 1 } as never }));
    for (let batch = 0; batch < 5; batch++) {
      store.patch("300", {
        channels: Object.fromEntries(
          Array.from({ length: 100 }, (_, index) => [
            String(1000 + batch * 100 + index),
            { autoConvert: false },
          ]),
        ),
      });
    }
    assert.throws(
      () => store.patch("300", { channels: { "9999": { autoConvert: false } } }),
      { status: 409 },
    );
    assert.equal(Object.keys(store.get("300").channels).length, 500);
  } finally {
    database?.close();
    await Deno.remove(directory, { recursive: true });
  }
});
Deno.test("schema 1 databases upgrade in place and keep saved preferences", async () => {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-upgrade-test-" });
  const path = `${directory}/settings.sqlite`;
  try {
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE preferences (
      scope TEXT NOT NULL CHECK(scope IN ('user','guild')),
      owner_id TEXT NOT NULL,
      settings TEXT NOT NULL CHECK(json_valid(settings)),
      revision TEXT NOT NULL,
      PRIMARY KEY(scope, owner_id)
    ) STRICT; PRAGMA user_version=1;
    INSERT INTO preferences VALUES('user','100','{"fps":30}','11111111-1111-1111-1111-111111111111');`);
    old.close();
    const database = new PreferencesStore(path);
    try {
      assert.equal(database.get("user", "100").values.fps, 30);
      new ChannelSettingsStore(database).patch("1", {
        server: { autoConvert: false },
      });
      assert.equal(
        (database.database.prepare("PRAGMA user_version").get() as {
          user_version: number;
        }).user_version,
        SCHEMA_VERSION,
      );
    } finally {
      database.close();
    }
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
});
Deno.test("private channel settings and block routes require the service token", async () => {
  const database = new PreferencesStore(":memory:");
  const call = (
    handler: typeof handleChannelSettings,
    path: string,
    method = "GET",
    body?: unknown,
    allowed = true,
  ) =>
    handler(
      new Request(`http://local/${path}`, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      () => database,
      () => allowed,
    );
  try {
    for (const handler of [handleChannelSettings, handleBlocks]) {
      assert.equal(
        (await call(handler, "blocks", "GET", undefined, false)).status,
        401,
      );
    }
    assert.equal(
      (await call(handleChannelSettings, "channel-settings/abc")).status,
      404,
    );
    assert.equal(
      (await call(handleChannelSettings, "channel-settings/100", "PATCH", {
        changes: { server: { autoConvert: "no" } },
      })).status,
      400,
    );
    const saved = await call(
      handleChannelSettings,
      "channel-settings/100",
      "PATCH",
      { changes: { channels: { "7": { autoConvert: false } } } },
    );
    assert.equal(saved.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await saved.json(), {
      server: {},
      channels: { "7": { autoConvert: false } },
    });
    assert.deepEqual(
      await (await call(handleChannelSettings, "channel-settings/100")).json(),
      { server: {}, channels: { "7": { autoConvert: false } } },
    );
    assert.equal(
      (await call(handleChannelSettings, "channel-settings/100", "DELETE"))
        .status,
      405,
    );

    assert.equal(
      (await (await call(handleBlocks, "blocks/user/55")).json()).blocked,
      false,
    );
    assert.equal(
      (await call(handleBlocks, "blocks/user/55", "PUT", { reason: "spam" }))
        .status,
      200,
    );
    assert.equal(
      (await (await call(handleBlocks, "blocks/user/55")).json()).block.reason,
      "spam",
    );
    assert.equal(
      (await (await call(handleBlocks, "blocks")).json()).blocks.length,
      1,
    );
    await assert.rejects(
      () => assertAllowed({ userId: "55" }, () => database),
      { status: 403, message: /account/ },
    );
    await addBlock(database, "guild", "77", "abuse");
    await assert.rejects(
      () => assertAllowed({ userId: "56", guildId: "77" }, () => database),
      { status: 403, message: /server/ },
    );
    await assertAllowed({ userId: "56", guildId: "78" }, () => database);
    await assertAllowed(undefined, () => {
      throw new Error("storage must not open without an actor");
    });
    assert.equal(
      (await (await call(handleBlocks, "blocks/user/55", "DELETE")).json())
        .removed,
      true,
    );
    await assertAllowed({ userId: "55" }, () => database);
    assert.equal((await call(handleBlocks, "blocks/role/55")).status, 404);
  } finally {
    database.close();
  }
});

function cmsFetch(requests: URL[], posted: unknown[]) {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bearer synthetic-settings-token",
    );
    if (init?.method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      return Promise.resolve(Response.json({ data: {} }));
    }
    requests.push(url);
    const groups = url.searchParams.getAll("groupBy[]");
    let data: unknown[];
    if (groups[0] === "type") {
      data = [{ type: "menu", count: { id: "2" } }, {
        type: "auto",
        count: { id: "5" },
      }];
    } else if (groups[0] === "tool") {
      // The time per tool comes with the counts, in the same request.
      assert.equal(url.searchParams.get("aggregate[sum]"), "conversion_time");
      data = [{
        tool: "audio-to-video",
        count: { id: "5" },
        sum: { conversion_time: "1900" },
      }, {
        tool: "pdf",
        count: { id: "1" },
        sum: { conversion_time: "100" },
      }, {
        tool: "together",
        count: { id: "1" },
        sum: { conversion_time: "1500" },
      }];
    } else if (groups[0] === "channel_id") {
      assert.equal(url.searchParams.get("filter[channel_id][_nnull]"), "true");
      data = [{ channel_id: "900", count: { id: "4" } }];
    } else if (groups[0] === "audio_format") {
      data = [{ audio_format: "mp3", count: { id: "6" } }, {
        audio_format: "none",
        count: { id: "1" },
      }];
    } else if (groups.length === 3) {
      data = [{
        date_created_year: 2025,
        date_created_month: 11,
        date_created_day: 5,
        count: { id: "4" },
      }, {
        date_created_year: 2025,
        date_created_month: 10,
        date_created_day: 7,
        count: { id: 3 },
      }];
    } else {
      data = [{
        count: { id: "7" },
        sum: {
          input_size: "7000",
          output_size: "9000",
          file_duration: "120",
          conversion_time: "3500",
        },
        min: { date_created: "2025-01-02T03:04:05.000Z" },
        max: { date_created: "2025-11-05T11:16:34.212Z" },
        countDistinct: { user_id: "3", guild_id: "3" },
      }];
    }
    return Promise.resolve(Response.json({ data }));
  }) as typeof fetch;
}
Deno.test("usage statistics come from CMS aggregates, scoped to the requested account or server", async () => {
  const previous = Deno.env.get("API");
  Deno.env.set("API", "https://cms.example/");
  const requests: URL[] = [];
  try {
    const summary = await loadSummary("guild", "200", cmsFetch(requests, []));
    assert.equal(summary.total, 7);
    assert.equal(summary.inputBytes, 7000);
    assert.equal(summary.mediaMs, 120_000);
    // A visit to a shared room is time spent there, not time spent working.
    assert.equal(summary.processingMs, 2000);
    assert.equal(summary.roomMs, 1500);
    assert.deepEqual(summary.tools.at(-1), { key: "together", count: 1 });
    // Records that are not about a file name no format.
    assert.deepEqual(summary.formats, [{ key: "mp3", count: 6 }]);
    assert.equal(summary.members, 3);
    assert.equal(summary.servers, undefined);
    assert.deepEqual(summary.sources.map((item) => item.key), ["auto", "menu"]);
    assert.equal(summary.days.length, 30);
    assert.deepEqual(summary.days.at(-1), { key: "2025-11-05", count: 4 });
    assert.deepEqual(summary.days[0], { key: "2025-10-07", count: 3 });
    assert.deepEqual(summary.tools[0], { key: "audio-to-video", count: 5 });
    assert.deepEqual(summary.channels, [{ key: "900", count: 4 }]);
    assert.equal(requests.length, 6);
    for (const url of requests) {
      assert.equal(url.origin + url.pathname, "https://cms.example/items/conversion_logs");
      assert.equal(url.searchParams.get("filter[guild_id][_eq]"), "200");
      assert.equal(url.searchParams.get("fields"), null);
    }
    const global = await loadSummary("global", undefined, cmsFetch([], []));
    assert.equal(global.servers, 2);
    assert.equal(global.channels, undefined);
    const personal = await loadSummary("user", "100", cmsFetch([], []));
    assert.equal(personal.members, undefined);
    await assert.rejects(() => loadSummary("user", "abc", cmsFetch([], [])), {
      status: 400,
    });
    await assert.rejects(
      () =>
        loadSummary(
          "user",
          "100",
          (() =>
            Promise.resolve(new Response(null, { status: 500 }))) as typeof fetch,
        ),
      { status: 503 },
    );
  } finally {
    if (previous === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previous);
  }
});
Deno.test("job records carry whole numbers and no file name, and nobody can switch recording off", async () => {
  const previous = Deno.env.get("API");
  Deno.env.set("API", "https://cms.example");
  const database = new PreferencesStore(":memory:");
  const posted: Record<string, unknown>[] = [];
  const fetcher = cmsFetch([], posted);
  const job = {
    tool: "audio-to-video" as const,
    type: "auto",
    format: inputFormat("/attachments/1/2/Private_Name.MP3"),
    userId: "100",
    guildId: "200" as string | undefined,
    channelId: "300",
    date: "2026-01-02T03:04:05.000Z",
    milliseconds: 1433.6,
    inputSize: 256923,
    outputSize: 708000,
    duration: 14.37,
    bitrate: 128000,
  };
  const record = (value: Record<string, unknown>) =>
    recordJob(value as never, fetcher);
  try {
    assert.equal(inputFormat("no-extension"), "unknown");
    assert.equal(await record(job), true);
    assert.deepEqual(posted[0], {
      date_created: "2026-01-02T03:04:05.000Z",
      tool: "audio-to-video",
      type: "auto",
      file_name: null,
      audio_format: "mp3",
      user_id: "100",
      guild_id: "200",
      channel_id: "300",
      conversion_time: 1434,
      input_size: 256923,
      output_size: 708000,
      file_duration: 14,
      input_bitrate: 0,
      output_bitrate: 128000,
      cached: false,
    });
    assert.equal(
      await record({
        ...job,
        tool: "pdf",
        type: "slash",
        guildId: undefined,
        duration: undefined,
        bitrate: undefined,
      }),
      true,
    );
    assert.equal(posted[1]!.guild_id, "DM");
    assert.equal(posted[1]!.channel_id, null);
    assert.equal(posted[1]!.file_duration, 0);
    for (
      const invalid of [
        { ...job, userId: "abc" },
        { ...job, guildId: "elsewhere" },
        { ...job, type: "other" },
        { ...job, tool: "song" },
        { ...job, format: "mp3; drop" },
      ]
    ) assert.equal(await record(invalid), false);
    const options = new MetricOptionsStore(database);
    assert.deepEqual(options.get("user", "100"), {
      public: false,
      deviceTools: usual,
    });
    // Rows written while recording could be turned off still open, and change
    // nothing: the old choice is ignored and the job is recorded.
    database.database.exec(
      "INSERT INTO metrics_options(scope,owner_id,public,recording) VALUES('user','100',0,0),('guild','200',1,0)",
    );
    assert.deepEqual(options.get("user", "100"), {
      public: false,
      deviceTools: usual,
    });
    assert.deepEqual(await database.getStatsOptions("guild", "200"), {
      public: true,
      deviceTools: false,
    });
    assert.equal(await record(job), true);
    assert.equal(posted.length, 3);
    assert.throws(() => options.patch("user", "100", { public: "yes" }));
    assert.throws(() => options.patch("user", "100", { other: true }));
    assert.throws(() => options.patch("user", "100", { recording: false }));

    const call = (path: string, method = "GET", body?: unknown) =>
      handleMetrics(
        new Request(`http://local/metrics/${path}`, {
          method,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        () => database,
        () => true,
        fetcher,
      );
    assert.equal(
      (await handleMetrics(
        new Request("http://local/metrics/global"),
        () => database,
        () => false,
      )).status,
      401,
    );
    assert.deepEqual(await (await call("guild/200?options=1")).json(), {
      options: { public: true, deviceTools: false },
    });
    assert.deepEqual(
      await (await call("user/100", "PATCH", { options: { public: true } }))
        .json(),
      { options: { public: true, deviceTools: usual } },
    );
    // Recording is no longer an option anyone can send.
    const refused = await call("user/100", "PATCH", {
      options: { recording: false },
    });
    assert.equal(refused.status, 400);
    assert.equal((await refused.json()).error, "Unknown stats option.");
    assert.equal(await record(job), true);
    assert.equal(
      (await call("user/100", "PATCH", { options: { public: 1 } })).status,
      400,
    );
    const view = await (await call("user/4242")).json();
    assert.equal(view.summary.total, 7);
    assert.deepEqual(view.options, { public: false, deviceTools: usual });
    assert.equal((await call("global", "PATCH", {})).status, 405);
    assert.equal((await call("role/1")).status, 404);
  } finally {
    database.close();
    if (previous === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previous);
  }
});
