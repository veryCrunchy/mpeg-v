import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { createHub, cleanName, TogetherError, type Hub, type Peer } from "../server/utils/together";
import {
  activityPeople,
  admitToActivity,
  discordProfile,
} from "../server/utils/togetherAccess";
import { linkRoom, type LinkEvent, type SocketLike } from "../utils/together/client";
import {
  awarenessFrame,
  CloseCode,
  Frame,
  readAwareness,
  readFrame,
  SyncStep,
  syncFrame,
} from "../utils/together/protocol";

const ROOM = "d:instance-1";
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** Lets queued deliveries run until nothing is left in flight. */
const settle = async () => {
  for (let round = 0; round < 8; round++) await tick();
};

/** A socket that talks to the hub in memory, delivering every frame on a later turn. */
class MemorySocket implements SocketLike {
  static all: MemorySocket[] = [];
  binaryType = "";
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  peer: Peer | undefined;
  constructor(private hub: Hub, address: string) {
    MemorySocket.all.push(this);
    const query = new URL(address, "http://relay").searchParams;
    queueMicrotask(() => {
      const session = hub.redeem(query.get("ticket"));
      if (!session) return this.ended(1006, "");
      this.readyState = 1;
      this.peer = hub.connect(session, Number(query.get("client")), {
        send: (data) =>
          queueMicrotask(() => {
            if (this.readyState === 1) this.onmessage?.({ data: data.slice() });
          }),
        close: (code, reason) => queueMicrotask(() => this.ended(code, reason)),
      });
      this.onopen?.({});
    });
  }
  private ended(code: number, reason: string) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
  send(data: Uint8Array) {
    const copy = data.slice();
    queueMicrotask(() => {
      if (this.peer && this.readyState === 1) this.hub.receive(this.peer, copy);
    });
  }
  /** An orderly close: frames already sent arrive first, as on a real socket. */
  close(code = 1000, reason = "") {
    queueMicrotask(() => {
      if (this.peer) this.hub.leave(this.peer);
      this.ended(code, reason);
    });
  }
  /** The network vanishing: frames in flight are lost and the browser sees an abnormal close. */
  cut() {
    if (this.peer) this.hub.leave(this.peer);
    this.readyState = 2;
    queueMicrotask(() => this.ended(1006, ""));
  }
}

interface Client {
  doc: Y.Doc;
  awareness: Awareness;
  events: LinkEvent[];
  link: ReturnType<typeof linkRoom>;
  socket: () => MemorySocket;
  status: () => string;
  leave: () => void;
}
const clients: Client[] = [];
function join(
  hub: Hub,
  user: { id: string; name: string },
  options: { room?: string; doc?: Y.Doc; verified?: boolean; patience?: number; batchMs?: number } = {},
): Client {
  const doc = options.doc ?? new Y.Doc();
  const awareness = new Awareness(doc);
  const events: LinkEvent[] = [];
  let socket: MemorySocket;
  const link = linkRoom({
    doc,
    awareness,
    ticket: async () => ({
      ticket: hub.issue(
        options.room ?? ROOM,
        { ...user, avatar: null },
        options.verified ?? true,
      ),
      path: "/socket",
    }),
    open: (address) => (socket = new MemorySocket(hub, address)),
    on: (event) => events.push(event),
    retryMs: () => 5,
    pingMs: 1_000_000,
    patience: options.patience,
    batchMs: options.batchMs ?? 0,
  });
  link.connect();
  const client: Client = {
    doc,
    awareness,
    events,
    link,
    socket: () => socket,
    status: () => link.status(),
    leave: () => {
      link.destroy();
      awareness.destroy();
    },
  };
  clients.push(client);
  return client;
}
function done(hub: Hub) {
  for (const client of clients.splice(0)) client.leave();
  hub.stop();
}
const text = (client: Client) => client.doc.getText("t").toString();
const names = (client: Client) =>
  [...client.awareness.getStates().entries()]
    .filter(([id]) => id !== client.doc.clientID)
    .map(([, state]) => (state as { user?: { name?: string } }).user?.name)
    .sort();

test("two people typing at once end up with the same text", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  assert.equal(ada.status(), "online");
  assert.equal(ben.status(), "online");
  // Both type before either has heard from the other.
  ada.doc.getText("t").insert(0, "hello ");
  ben.doc.getText("t").insert(0, "world ");
  ada.doc.getMap("m").set("a", 1);
  ben.doc.getMap("m").set("b", 2);
  await settle();
  assert.equal(text(ada), text(ben));
  assert.equal(text(ada).length, 12);
  assert.deepEqual(ada.doc.getMap("m").toJSON(), { a: 1, b: 2 });
  assert.deepEqual(ben.doc.getMap("m").toJSON(), { a: 1, b: 2 });
  for (let round = 0; round < 20; round++) {
    ada.doc.getText("t").insert(round, "a");
    ben.doc.getText("t").insert(0, "b");
    if (round % 5 === 0) await tick();
  }
  await settle();
  assert.equal(text(ada), text(ben));
  assert.equal(text(ada).length, 52);
  done(hub);
});

test("a burst of changes leaves as a few frames, not one each", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" }, { batchMs: 20 });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  const peer = ada.socket().peer!;
  let frames = 0;
  const receive = hub.receive;
  hub.receive = (from, data) => {
    if (from === peer) frames++;
    receive(from, data);
  };
  // A drag: a hundred small moves and pointer positions in one go.
  for (let step = 0; step < 100; step++) {
    ada.doc.getMap("m").set("x", step);
    ada.awareness.setLocalState({ pointer: { x: step, y: 0 } });
  }
  assert.equal(ben.doc.getMap("m").get("x"), undefined, "nothing has left yet");
  await tick(60);
  await settle();
  assert.equal(ben.doc.getMap("m").get("x"), 99);
  assert.deepEqual(
    (ben.awareness.getStates().get(ada.doc.clientID) as { pointer: unknown }).pointer,
    { x: 99, y: 0 },
  );
  assert.equal(frames, 2, "one frame of changes and one of presence");
  // Leaving sends what is still waiting.
  ada.doc.getMap("m").set("last", true);
  ada.leave();
  await settle();
  assert.equal(ben.doc.getMap("m").get("last"), true);
  done(hub);
});

test("someone joining late gets everything and sees who is there", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  ada.doc.getText("t").insert(0, "before you came");
  ada.awareness.setLocalState({ view: "board-1" });
  ben.awareness.setLocalState({ view: "doc-1" });
  await settle();
  const cy = join(hub, { id: "3", name: "Cy" });
  await settle();
  assert.equal(text(cy), "before you came");
  assert.deepEqual(names(cy), ["Ada", "Ben"]);
  const welcome = cy.events.find((event) => event.type === "welcome");
  assert.ok(welcome?.type === "welcome");
  assert.equal(welcome.welcome.user.name, "Cy");
  assert.match(welcome.welcome.user.color, /^#[0-9a-f]{6}$/);
  // Three people in one room get three different colours.
  const colours = new Set(hub.people(ROOM).map((person) => person.color));
  assert.equal(colours.size, 3);
  // When Cy starts looking at something, the others learn it.
  cy.awareness.setLocalState({ view: "doc-1" });
  await settle();
  assert.deepEqual(names(ada), ["Ben", "Cy"]);
  cy.leave();
  await settle();
  assert.deepEqual(names(ada), ["Ben"]);
  done(hub);
});

test("names and colours come from the relay, never from the browser", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" });
  const mal = join(hub, { id: "2", name: "Mal" });
  await settle();
  mal.awareness.setLocalState({ view: "x", user: { id: "1", name: "Ada", color: "#000000" } });
  await settle();
  const seen = ada.awareness.getStates().get(mal.doc.clientID) as {
    view: string;
    user: { id: string; name: string; color: string };
  };
  assert.equal(seen.user.name, "Mal");
  assert.equal(seen.user.id, "2");
  assert.notEqual(seen.user.color, "#000000");
  assert.equal(seen.view, "x");
  // Speaking for someone else's document is ignored.
  ada.awareness.setLocalState({ view: "board" });
  await settle();
  hub.receive(
    mal.socket().peer!,
    awarenessFrame([{ clientId: ada.doc.clientID, clock: 999, state: "null" }]),
  );
  hub.receive(
    mal.socket().peer!,
    awarenessFrame([{
      clientId: ada.doc.clientID,
      clock: 999,
      state: JSON.stringify({ view: "hijacked" }),
    }]),
  );
  await settle();
  const ben = join(hub, { id: "3", name: "Ben" });
  await settle();
  assert.deepEqual(names(ben), ["Ada", "Mal"]);
  assert.equal(
    (ben.awareness.getStates().get(ada.doc.clientID) as { view: string }).view,
    "board",
  );
  assert.equal(mal.status(), "online");
  done(hub);
});

test("a dropped connection catches up by itself, both ways", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  ada.awareness.setLocalState({ view: "a" });
  ben.awareness.setLocalState({ view: "b" });
  ada.doc.getText("t").insert(0, "one ");
  await settle();
  const first = ben.socket();
  first.cut();
  await tick();
  assert.equal(ben.status(), "offline");
  assert.deepEqual(names(ada), []);
  assert.deepEqual(names(ben), []);
  // Both keep working while apart.
  ben.doc.getText("t").insert(4, "ben ");
  ada.doc.getText("t").insert(0, "ada ");
  await tick(30);
  await settle();
  assert.notEqual(ben.socket(), first);
  assert.equal(ben.status(), "online");
  assert.equal(text(ada), text(ben));
  assert.ok(text(ada).includes("ben ") && text(ada).includes("ada "));
  // Presence is back without either side touching anything.
  assert.deepEqual(names(ada), ["Ben"]);
  assert.deepEqual(names(ben), ["Ada"]);
  done(hub);
});

test("a page that is put away leaves the room at once and can join again", async () => {
  const hub = createHub();
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  ada.awareness.setLocalState({ view: "a" });
  ben.awareness.setLocalState({ view: "b" });
  await settle();
  assert.deepEqual(names(ada), ["Ben"]);
  ben.link.leave();
  await settle();
  // Gone for the others straight away, and no retry is waiting.
  assert.equal(ben.status(), "offline");
  assert.deepEqual(names(ada), []);
  assert.equal(hub.people(ROOM).length, 1);
  ada.doc.getText("t").insert(0, "while away ");
  await tick(30);
  assert.equal(ben.status(), "offline");
  ben.link.connect();
  await settle();
  assert.equal(ben.status(), "online");
  assert.equal(text(ben), "while away ");
  assert.deepEqual(names(ada), ["Ben"]);
  done(hub);
});

test("an empty room is kept briefly, then forgotten, and a device can bring it back", async () => {
  let now = 1_000_000;
  const hub = createHub({ now: () => now });
  const ada = join(hub, { id: "1", name: "Ada" });
  await settle();
  ada.doc.getText("t").insert(0, "notes");
  await settle();
  const first = ada.socket();
  first.cut();
  ada.link.destroy();
  await settle();
  assert.equal(hub.stats().people, 0);
  // Within the grace period the room is still there for the next person.
  now += hub.limits.emptyMs - 1000;
  await hub.sweep();
  assert.equal(hub.stats().rooms, 1);
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  assert.equal(text(ben), "notes");
  ben.leave();
  await settle();
  // Once it has stayed empty long enough, nothing of it is left on the relay.
  now += hub.limits.emptyMs + 1;
  await hub.sweep();
  assert.deepEqual(hub.stats(), { rooms: 0, tickets: 0, people: 0, bytes: 0 });
  const cy = join(hub, { id: "3", name: "Cy" });
  await settle();
  assert.equal(text(cy), "");
  // Ada's device still holds the work and restores it on return.
  const back = join(hub, { id: "1", name: "Ada" }, { doc: ada.doc });
  await settle();
  assert.equal(text(cy), "notes");
  assert.equal(back.status(), "online");
  done(hub);
});

test("tickets open one connection, expire and respect room limits", async () => {
  let now = 5_000;
  const hub = createHub({
    now: () => now,
    limits: { people: 2, perPerson: 1, rooms: 2, tickets: 3 },
  });
  const user = (id: string) => ({ id, name: `User ${id}`, avatar: null });
  const refusal = (action: () => unknown, status: number) =>
    assert.throws(action, (error) => error instanceof TogetherError && error.status === status);
  refusal(() => hub.issue("bad room", user("1"), true), 400);
  refusal(() => hub.issue("d:", user("1"), true), 400);
  const ticket = hub.issue(ROOM, user("1"), true);
  assert.equal(hub.redeem("nope"), undefined);
  assert.equal(hub.redeem(undefined), undefined);
  const session = hub.redeem(ticket);
  assert.equal(session?.user.id, "1");
  assert.equal(hub.redeem(ticket), undefined, "a ticket works once");
  const late = hub.issue(ROOM, user("1"), true);
  now += hub.limits.ticketMs + 1;
  assert.equal(hub.redeem(late), undefined, "a ticket expires");
  // Waiting tickets are capped; expired ones make room again.
  for (let index = 0; index < 3; index++) hub.issue(ROOM, user("1"), true);
  refusal(() => hub.issue(ROOM, user("1"), true), 503);
  now += hub.limits.ticketMs + 1;
  hub.issue(ROOM, user("1"), true);

  const sent: Uint8Array[] = [];
  const closed: number[] = [];
  const wire = { send: (data: Uint8Array) => void sent.push(data), close: (code: number) => void closed.push(code) };
  const open = (room: string, id: string, client: unknown) =>
    hub.connect(hub.redeem(hub.issue(room, user(id), true))!, client, wire);
  assert.equal(open(ROOM, "1", "7"), undefined);
  assert.equal(open(ROOM, "1", -1), undefined);
  assert.equal(open(ROOM, "1", 2 ** 40), undefined);
  assert.deepEqual(closed.splice(0), [CloseCode.malformed, CloseCode.malformed, CloseCode.malformed]);
  const one = open(ROOM, "1", 11);
  assert.ok(one);
  // The first thing a connection hears is the welcome, then the room's state vector.
  const frames = sent.splice(0).map((data) => readFrame(data));
  assert.equal(frames[0]!.frame, Frame.notice);
  assert.equal(frames[1]!.frame, Frame.sync);
  // One connection each here, two people at most, two rooms at most.
  refusal(() => hub.issue(ROOM, user("1"), true), 409);
  assert.ok(open(ROOM, "2", 12));
  refusal(() => hub.issue(ROOM, user("3"), true), 409);
  assert.ok(open("d:other", "3", 13));
  refusal(() => hub.issue("d:third", user("4"), true), 503);
  // Someone else's document ID cannot be taken over.
  const stolen = hub.redeem(hub.issue("d:other", user("4"), true))!;
  assert.equal(hub.connect(stolen, 13, wire), undefined);
  assert.deepEqual(closed.splice(0), [CloseCode.malformed]);
  hub.stop();
});

test("a room that is full refuses more without touching what is there", async () => {
  const hub = createHub({ limits: { roomBytes: 20_000 } });
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  await settle();
  ada.doc.getMap("m").set("small", new Uint8Array(4_000));
  await settle();
  assert.equal((ben.doc.getMap("m").get("small") as Uint8Array).length, 4_000);
  ben.doc.getMap("m").set("huge", new Uint8Array(30_000));
  await settle();
  assert.equal(ben.status(), "closed");
  const closed = ben.events.findLast((event) => event.type === "status");
  assert.ok(closed?.type === "status" && closed.code === CloseCode.full);
  assert.equal(ada.status(), "online");
  assert.equal(ada.doc.getMap("m").has("huge"), false);
  assert.ok(hub.stats().bytes < 20_000);
  // After removing it, reconnecting works and the room carries on.
  ben.doc.getMap("m").delete("huge");
  ben.doc.getMap("m").set("fine", 1);
  ben.link.connect();
  await settle();
  assert.equal(ben.status(), "online");
  assert.equal(ada.doc.getMap("m").get("fine"), 1);
  // Many small changes that replace each other never fill the room.
  for (let round = 0; round < 200; round++) {
    ada.doc.getMap("m").set("counter", "x".repeat(200) + round);
    if (round % 20 === 0) await tick();
  }
  await settle();
  assert.equal(ada.status(), "online");
  assert.equal(ben.doc.getMap("m").get("counter"), "x".repeat(200) + 199);
  done(hub);
});

test("flooding, oversized and malformed frames close only the sender", async () => {
  let now = 0;
  const hub = createHub({
    now: () => now,
    limits: { frameBurst: 10, framesPerSecond: 5, frameBytes: 1000, awarenessBytes: 100 },
  });
  const closed: number[][] = [[], [], []];
  const peers = [0, 1, 2].map((index) =>
    hub.connect(
      hub.redeem(hub.issue(ROOM, { id: String(index), name: "U", avatar: null }, true))!,
      100 + index,
      { send: () => {}, close: (code) => void closed[index]!.push(code) },
    )!
  );
  const ping = new Uint8Array([Frame.ping]);
  for (let index = 0; index < 10; index++) hub.receive(peers[0]!, ping);
  assert.deepEqual(closed[0], []);
  hub.receive(peers[0]!, ping);
  assert.deepEqual(closed[0], [CloseCode.flooding]);
  // The allowance comes back with time.
  for (let index = 0; index < 10; index++) hub.receive(peers[1]!, ping);
  now += 1000;
  for (let index = 0; index < 5; index++) hub.receive(peers[1]!, ping);
  assert.deepEqual(closed[1], []);
  hub.receive(peers[1]!, new Uint8Array(1001));
  assert.deepEqual(closed[1], [CloseCode.full]);
  hub.receive(peers[2]!, new Uint8Array([Frame.sync, SyncStep.update, 5, 1, 2]));
  assert.deepEqual(closed[2], [CloseCode.malformed]);
  assert.equal(hub.stats().people, 0);

  const sent: Uint8Array[] = [];
  const quiet = hub.connect(
    hub.redeem(hub.issue(ROOM, { id: "8", name: "Quiet", avatar: null }, true))!,
    200,
    { send: (data) => void sent.push(data), close: () => {} },
  )!;
  const loud = hub.connect(
    hub.redeem(hub.issue(ROOM, { id: "9", name: "Loud", avatar: null }, true))!,
    201,
    { send: () => {}, close: (code) => void closed[0]!.push(code) },
  )!;
  sent.length = 0;
  // Presence larger than allowed is dropped, not relayed.
  hub.receive(
    loud,
    awarenessFrame([{ clientId: 201, clock: 1, state: JSON.stringify({ pad: "x".repeat(200) }) }]),
  );
  hub.receive(loud, awarenessFrame([{ clientId: 201, clock: 1, state: "[1]" }]));
  assert.equal(sent.length, 0);
  hub.receive(loud, awarenessFrame([{ clientId: 201, clock: 1, state: "{\"view\":\"a\"}" }]));
  assert.equal(sent.length, 1);
  const frame = readFrame(sent[0]!);
  assert.ok(frame.frame === Frame.awareness);
  const [entry] = readAwareness(frame.payload);
  assert.equal(entry!.clientId, 201);
  assert.deepEqual(JSON.parse(entry!.state).user.name, "Loud");
  // A slow reader is dropped instead of being queued for without end.
  const slow = hub.connect(
    hub.redeem(hub.issue(ROOM, { id: "7", name: "Slow", avatar: null }, true))!,
    202,
    { send: () => {}, close: (code) => void closed[2]!.push(code), queued: () => 1e12 },
  );
  assert.equal(slow, undefined);
  assert.equal(closed[2]!.at(-1), CloseCode.flooding);
  void quiet;
  hub.stop();
});

test("silent connections are closed and people who left the Activity are removed", async () => {
  let now = 0;
  let present: Set<string> | "ended" | undefined = new Set(["1", "2"]);
  let asked = 0;
  const hub = createHub({
    now: () => now,
    membership: async (room) => {
      asked++;
      assert.equal(room, ROOM);
      return present;
    },
  });
  const ada = join(hub, { id: "1", name: "Ada" });
  const ben = join(hub, { id: "2", name: "Ben" });
  const guest = join(hub, { id: "g", name: "Guest" }, { room: "o:test", verified: false });
  await settle();
  await hub.sweep();
  assert.equal(asked, 0, "not checked before it is due");
  now += hub.limits.recheckMs;
  // Everyone is still heard from, so only the membership check acts.
  for (const client of [ada, ben, guest]) hub.receive(client.socket().peer!, new Uint8Array([Frame.ping]));
  await hub.sweep();
  assert.equal(asked, 1, "rooms opened by name are not checked against Discord");
  assert.equal(hub.stats().people, 3);
  // Discord gives no clear answer: nobody is thrown out.
  present = undefined;
  now += hub.limits.recheckMs;
  for (const client of [ada, ben, guest]) hub.receive(client.socket().peer!, new Uint8Array([Frame.ping]));
  await hub.sweep();
  assert.equal(hub.stats().people, 3);
  // Ben has left the Activity.
  present = new Set(["1"]);
  now += hub.limits.recheckMs;
  for (const client of [ada, ben, guest]) hub.receive(client.socket().peer!, new Uint8Array([Frame.ping]));
  await hub.sweep();
  await settle();
  assert.equal(ben.status(), "closed");
  assert.equal(ada.status(), "online");
  assert.deepEqual(hub.people(ROOM).map((person) => person.name), ["Ada"]);
  // The Activity itself is gone.
  present = "ended";
  now += hub.limits.recheckMs;
  for (const client of [ada, guest]) hub.receive(client.socket().peer!, new Uint8Array([Frame.ping]));
  await hub.sweep();
  await settle();
  assert.equal(ada.status(), "closed");
  const last = ada.events.findLast((event) => event.type === "status");
  assert.ok(last?.type === "status" && last.code === CloseCode.ended);
  // Nothing heard from the guest for too long.
  now += hub.limits.idleMs + 1;
  await hub.sweep();
  assert.equal(hub.stats().people, 0);
  done(hub);
});

test("joining stops after repeated refusals and says why", async () => {
  const hub = createHub({ limits: { people: 1 } });
  const ada = join(hub, { id: "1", name: "Ada" });
  await settle();
  const ben = join(hub, { id: "2", name: "Ben" }, { patience: 3 });
  await tick(60);
  assert.equal(ben.status(), "closed");
  const last = ben.events.findLast((event) => event.type === "status");
  assert.ok(last?.type === "status" && last.reason === "This room is full.");
  assert.equal(ada.status(), "online");
  done(hub);
});

test("Discord decides who is in an Activity", async () => {
  const calls: string[] = [];
  const discord = (status: number, body?: unknown): typeof fetch =>
    async (input, init) => {
      calls.push(`${String(input)} ${(init?.headers as Record<string, string>).Authorization}`);
      return new Response(body === undefined ? null : JSON.stringify(body), { status });
    };
  const instance = { users: ["111", "222", "not-an-id"], location: { guild_id: "900", kind: "gc" } };
  const people = await activityPeople("bot-token", "555", "inst_1", discord(200, instance));
  assert.ok(people && people !== "ended");
  assert.deepEqual([...people.users], ["111", "222"]);
  assert.equal(people.guildId, "900");
  assert.deepEqual(calls, [
    "https://discord.com/api/v10/applications/555/activity-instances/inst_1 Bot bot-token",
  ]);
  assert.equal(await activityPeople("bot-token", "555", "inst_1", discord(404)), "ended");
  assert.equal(await activityPeople("bot-token", "555", "inst_1", discord(500)), undefined);
  assert.equal(await activityPeople("bot-token", "555", "inst_1", discord(429)), undefined);
  assert.equal(await activityPeople("bot-token", "555", "inst_1", discord(200, {})), undefined);
  assert.equal(
    await activityPeople("bot-token", "555", "inst_1", async () => {
      throw new Error("offline");
    }),
    undefined,
  );
  // Nothing is asked without a token, an application or a plausible instance.
  calls.length = 0;
  assert.equal(await activityPeople("", "555", "inst_1", discord(200, instance)), undefined);
  assert.equal(await activityPeople("t", "abc", "inst_1", discord(200, instance)), undefined);
  assert.equal(await activityPeople("t", "555", "../guilds/1", discord(200, instance)), undefined);
  assert.equal(calls.length, 0);

  const admit = (
    userId: string,
    fetcher: typeof fetch,
    extra: Partial<Parameters<typeof admitToActivity>[0]> = {},
  ) =>
    admitToActivity({
      instanceId: "inst_1",
      userId,
      botToken: "bot-token",
      applicationId: "555",
      fetcher,
      ...extra,
    });
  const refused = (work: Promise<unknown>, status: number) =>
    assert.rejects(work, (error) => error instanceof TogetherError && error.status === status);
  assert.deepEqual(await admit("111", discord(200, instance)), { instanceId: "inst_1", guildId: "900" });
  await refused(admit("333", discord(200, instance)), 403);
  await refused(admit("not-an-id", discord(200, instance)), 403);
  await refused(admit("111", discord(404)), 404);
  await refused(admit("111", discord(500)), 503);
  await refused(admit("111", discord(200, instance), { instanceId: 5 }), 400);
  await refused(admit("111", discord(200, instance), { instanceId: "a/b" }), 400);
  await refused(admit("111", discord(200, instance), { botToken: "" }), 503);
  const blockedIds: string[] = [];
  const blocked = (id: string) => async (scope: string, asked: string) => {
    blockedIds.push(`${scope}:${asked}`);
    return asked === id;
  };
  await refused(admit("111", discord(200, instance), { blocked: blocked("111") }), 403);
  await refused(admit("111", discord(200, instance), { blocked: blocked("900") }), 403);
  await admit("111", discord(200, instance), { blocked: blocked("none") });
  assert.deepEqual(blockedIds.slice(-2), ["user:111", "guild:900"]);
  // A private chat has no server to check.
  blockedIds.length = 0;
  await admit("111", discord(200, { users: ["111"], location: { kind: "pc" } }), { blocked: blocked("x") });
  assert.deepEqual(blockedIds, ["user:111"]);
});

test("profiles fall back to a plain name and names are made safe to show", async () => {
  const me = (body: unknown, status = 200): typeof fetch =>
    async () => new Response(JSON.stringify(body), { status });
  const hash = "a".repeat(32);
  assert.deepEqual(
    await discordProfile("111", "Bearer x", me({ id: "111", username: "ada", global_name: "Ada L", avatar: hash })),
    { id: "111", name: "Ada L", avatar: `https://cdn.discordapp.com/avatars/111/${hash}.webp?size=64` },
  );
  assert.deepEqual(
    await discordProfile("111", "Bearer x", me({ id: "111", username: "ada", avatar: "../x" })),
    { id: "111", name: "ada", avatar: null },
  );
  const fallback = { id: "111", name: "Someone", avatar: null };
  assert.deepEqual(await discordProfile("111", "Bearer x", me({ id: "999", username: "eve" })), fallback);
  assert.deepEqual(await discordProfile("111", "Bearer x", me({}, 401)), fallback);
  assert.deepEqual(
    await discordProfile("111", "Bearer x", async () => {
      throw new Error("offline");
    }),
    fallback,
  );
  assert.equal(cleanName("  Ada\u202e \n Lovelace  "), "Ada Lovelace");
  assert.equal(cleanName(""), "Someone");
  assert.equal(cleanName(5), "Someone");
  assert.equal([...cleanName("😀".repeat(80))].length, 40);
});

test("frames survive a round trip and junk is refused", () => {
  const update = new Uint8Array([1, 2, 3]);
  const sync = readFrame(syncFrame(SyncStep.update, update));
  assert.ok(sync.frame === Frame.sync && sync.step === SyncStep.update);
  assert.deepEqual([...sync.payload], [1, 2, 3]);
  const entries = [
    { clientId: 4_000_000_000, clock: 7, state: "{\"a\":1}" },
    { clientId: 2, clock: 1, state: "null" },
  ];
  const presence = readFrame(awarenessFrame(entries));
  assert.ok(presence.frame === Frame.awareness);
  assert.deepEqual(readAwareness(presence.payload), entries);
  assert.throws(() => readAwareness(presence.payload, 1));
  assert.throws(() => readFrame(new Uint8Array([9])));
  assert.throws(() => readFrame(new Uint8Array([Frame.sync, 7, 0])));
  assert.throws(() => readFrame(new Uint8Array([Frame.sync, 2, 200, 1])));
  assert.throws(() => readFrame(new Uint8Array([])));
});
