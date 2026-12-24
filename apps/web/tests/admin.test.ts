import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  adminIds,
  discordNames,
  idList,
  installCounts,
  leaveGuild,
  profileOf,
  workerCall,
} from "../server/utils/admin";
import { ago, balanceBars, moment, type AdminInstallDay } from "../utils/core/admin";

const account = "111111111111111111", server = "333333333333333333";

test("admins are the account IDs in the setting and nothing else", () => {
  assert.deepEqual([...adminIds(`${account}, ${server}\n123`)], [account, server]);
  assert.equal(adminIds("").size, 0);
  assert.equal(adminIds(undefined).size, 0);
  assert.equal(adminIds("everyone,*,true").size, 0);
});

test("only listed requests reach the worker", () => {
  assert.deepEqual(workerCall("GET", "usage", "30"), { method: "GET", path: "/admin/usage?days=30" });
  // A span that is no plain number is left to the worker's own default.
  assert.equal(workerCall("GET", "installs", "30&x=1")?.path, "/admin/installs");
  assert.equal(workerCall("GET", "errors", ["7", "9"])?.path, "/admin/errors");
  assert.equal(workerCall("GET", "errors/7c0e7a3e-0000-4000-8000-000000000001")?.path, "/admin/errors/7c0e7a3e-0000-4000-8000-000000000001");
  assert.equal(workerCall("GET", "shares")?.path, "/admin/shares");
  assert.equal(workerCall("GET", "blocks")?.path, "/blocks");

  const block = workerCall("PUT", `blocks/user/${account}`);
  assert.deepEqual(block, { method: "PUT", path: `/blocks/user/${account}`, body: true, action: `blocked account ${account}` });
  assert.equal(workerCall("DELETE", `blocks/guild/${server}`)?.action, `unblocked server ${server}`);
  const share = "abcdefghijklmnopqrstuvwx23";
  assert.equal(workerCall("DELETE", `shares/${share}`)?.path, `/shares/admin/${share}`);

  for (
    const [method, path] of [
      ["GET", "preferences/user/1"],
      ["GET", "errors/../../blocks"],
      ["GET", "usage/extra"],
      ["POST", "usage"],
      ["PUT", "blocks/channel/123"],
      ["PUT", "blocks/user/0123"],
      ["PUT", "blocks/user/123/extra"],
      ["DELETE", "shares/short"],
      ["DELETE", "shares/../admin"],
      ["DELETE", "usage"],
      ["PATCH", `blocks/user/${account}`],
    ] as const
  ) assert.equal(workerCall(method, path), undefined, `${method} ${path}`);
});

test("a page of IDs is cleaned before it is looked up", () => {
  assert.deepEqual(idList(`${account},abc,${account},,${server}`), [account, server]);
  assert.equal(idList(Array.from({ length: 60 }, (_, index) => String(1000 + index)).join(",")).length, 40);
  assert.deepEqual(idList(undefined), []);
});

test("names come from Discord with the bot token, are remembered, and an ID it does not show is left out", async () => {
  const asked: string[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    asked.push(url);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bot synthetic-bot-token");
    if (url.endsWith("/users/2001")) return Promise.resolve(Response.json({ username: "sam", global_name: "Sam", avatar: "a1b2" }));
    if (url.includes("/guilds/3001")) return Promise.resolve(Response.json({ name: "Studio", icon: null, approximate_member_count: 42, owner_id: "2001" }));
    return Promise.resolve(new Response("{}", { status: 404 }));
  }) as typeof fetch;
  const names = await discordNames("synthetic-bot-token", { users: ["2001", "2002"], guilds: ["3001"] }, fetcher);
  assert.deepEqual(names.users, { "2001": { name: "Sam", handle: "sam", image: "https://cdn.discordapp.com/avatars/2001/a1b2.webp?size=64" } });
  assert.deepEqual(names.guilds, { "3001": { name: "Studio", members: 42, ownerId: "2001" } });
  assert.ok(asked.some((url) => url.endsWith("/guilds/3001?with_counts=true")));
  const before = asked.length;
  assert.equal((await profileOf("synthetic-bot-token", "user", "2001", fetcher))?.name, "Sam");
  // What Discord would not show is remembered too.
  assert.equal(await profileOf("synthetic-bot-token", "user", "2002", fetcher), null);
  assert.equal(asked.length, before);
});

test("without an answer from Discord nothing is remembered", async () => {
  let calls = 0;
  const busy = (() => { calls++; return Promise.resolve(new Response("{}", { status: 429 })); }) as typeof fetch;
  assert.equal(await profileOf("synthetic-bot-token", "user", "2003", busy), undefined);
  assert.equal(await profileOf("synthetic-bot-token", "user", "2003", busy), undefined);
  assert.equal(calls, 2);
  assert.equal(await profileOf("", "user", "2004", busy), undefined);
  assert.equal(calls, 2);
});

test("install counts and leaving a server go through the bot token", async () => {
  const calls: { url: string; method?: string }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method });
    if (url.endsWith("/applications/@me")) return Promise.resolve(Response.json({ approximate_guild_count: 5120, approximate_user_install_count: 340 }));
    if (url.endsWith("/users/@me/guilds/3002")) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.resolve(new Response("{}", { status: 403 }));
  }) as typeof fetch;
  assert.equal(await installCounts("", fetcher, 1), null);
  assert.deepEqual(await installCounts("synthetic-bot-token", fetcher, 1), { servers: 5120, accounts: 340 });
  assert.equal(await leaveGuild("synthetic-bot-token", "3002", fetcher), true);
  assert.equal(calls.at(-1)?.method, "DELETE");
  assert.equal(await leaveGuild("synthetic-bot-token", "3003", fetcher), false);
});

test("times read short, and many days become weeks that end on the last day", () => {
  const now = Date.UTC(2026, 11, 24, 12);
  assert.equal(ago(now - 20_000, now), "just now");
  assert.equal(ago(new Date(now - 5 * 60_000).toISOString(), now), "5 min ago");
  assert.equal(ago(now - 3 * 3_600_000, now), "3 h ago");
  assert.equal(ago(now - 5 * 86_400_000, now), "5 d ago");
  assert.equal(ago("2023-10-05T10:00:00Z", now), "5 Oct 2023");
  assert.equal(ago(null, now), "–");
  assert.equal(moment("2026-12-24T22:10:14Z"), "24 Dec, 22:10");

  const days: AdminInstallDay[] = Array.from({ length: 16 }, (_, index) => ({
    key: `2026-12-${String(index + 9).padStart(2, "0")}`,
    added: 1,
    removed: index === 15 ? 4 : 0,
    userAdded: 2,
    userRemoved: 0,
  }));
  assert.equal(balanceBars(days, "servers").length, 16);
  const weeks = balanceBars(days, "servers", 10);
  assert.deepEqual(weeks, [
    { key: "2026-12-09", until: "2026-12-10", up: 2, down: 0 },
    { key: "2026-12-11", until: "2026-12-17", up: 7, down: 0 },
    { key: "2026-12-18", until: "2026-12-24", up: 7, down: 4 },
  ]);
  assert.equal(balanceBars(days, "accounts", 10).at(-1)!.up, 14);
});
