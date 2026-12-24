import { strict as assert } from "node:assert";
import { test } from "node:test";
import { blockCard, noticeNote, noticeOutcome, sendBlockNotice, SUPPORT_SERVER } from "../server/utils/blockNotice";

const account = "111111111111111111", server = "333333333333333333", owner = "222222222222222222";
const site = "https://mpeg-v.example";
const words = (card: unknown[]) => JSON.stringify(card);

/** A Discord that answers each call with what `reply` gives, and keeps the calls. */
function discord(reply: (method: string, path: string, body: Record<string, unknown> | undefined) => [number, unknown]) {
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const path = String(input).replace("https://discord.com/api/v10", "");
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bot synthetic-bot-token");
    calls.push({ method, path, body });
    const [status, data] = reply(method, path, body);
    return Promise.resolve(Response.json(data, { status }));
  }) as typeof fetch;
  return { fetcher, calls };
}

test("an account's notice says what happened and how to ask for a review", () => {
  const card = blockCard({ scope: "user", id: account, note: "Scripted uploads", site });
  const text = words(card);
  assert.match(text, /Your account can no longer use MPEG-V/);
  assert.match(text, /Reason given:\*\* Scripted uploads/);
  assert.ok(text.includes(account));
  assert.ok(text.includes(SUPPORT_SERVER));
  assert.ok(text.includes(`${site}/terms`));
  // Without a reason for them, the line is left out.
  assert.ok(!words(blockCard({ scope: "user", id: account, site })).includes("Reason given"));
  // A site that is not a web address gets no button, which Discord would refuse.
  assert.ok(!words(blockCard({ scope: "user", id: account, site: "" })).includes("/terms"));
});

test("a server's notice names it as written, and says why the reader is told", () => {
  const dm = words(blockCard({ scope: "guild", id: server, name: "**Loud** [Studio](x)", site }));
  assert.ok(dm.includes("MPEG-V is blocked in \\\\*\\\\*Loud\\\\*\\\\* \\\\[Studio\\\\]\\\\(x\\\\)"));
  assert.match(dm, /because you own the server/);
  const posted = words(blockCard({ scope: "guild", id: server, site, inChannel: true }));
  assert.match(posted, /MPEG-V is blocked in your server/);
  assert.match(posted, /owner could not be reached/);
  assert.equal(noticeNote("  two\n lines  "), "two lines");
  assert.equal(noticeNote(7), "");
  assert.equal(noticeNote("x".repeat(900)).length, 300);
});

test("a blocked account is told by direct message, without mentions", async () => {
  const { fetcher, calls } = discord((_method, path) => path === "/users/@me/channels" ? [200, { id: "900" }] : [200, { id: "901" }]);
  assert.deepEqual(await sendBlockNotice("synthetic-bot-token", { scope: "user", id: account, note: "@everyone", site }, fetcher), { sent: "dm" });
  assert.deepEqual(calls.map((call) => `${call.method} ${call.path}`), ["POST /users/@me/channels", "POST /channels/900/messages"]);
  assert.deepEqual(calls[0]!.body, { recipient_id: account });
  assert.deepEqual(calls[1]!.body!.allowed_mentions, { parse: [] });
  assert.equal(calls[1]!.body!.flags, 1 << 15);
});

test("closed direct messages and a missing token are reported, never thrown", async () => {
  const closed = discord((_method, path) => path === "/users/@me/channels" ? [200, { id: "900" }] : [403, { code: 50007 }]);
  const result = await sendBlockNotice("synthetic-bot-token", { scope: "user", id: account, site }, closed.fetcher);
  assert.equal(result.sent, "none");
  assert.match(result.why!, /no direct messages/);
  assert.equal((await sendBlockNotice("", { scope: "user", id: account, site })).sent, "none");
  const down = (() => Promise.reject(new Error("offline"))) as typeof fetch;
  assert.equal((await sendBlockNotice("synthetic-bot-token", { scope: "guild", id: server, site }, down)).why, "Discord did not answer.");
});

test("a blocked server's owner is told, or its moderator channel when the owner cannot be reached", async () => {
  const guild = { name: "Studio", owner_id: owner, public_updates_channel_id: "700" };
  const reached = discord((method, path) => method === "GET" ? [200, guild] : path === "/users/@me/channels" ? [200, { id: "900" }] : [200, {}]);
  assert.deepEqual(await sendBlockNotice("synthetic-bot-token", { scope: "guild", id: server, site }, reached.fetcher), { sent: "dm" });
  assert.deepEqual(reached.calls[1]!.body, { recipient_id: owner });
  assert.match(JSON.stringify(reached.calls[2]!.body), /MPEG-V is blocked in Studio/);

  const closed = discord((method, path) => method === "GET" ? [200, guild] : path === "/users/@me/channels" ? [200, { id: "900" }] : path === "/channels/900/messages" ? [403, {}] : [200, {}]);
  assert.deepEqual(await sendBlockNotice("synthetic-bot-token", { scope: "guild", id: server, site }, closed.fetcher), { sent: "channel" });
  assert.equal(closed.calls.at(-1)!.path, "/channels/700/messages");
  assert.match(JSON.stringify(closed.calls.at(-1)!.body), /owner could not be reached/);

  const nowhere = discord((method, path) => method === "GET" ? [200, { name: "Studio", owner_id: owner }] : path === "/users/@me/channels" ? [400, {}] : [200, {}]);
  assert.equal((await sendBlockNotice("synthetic-bot-token", { scope: "guild", id: server, site }, nowhere.fetcher)).sent, "none");
  const absent = discord(() => [404, {}]);
  assert.equal((await sendBlockNotice("synthetic-bot-token", { scope: "guild", id: server, site }, absent.fetcher)).why, "The bot is not in that server.");
});

test("the admin reads what became of the notice", () => {
  assert.equal(noticeOutcome("user", { sent: "dm" }), "It was told by direct message.");
  assert.equal(noticeOutcome("guild", { sent: "dm" }), "Its owner was told by direct message.");
  assert.match(noticeOutcome("guild", { sent: "channel" }), /moderator channel/);
  assert.equal(noticeOutcome("user", { sent: "none", why: "The website has no bot token." }), "No notice was delivered. The website has no bot token.");
  assert.equal(noticeOutcome("user", undefined), "No notice was sent.");
});
