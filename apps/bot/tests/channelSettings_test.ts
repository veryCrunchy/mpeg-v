import { strict as assert } from "node:assert";
import { COMPONENTS_V2, EPHEMERAL, fake, withWorker } from "./helpers.ts";
const { ChannelSettingsStore } = await import(
  "../../serve/channelSettingsStore.ts"
);
const { MetricOptionsStore } = await import("../../serve/metrics.ts");
const { runSettings } = await import("../commands/slash/settings.ts");
const { default: Stats, runStats, runStatsOptions } = await import(
  "../commands/slash/stats.ts"
);
const { default: UserStats } = await import("../commands/menu/userStats.ts");
const { autoConvertEnabled } = await import("../utils/channelSettings.ts");
const { siteUrl } = await import("../utils/activity.ts");
const { buttonRoutes, channelRoutes, dispatch } = await import(
  "../utils/routes.ts"
);
const { customIds, plainText } = await import("../utils/ui.ts");

const press = async (customId: string, init: Parameters<typeof fake>[0] = {}) => {
  const made = fake({ customId, ...init });
  await dispatch(buttonRoutes, made.ctx as never);
  return made.log;
};

Deno.test("auto-convert panel needs Manage Server, applies per channel and resets to the default", async () => {
  await withWorker(async ({ database, calls }) => {
    const store = new ChannelSettingsStore(database);
    const denied = await press("mv:auto:server:off");
    assert.ok(calls.every((call) => !call.startsWith("PATCH")));
    assert.match(plainText(denied.last), /Not saved\..*Manage Server/);
    assert.equal(denied.last.flags, COMPONENTS_V2);
    assert.deepEqual(denied.last.allowed_mentions.parse, []);

    const channel = await press("mv:auto:set:300:off", { permissions: 32n });
    assert.deepEqual(store.get("200").channels, {
      "300": { autoConvert: false },
    });
    const text = plainText(channel.last);
    assert.match(text, /\*\*Server default\*\*\nOn in every channel/);
    assert.match(text, /\*\*Channel\*\* <#300>\nOff/);
    assert.match(text, /<#300> Off/);
    // The buttons for the channel on show keep pointing at that channel.
    assert.ok(customIds(channel.last).includes("mv:auto:set:300:default"));

    await press("mv:auto:server:off", { permissions: 8n });
    assert.deepEqual(store.get("200").server, { autoConvert: false });
    await press("mv:auto:set:301:on", { permissions: 32n });

    // A thread follows its parent; ordinary members can view but not list overrides.
    const viewer = fake({ channelId: "999", thread: { parentId: "301" } });
    await runSettings(viewer.ctx, "auto");
    const seen = plainText(viewer.log.last);
    assert.match(seen, /\*\*Server default\*\*\nOff in every channel/);
    assert.match(seen, /\*\*Channel\*\* <#301>\nOn/);
    assert.doesNotMatch(seen, /Channels with their own setting/);
    assert.match(seen, /needs the Manage Server permission/);

    // Choosing another channel only changes what is shown.
    const picked = fake({ customId: "mv:auto:chan", values: ["300"] });
    const before = calls.filter((call) => call.startsWith("PATCH")).length;
    await dispatch(channelRoutes, picked.ctx as never);
    assert.match(plainText(picked.log.last), /\*\*Channel\*\* <#300>\nOff/);
    assert.equal(
      calls.filter((call) => call.startsWith("PATCH")).length,
      before,
    );

    await press("mv:auto:set:300:default", { permissions: 32n });
    await press("mv:auto:server:on", { permissions: 32n });
    assert.deepEqual(store.get("200"), {
      server: { autoConvert: true },
      channels: { "301": { autoConvert: true } },
    });

    const dm = fake({ guildId: null, permissions: 32n });
    const requests = calls.length;
    await runSettings(dm.ctx, "auto");
    assert.equal(calls.length, requests);
    assert.match(plainText(dm.log.last), /inside a server/);
    const forged = await press("mv:auto:set:300:off", {
      guildId: null,
      permissions: 32n,
    });
    assert.match(plainText(forged.last), /inside a server/);
  });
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
  await withWorker(async ({ database, calls }) => {
    const mine = fake({ options: { private: true } });
    await runStats(mine.ctx, "user");
    assert.deepEqual(mine.log.deferred, [true]);
    assert.match(plainText(mine.log.last), /Your MPEG-V usage/);
    assert.match(plainText(mine.log.last), /Jobs: \*\*12\*\*/);
    assert.match(plainText(mine.log.last), /Only you can see these/);
    assert.deepEqual(mine.log.last.allowed_mentions.parse, []);
    assert.equal(mine.log.last.flags, COMPONENTS_V2);

    const member = fake();
    await runStats(member.ctx, "guild");
    assert.match(plainText(member.log.last), /private/);
    assert.equal(calls.at(-1), "GET /metrics/guild/200");

    // A server that has not shared its stats does not get them posted: the
    // public "working" note goes and the manager is answered privately.
    const manager = fake({ permissions: 32n });
    await runStats(manager.ctx, "guild");
    assert.deepEqual([manager.log.deferred, manager.log.deleted], [[false], 1]);
    assert.ok(manager.log.last.flags & EPHEMERAL);
    assert.match(plainText(manager.log.last), /Only people who can manage/);
    assert.match(plainText(manager.log.last), /This server's MPEG-V usage/);
    assert.match(plainText(manager.log.last), /Busiest channels: <#300> 12/);

    const options = fake();
    await runStatsOptions(options.ctx);
    assert.match(plainText(options.log.last), /Share my totals/);
    // Recording is not a choice, so the panel has no switch for it.
    assert.doesNotMatch(plainText(options.log.last), /Record my usage/);
    assert.ok(
      customIds(options.log.last).every((id) => !id.includes("recording")),
    );
    assert.ok(customIds(options.log.last).includes("mv:stats:opt:guild:public:1"));

    const refused = await press("mv:stats:opt:guild:public:1");
    assert.match(plainText(refused.last), /Manage Server/);
    assert.equal(
      new MetricOptionsStore(database).get("guild", "200").public,
      false,
    );
    await press("mv:stats:opt:guild:public:1", { permissions: 32n });
    assert.equal(
      new MetricOptionsStore(database).get("guild", "200").public,
      true,
    );
    // Once shared, anyone's `/stats server` is posted for the channel.
    const shared = fake();
    await runStats(shared.ctx, "guild");
    assert.equal(shared.log.deleted, 0);
    assert.equal(shared.log.last.flags, COMPONENTS_V2);
    assert.match(plainText(shared.log.last), /Anyone with the link/);
    assert.doesNotMatch(plainText(shared.log.last), /Options/);
    assert.ok(customIds(shared.log.last).includes("mv:del:100"));

    // A recording switch left on a panel from before the option was removed
    // saves nothing.
    const saves = calls.filter((call) => call.startsWith("PATCH")).length;
    const old = await press("mv:stats:opt:user:recording:0");
    assert.equal(old.replies.length, 1);
    assert.equal(
      calls.filter((call) => call.startsWith("PATCH")).length,
      saves,
    );

    // Someone else's numbers are shown only once they shared them.
    const menu = new UserStats();
    assert.equal(menu.toJSON().type, 2);
    const target = { id: "101", username: "some*one", bot: false };
    const hidden = fake({ extra: { target } });
    const requests = calls.length;
    await menu.run(hidden.ctx as never);
    assert.match(plainText(hidden.log.last), /some\\\*one.*has not shared/);
    assert.deepEqual(calls.slice(requests), ["GET /metrics/user/101"]);
    new MetricOptionsStore(database).patch("user", "101", { public: true });
    const open = fake({ extra: { target } });
    await menu.run(open.ctx as never);
    assert.match(plainText(open.log.last), /MPEG-V usage of some\\\*one/);
    assert.ok(!customIds(open.log.last).includes("mv:set:open:stats"));
  });
  assert.equal(
    siteUrl("/settings", { guild: "200" }, "https://example.com/x"),
    "https://example.com/settings?guild=200",
  );
  assert.equal(siteUrl("/settings", {}, "http://example.com"), undefined);
});
