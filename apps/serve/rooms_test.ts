import { strict as assert } from "node:assert";
import { PreferencesStore } from "./preferencesStore.ts";
import { addBlock } from "./settingsStore.ts";
import type { JobRecord } from "./metrics.ts";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-room-token");
const {
  handleRooms,
  ROOM_ENTERED_MS,
  ROOM_RECORD_MS,
  ROOM_WAITING_MS,
  RoomStore,
} = await import("./rooms.ts");
const { handleRequest } = await import("./main.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

const saved = (name = "Plan.mvboard") => ({
  url: `https://cdn.discordapp.com/attachments/300/2/${name}?ex=1&hm=abc`,
  name,
  size: 120,
});
const input = (over: Record<string, unknown> = {}) => ({
  kind: "board" as const,
  channelId: "300",
  guildId: "200",
  starterId: "100",
  limit: 10 * 1024 * 1024,
  saved: [],
  ...over,
});
const token = (letter: string) => letter.repeat(40);

Deno.test("only someone who pressed Join may enter, from one Activity, for a while", () => {
  const store = new RoomStore();
  assert.throws(() => store.enter("900", "100", "one", 0), /Press Join/);
  store.join("900", "100", input({ name: "Plan", started: true, token: token("a") }), 0);
  // Not yet in any Activity: the room is waiting for them wherever they open it.
  assert.deepEqual(store.waiting("100", "one", 1), { id: "900", kind: "board", name: "Plan" });
  assert.equal(store.waiting("101", "one", 1), undefined);
  assert.throws(() => store.enter("900", "101", "one", 1), /Press Join/);
  const grant = store.enter("900", "100", "one", 2);
  assert.deepEqual(grant, { id: "900", ...input({ name: "Plan" }) });
  // Neither the token nor the start flag is handed on with the grant.
  assert.equal("token" in grant || "started" in grant, false);
  // Entering ties the Join to that Activity.
  assert.throws(() => store.enter("900", "100", "two", 3), /Press Join/);
  assert.equal(store.waiting("100", "two", 3), undefined);
  assert.deepEqual(store.waiting("100", "one", 3)?.id, "900");
  // Each connection keeps it alive; left alone it runs out.
  store.enter("900", "100", "one", ROOM_ENTERED_MS);
  store.enter("900", "100", "one", 2 * ROOM_ENTERED_MS - 1);
  assert.throws(
    () => store.enter("900", "100", "one", 3 * ROOM_ENTERED_MS),
    /Press Join/,
  );

  // A Join that is never used lapses.
  store.join("901", "102", input(), 0);
  assert.equal(store.waiting("102", "x", ROOM_WAITING_MS - 1)?.id, "901");
  assert.throws(() => store.enter("901", "102", "x", ROOM_WAITING_MS), /Press Join/);
  // The newest Join is the one shown.
  store.join("902", "103", input({ kind: "doc" }), 10);
  store.join("903", "103", input(), 20);
  assert.deepEqual(store.waiting("103", "x", 30), { id: "903", kind: "board" });
  // A launch that failed takes its Join back; an entered one stays.
  store.withdraw("903", "103");
  assert.equal(store.waiting("103", "x", 30)?.id, "902");
  store.enter("902", "103", "x", 40);
  store.withdraw("902", "103");
  assert.equal(store.enter("902", "103", "x", 50).kind, "doc");
});

Deno.test("people in the same Activity as someone in a room may follow them in", () => {
  const store = new RoomStore();
  store.join("900", "100", input({ name: "Plan" }), 0);
  // Not before the person who joined has entered through that Activity.
  assert.equal(store.waiting("101", "call", 1), undefined);
  store.enter("900", "100", "call", 2);
  assert.deepEqual(store.waiting("101", "call", 3), { id: "900", kind: "board", name: "Plan" });
  assert.equal(store.enter("900", "101", "call", 4).id, "900");
  // Someone in another Activity is not let in by that.
  assert.equal(store.waiting("102", "elsewhere", 5), undefined);
  assert.throws(() => store.enter("900", "102", "elsewhere", 5), /Press Join/);
  // Once nobody from that Activity is allowed any more, neither are newcomers.
  assert.equal(store.waiting("103", "call", 10 * ROOM_ENTERED_MS), undefined);
});

Deno.test("an invite lets someone into a room from an Activity of their own", async () => {
  const store = new RoomStore();
  store.join("900", "100", input({ name: "Plan" }), 0);
  store.enter("900", "100", "call", 1);
  // Not by being in some other Activity alone.
  assert.throws(() => store.enter("900", "102", "elsewhere", 2), /Press Join/);
  assert.deepEqual(store.invite("900", "102", 3), { id: "900", kind: "board", name: "Plan" });
  assert.deepEqual(store.waiting("102", "elsewhere", 4), { id: "900", kind: "board", name: "Plan" });
  assert.equal(store.enter("900", "102", "elsewhere", 5).id, "900");
  // Asked again while in the room: nothing about them changes.
  store.invite("900", "102", 6);
  assert.throws(() => store.enter("900", "102", "a-third", 7), /Press Join/);
  assert.equal(store.enter("900", "102", "elsewhere", 8).id, "900");
  // A room nobody noted, and one that was ended, take no invites.
  assert.throws(() => store.invite("901", "102", 9), /Press Join/);
  store.end("900", undefined, 10);
  assert.throws(() => store.invite("900", "103", 11), /ended in chat/);

  const routed = new RoomStore();
  routed.join("900", "100", input(), Date.now());
  const preferences = new PreferencesStore(":memory:");
  try {
    await addBlock(preferences, "user", "104", "spam");
    const ask = (user: string, method = "POST", allowed = true) =>
      handleRooms(
        new Request(`http://worker.internal/rooms/900/invited/${user}`, { method }),
        routed,
        () => allowed,
        () => preferences,
      );
    assert.equal((await ask("102", "POST", false)).status, 401);
    assert.equal((await ask("102", "GET")).status, 405);
    assert.equal((await ask("104")).status, 403);
    const answer = await ask("102");
    assert.deepEqual(await answer.json(), { room: { id: "900", kind: "board" } });
  } finally {
    preferences.close();
  }
});

Deno.test("a Join after a restart notes the room again from its message, and keeps what was known", () => {
  const store = new RoomStore();
  store.join("900", "100", input({ name: "Plan", token: token("a"), started: true }), 0);
  assert.deepEqual(store.state("900", 1), { ended: false, tokens: [token("a")] });
  // A later Join brings the message's files and no name; the name stays.
  store.join("900", "101", input({ saved: [saved()] }), 10);
  const grant = store.enter("900", "101", "one", 20);
  assert.equal(grant.name, "Plan");
  assert.deepEqual(grant.saved, [saved()]);
  // Tokens stop being offered shortly before Discord stops honouring them.
  assert.deepEqual(store.state("900", 14 * 60_000).tokens, [token("a")]);
  assert.deepEqual(store.state("900", 15 * 60_000).tokens, []);
  // A message nobody touched for a day is forgotten; an unknown one has nothing to say.
  assert.equal(store.size, 1);
  store.state("999", 15 * 60_000 + ROOM_RECORD_MS);
  assert.equal(store.size, 0);
  assert.deepEqual(store.state("999", 0), { ended: false, tokens: [] });
});

Deno.test("an ended room lets nobody in and keeps the token for one last save", () => {
  const store = new RoomStore();
  store.join("900", "100", input(), 0);
  store.enter("900", "100", "one", 1);
  store.end("900", token("e"), 2);
  assert.deepEqual(store.state("900", 3), { ended: true, tokens: [token("e")] });
  assert.throws(() => store.enter("900", "100", "one", 4), /ended in chat/);
  assert.throws(() => store.join("900", "101", input(), 5), /ended in chat/);
  assert.equal(store.waiting("100", "one", 6), undefined);
  assert.equal(store.waiting("101", "one", 6), undefined);
  // Ending a message this worker never heard of is remembered too.
  store.end("950", undefined, 7);
  assert.equal(store.state("950", 8).ended, true);
  const full = new RoomStore(1);
  full.join("1", "100", input(), 0);
  assert.throws(() => full.join("2", "100", input(), 1), /Try again shortly/);
  full.join("2", "100", input(), ROOM_RECORD_MS);
});

Deno.test("room routes need the service token, refuse blocked people and count a start once", async () => {
  const database = new PreferencesStore(":memory:");
  const store = new RoomStore();
  const records: JobRecord[] = [];
  const call = (path: string, method = "GET", body?: unknown, ok = true) =>
    handleRooms(
      new Request(`http://worker.example${path}`, {
        method,
        body: body === undefined || method === "GET"
          ? undefined
          : JSON.stringify(body),
      }),
      store,
      () => ok,
      () => database,
      (job) => records.push(job),
    );
  try {
    assert.equal((await call("/rooms/900/people/100", "PUT", input(), false)).status, 401);
    // The public entry point routes here and rejects a missing token.
    assert.equal(
      (await handleRequest(
        new Request("http://worker.example/rooms/900", { method: "GET" }),
      )).status,
      401,
    );
    for (
      const [path, method] of [
        ["/rooms/abc/people/100", "PUT"],
        ["/rooms/900/people/abc", "PUT"],
        ["/rooms/900/extra", "GET"],
        ["/rooms/waiting/abc", "POST"],
      ]
    ) assert.equal((await call(path, method, input())).status, 404, path);
    assert.equal((await call("/rooms/900", "POST", {})).status, 405);
    assert.equal((await call("/rooms/900/end", "GET")).status, 405);
    assert.equal((await call("/rooms/waiting/100", "GET")).status, 405);
    const invalid = await call("/rooms/900/people/100", "PUT", {
      ...input(),
      saved: [{ ...saved(), url: "https://example.com/Plan.mvboard" }],
    });
    assert.equal(invalid.status, 400);
    assert.equal((await call("/rooms/900/people/100", "POST", {})).status, 400);

    const started = await call(
      "/rooms/900/people/100",
      "PUT",
      input({ name: "Plan", token: token("a"), started: true }),
    );
    assert.equal(started.status, 200);
    assert.equal(started.headers.get("Cache-Control"), "no-store");
    // One record for the start: who and where, never the name.
    assert.deepEqual(records, [{
      tool: "room",
      type: "slash",
      format: "none",
      userId: "100",
      guildId: "200",
      channelId: "300",
      milliseconds: 0,
      inputSize: 0,
      outputSize: 0,
    }]);
    // A Join is not another start.
    assert.equal((await call("/rooms/900/people/101", "PUT", input())).status, 200);
    assert.equal(records.length, 1);
    assert.deepEqual(
      await (await call("/rooms/waiting/101", "POST", { instanceId: "one" })).json(),
      { room: { id: "900", kind: "board", name: "Plan" } },
    );
    assert.deepEqual(
      await (await call("/rooms/waiting/105", "POST", { instanceId: "one" })).json(),
      { room: null },
    );
    const refused = await call("/rooms/900/people/105", "POST", { instanceId: "one" });
    assert.equal(refused.status, 403);
    assert.match((await refused.json()).error, /Press Join on its message/);
    const grant = await (await call("/rooms/900/people/101", "POST", { instanceId: "one" })).json();
    assert.equal(grant.id, "900");
    assert.equal(grant.token, undefined);
    assert.deepEqual(await (await call("/rooms/900")).json(), { ended: false, tokens: [token("a")] });
    assert.deepEqual(await (await call("/rooms/900/people/101", "DELETE")).json(), { removed: true });

    // Blocked accounts and servers can neither start nor join, and are put out on their next connection.
    await addBlock(database, "user", "101", "spam");
    const blocked = await call("/rooms/900/people/101", "PUT", input());
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /terms of service/);
    assert.equal((await call("/rooms/900/people/101", "POST", { instanceId: "one" })).status, 403);
    await addBlock(database, "guild", "200", "spam");
    assert.equal((await call("/rooms/901/people/100", "PUT", input({ started: true }))).status, 403);
    assert.equal(records.length, 1);
    // In a private chat there is no server to be blocked.
    assert.equal(
      (await call("/rooms/902/people/100", "PUT", input({ guildId: undefined }))).status,
      200,
    );

    assert.deepEqual(await (await call("/rooms/902/end", "POST", { token: token("e") })).json(), { ended: true });
    assert.deepEqual(await (await call("/rooms/902")).json(), { ended: true, tokens: [token("e")] });
    const over = await call("/rooms/902/people/100", "POST", { instanceId: "one" });
    assert.equal(over.status, 410);
    assert.match((await over.json()).error, /ended in chat/);
  } finally {
    database.close();
  }
});
