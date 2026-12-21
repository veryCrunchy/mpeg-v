import { strict as assert } from "node:assert";
import type { CommandContext } from "seyfert";
import { PermissionsBitField } from "seyfert/lib/structures/extra/Permissions.js";
import { PreferencesStore } from "../../serve/preferencesStore.ts";
import { ChannelSettingsStore } from "../../serve/channelSettingsStore.ts";
const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-settings-token");
const { handleChannelSettings } = await import(
  "../../serve/channelSettings.ts"
);
const { handleMetrics, MetricOptionsStore } = await import(
  "../../serve/metrics.ts"
);
const { runAutoConvert } = await import("../commands/slash/settings.ts");
const { default: Stats, runStats, runStatsOptions } = await import(
  "../commands/slash/stats.ts"
);
const { autoConvertEnabled } = await import("../utils/channelSettings.ts");
const { siteUrl } = await import("../utils/activity.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

function context(
  options: Record<string, unknown>,
  permissions = 0n,
  extra: Record<string, unknown> = {},
) {
  const deferred: boolean[] = [],
    replies: { content: string; allowed_mentions: { parse: string[] } }[] = [];
  const ctx = {
    options,
    guildId: "200",
    channelId: "300",
    author: { id: "100" },
    member: { permissions: new PermissionsBitField(permissions) },
    deferReply: (privateReply: boolean) => deferred.push(privateReply),
    editOrReply: (body: typeof replies[number]) => replies.push(body),
    ...extra,
  } as unknown as CommandContext;
  return { ctx, deferred, replies };
}
const summary = {
  total: 12,
  inputBytes: 2048,
  outputBytes: 4096,
  mediaMs: 90_000,
  processingMs: 500,
  first: "2025-01-02T00:00:00.000Z",
  last: "2025-02-02T00:00:00.000Z",
  tools: [{ key: "audio-to-video", count: 12 }],
  sources: [{ key: "auto", count: 12 }],
  formats: [{ key: "mp3", count: 12 }],
  days: [{ key: "2025-02-02", count: 5 }],
};
async function withWorker(
  database: PreferencesStore,
  work: (calls: string[]) => Promise<void>,
) {
  const previous = Deno.env.get("STREAM"), previousApi = Deno.env.get("API");
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];
  Deno.env.set("STREAM", "http://worker.example");
  Deno.env.set("API", "https://cms.example");
  globalThis.fetch = (url, init) => {
    const request = new Request(url, init);
    calls.push(`${request.method} ${new URL(request.url).pathname}`);
    assert.equal(
      request.headers.get("Authorization"),
      "Bearer synthetic-settings-token",
    );
    return new URL(request.url).pathname.startsWith("/metrics/")
      ? handleMetrics(request, () => database, () => true, (() =>
        Promise.resolve(Response.json({
          data: [{
            count: { id: 12 },
            sum: { input_size: 2048, output_size: 4096, file_duration: 90 },
            max: { date_created: summary.last },
            countDistinct: { user_id: 4 },
            type: "auto",
            tool: "audio-to-video",
            audio_format: "mp3",
            channel_id: "300",
          }],
        }))) as typeof fetch)
      : handleChannelSettings(request, () => database, () => true);
  };
  try {
    await work(calls);
  } finally {
    globalThis.fetch = originalFetch;
    if (previous === undefined) Deno.env.delete("STREAM");
    else Deno.env.set("STREAM", previous);
    if (previousApi === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previousApi);
  }
}

Deno.test("auto-convert setting needs Manage Server, applies per channel and resets to the default", async () => {
  const database = new PreferencesStore(":memory:");
  const store = new ChannelSettingsStore(database);
  try {
    await withWorker(database, async (calls) => {
      const denied = context({ state: "off" });
      await runAutoConvert(denied.ctx);
      assert.equal(calls.length, 0);
      assert.match(denied.replies[0].content, /Manage Server/);
      assert.deepEqual(denied.deferred, [true]);

      const channel = context({ state: "off", channel: { id: "300" } }, 32n);
      await runAutoConvert(channel.ctx);
      assert.deepEqual(store.get("200").channels, {
        "300": { autoConvert: false },
      });
      assert.match(channel.replies[0].content, /Server default: On/);
      assert.match(channel.replies[0].content, /This channel: Off/);
      assert.match(channel.replies[0].content, /<#300> Off/);
      assert.deepEqual(channel.replies[0].allowed_mentions.parse, []);

      await runAutoConvert(context({ state: "off" }, 8n).ctx);
      assert.deepEqual(store.get("200").server, { autoConvert: false });
      await runAutoConvert(
        context({ state: "on", channel: { id: "301" } }, 32n).ctx,
      );

      // A thread follows its parent; ordinary members can view but not list overrides.
      const viewer = context({}, 0n, {
        channelId: "999",
        interaction: { channel: { isThread: () => true, parentId: "301" } },
      });
      await runAutoConvert(viewer.ctx);
      assert.match(viewer.replies[0].content, /Server default: Off/);
      assert.match(viewer.replies[0].content, /This channel: On/);
      assert.doesNotMatch(viewer.replies[0].content, /<#30/);

      await runAutoConvert(
        context({ state: "default", channel: { id: "300" } }, 32n).ctx,
      );
      await runAutoConvert(context({ state: "default" }, 32n).ctx);
      assert.deepEqual(store.get("200"), {
        server: {},
        channels: { "301": { autoConvert: true } },
      });

      const dm = context({ state: "off" }, 32n, { guildId: undefined });
      const before = calls.length;
      await runAutoConvert(dm.ctx);
      assert.equal(calls.length, before);
      assert.match(dm.replies[0].content, /inside a server/);
    });
  } finally {
    database.close();
  }
});
Deno.test("automatic conversion follows channel, thread parent and server settings and fails closed", async () => {
  const settings = {
    server: { autoConvert: false },
    channels: { "10": { autoConvert: true }, "11": { autoConvert: false } },
  };
  let lookups = 0;
  const message = (channelId: string, parentId?: string, guildId = "200") => ({
    guildId: guildId || undefined,
    channelId,
    channel: () => {
      lookups++;
      return Promise.resolve({ isThread: () => Boolean(parentId), parentId });
    },
  });
  const load = () => Promise.resolve(settings);
  assert.equal(await autoConvertEnabled(message("10"), load), true);
  assert.equal(await autoConvertEnabled(message("11"), load), false);
  assert.equal(lookups, 0);
  assert.equal(await autoConvertEnabled(message("50"), load), false);
  assert.equal(await autoConvertEnabled(message("51", "10"), load), true);
  assert.equal(lookups, 2);
  // Direct messages have no server settings, and no lookup is needed without overrides.
  assert.equal(
    await autoConvertEnabled(message("1", undefined, ""), () => {
      throw new Error("must not load settings for a direct message");
    }),
    true,
  );
  lookups = 0;
  assert.equal(
    await autoConvertEnabled(
      message("50"),
      () => Promise.resolve({ server: {}, channels: {} }),
    ),
    true,
  );
  assert.equal(lookups, 0);
  await assert.rejects(() =>
    autoConvertEnabled(message("50"), () => Promise.reject(new Error("down")))
  );
  await assert.rejects(() =>
    autoConvertEnabled({
      guildId: "200",
      channelId: "50",
      channel: () => Promise.reject(new Error("unknown channel")),
    }, load)
  );
});
Deno.test("stats stay private unless shared, and options need the right permission", async () => {
  const command = new Stats().toJSON();
  assert.deepEqual(command.options.map((option) => option.name), [
    "me",
    "server",
    "options",
  ]);
  const database = new PreferencesStore(":memory:");
  try {
    await withWorker(database, async (calls) => {
      const mine = context({});
      await runStats(mine.ctx, "user");
      assert.deepEqual(mine.deferred, [true]);
      assert.match(mine.replies[0].content, /Your MPEG-V usage/);
      assert.match(mine.replies[0].content, /Jobs: \*\*12\*\*/);
      assert.match(mine.replies[0].content, /Only you can see these/);
      assert.deepEqual(mine.replies[0].allowed_mentions.parse, []);

      const member = context({});
      await runStats(member.ctx, "guild");
      assert.match(member.replies[0].content, /private/);
      assert.equal(calls.at(-1), "GET /metrics/guild/200");

      const manager = context({}, 32n);
      await runStats(manager.ctx, "guild");
      assert.match(manager.replies[0].content, /This server's MPEG-V usage/);
      assert.match(manager.replies[0].content, /Busiest channels: <#300> 12/);

      const refused = context({ scope: "guild", public: true });
      await runStatsOptions(refused.ctx);
      assert.match(refused.replies[0].content, /Manage Server/);
      await runStatsOptions(context({ scope: "guild", public: true }, 32n).ctx);
      assert.equal(
        new MetricOptionsStore(database).get("guild", "200").public,
        true,
      );
      const shared = context({});
      await runStats(shared.ctx, "guild");
      assert.match(shared.replies[0].content, /Anyone with the link/);

      const optOut = context({ recording: false });
      await runStatsOptions(optOut.ctx);
      assert.match(optOut.replies[0].content, /Recording: Off/);
      assert.equal(
        new MetricOptionsStore(database).get("user", "100").recording,
        false,
      );
    });
  } finally {
    database.close();
  }
  assert.equal(
    siteUrl("/settings", { guild: "200" }, "https://example.com/x"),
    "https://example.com/settings?guild=200",
  );
  assert.equal(siteUrl("/settings", {}, "http://example.com"), undefined);
});
