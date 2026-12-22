import { strict as assert } from "node:assert";
import { test } from "node:test";
import { guildAccess, joinedGuilds, manageableGuilds } from "../server/utils/guildAccess";
import { serviceJson } from "../server/utils/service";
import {
  resolveChannelSettings,
  validateGuildChannelChanges,
} from "../utils/core/channelSettings";
import { formatBytes, formatDuration, validateMetricOptions } from "../utils/core/metrics";

const guild = (permissions: string, owner = "1") => ({
  name: "Synthetic",
  owner_id: owner,
  roles: [
    { id: "100", permissions },
    { id: "200", permissions: "32" },
    { id: "300", permissions: "0" },
  ],
});
const channels = [
  { id: "10", type: 4, name: "Music", position: 1 },
  { id: "11", type: 0, name: "clips", position: 2, parent_id: "10" },
  { id: "12", type: 0, name: "general", position: 0 },
  {
    id: "13",
    type: 0,
    name: "staff",
    position: 1,
    parent_id: "10",
    permission_overwrites: [
      { id: "100", deny: "1024", allow: "0" },
      { id: "300", allow: "1024", deny: "0" },
    ],
  },
  {
    id: "14",
    type: 2,
    name: "voice",
    position: 3,
    permission_overwrites: [{ id: "55", deny: "1024", allow: "0" }],
  },
  { id: "15", type: 11, name: "a thread", parent_id: "11" },
];
function discord(roles: string[], everyone = "1024", status?: Record<string, number>) {
  const paths: string[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/v10", "");
    paths.push(path);
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bot synthetic-bot-token",
    );
    const key = path.includes("/members/")
      ? "member"
      : path.endsWith("/channels")
      ? "channels"
      : "guild";
    if (status?.[key]) return new Response(null, { status: status[key] });
    return Response.json(
      key === "member" ? { roles } : key === "channels" ? channels : guild(everyone),
    );
  }) as typeof fetch;
  return { fetcher, paths };
}
test("channel lists follow Discord role and overwrite rules for the signed-in member", async () => {
  const member = await guildAccess(
    "synthetic-bot-token",
    "100",
    "55",
    discord([]).fetcher,
  );
  assert.equal(member.canManage, false);
  // Uncategorised first, then by category; hidden and non-postable channels are left out.
  assert.deepEqual(member.channels.map((item) => item.name), [
    "general",
    "clips",
  ]);
  assert.equal(member.channels[1]!.category, "Music");
  assert.equal(member.allChannelIds.has("13"), true);

  const manager = await guildAccess(
    "synthetic-bot-token",
    "100",
    "56",
    discord(["200", "300"]).fetcher,
  );
  assert.equal(manager.canManage, true);
  assert.deepEqual(manager.channels.map((item) => item.name), [
    "general",
    "voice",
    "staff",
    "clips",
  ]);

  const admin = await guildAccess(
    "synthetic-bot-token",
    "100",
    "55",
    discord([], "8").fetcher,
  );
  assert.equal(admin.canManage, true);
  assert.equal(admin.channels.length, 4);
  const owner = await guildAccess(
    "synthetic-bot-token",
    "100",
    "1",
    discord([], "0").fetcher,
  );
  assert.equal(owner.canManage, true);
  assert.equal(owner.channels.length, 4);
});
test("server access fails closed when the bot, the member or the token is missing", async () => {
  await assert.rejects(() => guildAccess("", "100", "55"), { statusCode: 503 });
  await assert.rejects(
    () => guildAccess("synthetic-bot-token", "abc", "55"),
    { statusCode: 400 },
  );
  await assert.rejects(
    () =>
      guildAccess(
        "synthetic-bot-token",
        "100",
        "55",
        discord([], "1024", { guild: 404 }).fetcher,
      ),
    { statusCode: 404 },
  );
  await assert.rejects(
    () =>
      guildAccess(
        "synthetic-bot-token",
        "100",
        "55",
        discord([], "1024", { member: 404 }).fetcher,
      ),
    { statusCode: 403 },
  );
  await assert.rejects(
    () =>
      guildAccess(
        "synthetic-bot-token",
        "100",
        "55",
        discord([], "1024", { channels: 429 }).fetcher,
      ),
    { statusCode: 503 },
  );
});
test("the server picker lists only servers the person can manage", async () => {
  const fetcher = (async () =>
    Response.json([
      { id: "3", name: "Zeta", permissions: "32", icon: "ab".repeat(16) },
      { id: "4", name: "Member only", permissions: "1024" },
      { id: "5", name: "Alpha", owner: true, permissions: "0" },
      { id: "6", name: "Admin", permissions: "8", icon: "../not-a-hash" },
      { id: "bad", name: "Invalid", permissions: "8" },
    ])) as typeof fetch;
  assert.deepEqual(await manageableGuilds("Bearer synthetic", fetcher), [
    { id: "6", name: "Admin", icon: null },
    { id: "5", name: "Alpha", icon: null },
    {
      id: "3",
      name: "Zeta",
      icon: `https://cdn.discordapp.com/icons/3/${"ab".repeat(16)}.webp?size=64`,
    },
  ]);
  await assert.rejects(
    () =>
      manageableGuilds(
        "Bearer synthetic",
        (async () => new Response(null, { status: 401 })) as typeof fetch,
      ),
    { statusCode: 403 },
  );
});
test("the server list keeps only servers the bot has joined", async () => {
  const asked: string[] = [];
  const status: Record<string, number> = { "701": 200, "702": 404, "703": 403, "704": 503 };
  const fetcher = (async (url: string, init?: RequestInit) => {
    const id = new URL(url).pathname.split("/").pop()!;
    asked.push(id);
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bot synthetic-bot-token",
    );
    return status[id] === 200
      ? Response.json({ id })
      : new Response(null, { status: status[id] });
  }) as typeof fetch;
  const guilds = ["701", "702", "703", "704"].map((id) => ({ id }));
  const ids = async (now: number) =>
    (await joinedGuilds("synthetic-bot-token", guilds, fetcher, now)).map((item) => item.id);
  // An unclear answer (704) keeps the server listed.
  assert.deepEqual(await ids(1_000), ["701", "704"]);
  assert.deepEqual(asked.sort(), ["701", "702", "703", "704"]);
  // Clear answers are remembered; the unclear one is asked again.
  asked.length = 0;
  assert.deepEqual(await ids(2_000), ["701", "704"]);
  assert.deepEqual(asked, ["704"]);
  // A missing server is checked again after a minute, in case the bot was added.
  asked.length = 0;
  status["702"] = 200;
  assert.deepEqual(await ids(70_000), ["701", "702", "704"]);
  assert.deepEqual(asked.sort(), ["702", "703", "704"]);
  // Without a bot token nothing can be checked, so nothing is hidden.
  assert.deepEqual(await joinedGuilds("", guilds, fetcher), guilds);
});
test("worker replies pass on client messages and hide internal failures", async () => {
  const reply = (status: number, body?: unknown) =>
    (async (url: string, init?: RequestInit) => {
      assert.equal(url, "http://worker.example/channel-settings/100");
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer synthetic-service-token",
      );
      return body === undefined
        ? new Response(null, { status })
        : Response.json(body, { status });
    }) as typeof fetch;
  const call = (fetcher: typeof fetch) =>
    serviceJson(
      "http://worker.example/",
      "synthetic-service-token",
      "/channel-settings/100",
      "GET",
      undefined,
      fetcher,
    );
  assert.deepEqual(await call(reply(200, { server: {}, channels: {} })), {
    server: {},
    channels: {},
  });
  await assert.rejects(() => call(reply(409, { error: "Too many overrides." })), {
    statusCode: 409,
    statusMessage: "Too many overrides.",
  });
  await assert.rejects(() => call(reply(500, { error: "stack trace" })), {
    statusCode: 503,
  });
  await assert.rejects(() => call(reply(401)), { statusCode: 503 });
  await assert.rejects(() => serviceJson("", "", "/x"), { statusCode: 503 });
});
test("shared channel and stats models validate input and format totals", () => {
  assert.equal(
    resolveChannelSettings({ server: { autoConvert: false }, channels: {} }, ["1"])
      .autoConvert,
    false,
  );
  assert.throws(() => validateGuildChannelChanges({ server: { autoConvert: 1 } }));
  assert.deepEqual(validateMetricOptions({ public: true }), { public: true });
  assert.throws(() => validateMetricOptions({ public: "yes" }));
  assert.throws(() => validateMetricOptions({ admin: true }));
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KiB");
  assert.equal(formatBytes(875012637953), "815 GiB");
  assert.equal(formatDuration(45_000), "45 s");
  assert.equal(formatDuration(22468046000), "260 days");
});
