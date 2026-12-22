import { strict as assert } from "node:assert";
import { test } from "node:test";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { createHub, type Hub, type Peer } from "../server/utils/together";
import {
  createKeeper,
  type Keeping,
  type KeptTarget,
  type PutResult,
  restoreWork,
  roomWork,
  type SavedUpload,
} from "../server/utils/togetherKeep";
import { discordKeeping } from "../server/utils/togetherKeeping";
import { linkRoom, type LinkEvent, type SocketLike } from "../utils/together/client";
import { readBoardFile } from "../utils/together/boardFile";
import {
  itemsOf,
  listItems,
  newId,
  shapesOf,
  writeShape,
} from "../utils/together/model";
import { CloseCode, type RenderNotice, type SaveNotice } from "../utils/together/protocol";
import {
  readRoomCard,
  roomCard,
  type RoomCard,
  roomCardText,
  savedName,
  savedWork,
  validateRoomRecord,
} from "../utils/core/messageRoom";

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => {
  for (let round = 0; round < 8; round++) await tick();
};
const until = async (check: () => unknown, what: string) => {
  for (let round = 0; round < 400; round++) {
    if (check()) return;
    await tick(5);
  }
  assert.fail(`timed out waiting for ${what}`);
};
/** The smallest thing the relay takes for a PNG. */
const png = (size = 64) => {
  const bytes = new Uint8Array(size);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return bytes;
};

class MemorySocket implements SocketLike {
  binaryType = "";
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  peer: Peer | undefined;
  sent = 0;
  constructor(private hub: Hub, address: string) {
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
    this.sent++;
    queueMicrotask(() => {
      if (this.peer && this.readyState === 1) this.hub.receive(this.peer, copy);
    });
  }
  close(code = 1000, reason = "") {
    queueMicrotask(() => {
      if (this.peer) this.hub.leave(this.peer);
      this.ended(code, reason);
    });
  }
}

const ROOM = "m:900";
const target = (over: Partial<KeptTarget> = {}): KeptTarget => ({
  room: ROOM,
  verified: true,
  id: "900",
  kind: "board",
  name: "Plan",
  channelId: "300",
  starterId: "100",
  limit: 10 * 1024 * 1024,
  saved: [],
  ...over,
});
/** A message that lives in memory: what was put last, and switches to make it misbehave. */
interface FakeMessage {
  puts: { card: RoomCard; files: SavedUpload[] }[];
  fetched: string[];
  answer: PutResult;
  ended: boolean;
  unreadable: boolean;
  saved(): { url: string; name: string; size: number }[];
  keeping: Keeping;
}
function fakeMessage(): FakeMessage {
  const message: FakeMessage = {
    puts: [],
    fetched: [],
    answer: "saved",
    ended: false,
    unreadable: false,
    /** What a Join would list as the message's files. */
    saved: () =>
      (message.puts.at(-1)?.files ?? []).map((file) => ({
        url: `kept:${file.name}`,
        name: file.name,
        size: file.bytes.length,
      })),
    keeping: {
      fetch(file) {
        message.fetched.push(file.name);
        const found = message.puts.at(-1)?.files.find((item) => item.name === file.name);
        return found && !message.unreadable
          ? Promise.resolve(found.bytes)
          : Promise.reject(new Error("unavailable"));
      },
      put(_target, card, files) {
        if (message.answer === "saved") message.puts.push({ card, files });
        return Promise.resolve(message.answer);
      },
      over: () => Promise.resolve(message.ended),
    },
  };
  return message;
}
function setup(limits = {}) {
  const message = fakeMessage();
  const membership = new Map<string, Set<string> | "ended">();
  let keeper: ReturnType<typeof createKeeper>;
  const hub: Hub = createHub({
    limits,
    membership: (key) => Promise.resolve(membership.get(key)),
    changed: (room) => keeper.changed(room),
    emptied: (room) => keeper.emptied(room),
    over: (room) => keeper.over(room),
  });
  keeper = createKeeper({
    hub: () => hub,
    keeping: () => message.keeping,
    quietMs: 15,
    everyMs: 60,
    pictureBytes: 64 * 1024,
  });
  return { hub, keeper, message, membership };
}
interface Client {
  doc: Y.Doc;
  events: LinkEvent[];
  link: ReturnType<typeof linkRoom>;
  socket: () => MemorySocket;
  saves: () => SaveNotice[];
  /** What this browser answers when asked for a picture. Left out, it says it has none. */
  paints?: (render: RenderNotice) => Uint8Array | undefined;
  leave(): void;
}
function join(
  hub: Hub,
  user: string,
  options: { doc?: Y.Doc; via?: string; room?: string } = {},
): Client {
  const doc = options.doc ?? new Y.Doc();
  const awareness = new Awareness(doc);
  const events: LinkEvent[] = [];
  let socket: MemorySocket;
  const client: Client = {
    doc,
    events,
    socket: () => socket,
    saves: () =>
      events.flatMap((event) => (event.type === "save" ? [event.save] : [])),
    link: linkRoom({
      doc,
      awareness,
      ticket: () =>
        Promise.resolve({
          ticket: hub.issue(
            options.room ?? ROOM,
            { id: user, name: user, avatar: null },
            true,
            undefined,
            { kept: true, ...(options.via ? { via: options.via } : {}) },
          ),
          path: "/socket",
        }),
      open: (address) => (socket = new MemorySocket(hub, address)),
      on(event) {
        events.push(event);
        if (event.type === "render") {
          client.link.picture(event.render.id, client.paints?.(event.render) ?? new Uint8Array());
        }
      },
      retryMs: () => 5,
      pingMs: 1_000_000,
      batchMs: 0,
    }),
    leave() {
      client.link.destroy();
      awareness.destroy();
    },
  };
  client.link.connect();
  return client;
}
/** The code the relay last closed this person's connection with. */
const closedWith = (client: Client) =>
  client.events.flatMap((event) => (event.type === "status" && event.code ? [event.code] : [])).at(-1);
const online = (client: Client) =>
  until(() => client.link.status() === "online", "the room");
const boardOf = (doc: Y.Doc) => shapesOf(doc, listItems(doc)[0]!.id)!;
const draw = (doc: Y.Doc, text = "hello") =>
  doc.transact(() =>
    writeShape(boardOf(doc), newId(), { type: "text", x: 1, y: 2, text, z: 1 })
  );
const texts = (doc: Y.Doc) => {
  const found: string[] = [];
  boardOf(doc).forEach((shape) => found.push(String(shape.get("text"))));
  return found.sort();
};

test("the card says what it is, who started it and when it was saved, and reads back", () => {
  const card: RoomCard = { kind: "board", name: "Q3 *plan* <@1>", starterId: "100" };
  assert.match(roomCardText(card), /^### Q3 \\\*plan\\\* \\<\\@1\\>\nA board started by <@100>\. Press Join/);
  assert.match(roomCardText(card), /Nothing saved yet$/);
  const saved = { ...card, savedAt: 1_700_000_000_500, picture: "Q3.png", file: "Q3.mvboard" };
  const sent = roomCard(saved);
  assert.deepEqual(readRoomCard(sent), { name: card.name, savedAt: 1_700_000_000_000 });
  const json = JSON.stringify(sent);
  assert.ok(json.includes("mv:room:join:board:100") && json.includes("mv:room:end:board:100"));
  assert.ok(json.includes("attachment://Q3.png") && json.includes("attachment://Q3.mvboard"));
  // Ended: no buttons, and the last save stays.
  const ended = JSON.stringify(roomCard({ ...saved, ended: true }));
  assert.ok(!ended.includes("mv:room:") && ended.includes("attachment://Q3.mvboard"));
  assert.match(roomCardText({ ...saved, kind: "doc", ended: true }), /A document started by <@100>\. Ended\./);
  assert.equal(readRoomCard([{ type: 10, content: "Hello" }]), undefined);
  assert.equal(savedName("Team plan: é/ü", "md"), "Team_plan_e_u.md");
  assert.equal(savedName("???", "png"), "untitled.png");
  assert.equal(savedWork([{ name: "a.png" }, { name: "A.MVBOARD" }], "board")?.name, "A.MVBOARD");
});

test("what the bot notes about a message is checked before it is kept", () => {
  const good = {
    kind: "doc",
    channelId: "300",
    starterId: "100",
    limit: 5,
    saved: [{ url: "https://cdn.discordapp.com/attachments/1/2/a.md?ex=1", name: "a.md", size: 3 }],
    name: "  Notes\u202e  ",
  };
  const record = validateRoomRecord(good);
  assert.equal(record.name, "Notes");
  // Never less than what every chat takes.
  assert.equal(record.limit, 10 * 1024 * 1024);
  for (
    const bad of [
      { ...good, kind: "sheet" },
      { ...good, channelId: "x" },
      { ...good, guildId: "0" },
      { ...good, token: "short" },
      { ...good, saved: [{ ...good.saved[0], url: "https://evil.test/attachments/1/2/a.md" }] },
      { ...good, saved: [{ ...good.saved[0], url: "https://cdn.discordapp.com/avatars/1/a.png" }] },
    ]
  ) assert.throws(() => validateRoomRecord(bad));
});

test("a board and a document come back from their saved files as they were", () => {
  const doc = new Y.Doc();
  restoreWork(doc, "board", "Plan", undefined, 600 * 1024);
  draw(doc, "first");
  draw(doc, "second");
  const board = roomWork(doc, "board")!;
  assert.equal(board.title, "Plan");
  assert.equal(readBoardFile(board.text, { shapes: 10, imageBytes: 1 }).shapes.length, 2);
  assert.ok(!board.text.includes('"by"'));
  const again = new Y.Doc();
  restoreWork(again, "board", undefined, board.text, 600 * 1024);
  assert.equal(listItems(again)[0]!.title, "Plan");
  assert.deepEqual(texts(again), ["first", "second"]);

  const markdown = "# Title\n\nSome **bold** and *italic* text with a [link](https://example.com).\n\n- one\n- two\n";
  const written = new Y.Doc();
  restoreWork(written, "doc", "Notes", markdown, 0);
  const work = roomWork(written, "doc")!;
  assert.equal(work.text, markdown);
  assert.equal(work.title, "Notes");
  assert.throws(() => restoreWork(new Y.Doc(), "board", "x", "not a board", 1));
});

test("a kept room is opened once, holds one item and is entered only after it is open", async () => {
  const { hub, keeper, message } = setup();
  // A ticket for a kept room that was never opened leads nowhere.
  const early = join(hub, "early");
  await settle();
  assert.equal(hub.stats().rooms, 0);
  early.leave();

  let starts = 0;
  const fetch = message.keeping.fetch;
  message.puts.push({
    card: { kind: "board", name: "Plan", starterId: "100" },
    files: [{ name: "Plan.mvboard", type: "application/json", bytes: new TextEncoder().encode(
      '{"format":"mpeg-v-board","version":1,"title":"Plan","shapes":[{"type":"text","x":0,"y":0,"w":0,"h":0,"text":"kept"}]}',
    ) }],
  });
  message.keeping.fetch = async (file, most) => {
    starts++;
    await tick(20);
    return fetch(file, most);
  };
  // Two people press Join at the same moment.
  await Promise.all([
    keeper.enter(target({ saved: message.saved() })),
    keeper.enter(target({ saved: message.saved() })),
  ]);
  assert.equal(starts, 1);
  const ada = join(hub, "ada"), bo = join(hub, "bo");
  await online(ada);
  await online(bo);
  const welcome = ada.events.find((event) => event.type === "welcome");
  assert.ok(welcome?.type === "welcome" && welcome.welcome.kept?.kind === "board");
  assert.equal(welcome.welcome.limits.items, 1);
  assert.deepEqual(welcome.welcome.save, { t: "save", state: "idle" });
  assert.deepEqual(texts(ada.doc), ["kept"]);
  assert.deepEqual(texts(bo.doc), ["kept"]);
  assert.equal(itemsOf(ada.doc).size, 1);
  ada.leave();
  bo.leave();
  hub.stop();
});

test("a change is saved a little later, with a picture one browser drew", async () => {
  const { hub, keeper, message } = setup();
  await keeper.enter(target());
  const ada = join(hub, "ada"), bo = join(hub, "bo");
  await online(ada);
  await online(bo);
  const asked: RenderNotice[] = [];
  ada.paints = bo.paints = (render) => {
    asked.push(render);
    return png(200);
  };
  draw(ada.doc, "one");
  draw(ada.doc, "two");
  await until(() => message.puts.length === 1, "the save");
  await settle();
  const [put] = message.puts;
  // One browser was asked, for the room's one board.
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.item, listItems(ada.doc)[0]!.id);
  assert.ok(asked[0]!.most <= 64 * 1024);
  assert.deepEqual(put!.files.map((file) => file.name), ["Plan.png", "Plan.mvboard"]);
  assert.deepEqual(put!.files[0]!.bytes, png(200));
  // The file is the room as the server holds it.
  const saved = readBoardFile(new TextDecoder().decode(put!.files[1]!.bytes), { shapes: 9, imageBytes: 1 });
  assert.deepEqual(saved.shapes.map((shape) => shape.text).sort(), ["one", "two"]);
  assert.equal(put!.card.name, "Plan");
  assert.equal(put!.card.picture, "Plan.png");
  assert.ok(put!.card.savedAt);
  // Everyone hears how it went, and so does whoever arrives later.
  assert.deepEqual(bo.saves().map((save) => save.state), ["saving", "saved"]);
  assert.equal(bo.saves().at(-1)!.at, put!.card.savedAt);
  const late = join(hub, "cy");
  await online(late);
  const welcome = late.events.find((event) => event.type === "welcome");
  assert.ok(welcome?.type === "welcome" && welcome.welcome.save?.state === "saved");
  // Saves are spaced out however fast changes keep coming.
  const started = Date.now();
  draw(ada.doc, "three");
  await until(() => message.puts.length === 2, "the next save");
  assert.ok(Date.now() - started >= 30, "the second save waited its turn");
  for (const client of [ada, bo, late]) client.leave();
  hub.stop();
});

test("a picture that is not one, or comes from someone not asked, is not used", async () => {
  const { hub, keeper, message } = setup();
  await keeper.enter(target());
  const ada = join(hub, "ada");
  await online(ada);
  ada.paints = () => new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  draw(ada.doc);
  await until(() => message.puts.length === 1, "the save");
  assert.deepEqual(message.puts[0]!.files.map((file) => file.name), ["Plan.mvboard"]);
  assert.equal(message.puts[0]!.card.picture, undefined);
  // An answer nobody asked for is ignored and costs the sender nothing.
  ada.link.picture("0000", png());
  await settle();
  assert.equal(ada.link.status(), "online");
  ada.leave();
  hub.stop();
});

test("the last person leaving saves at once, with the picture from before", async () => {
  const { hub, keeper, message } = setup();
  await keeper.enter(target());
  const ada = join(hub, "ada");
  await online(ada);
  ada.paints = () => png(300);
  draw(ada.doc, "one");
  await until(() => message.puts.length === 1, "the first save");
  await settle();
  draw(ada.doc, "two");
  await settle();
  const left = Date.now();
  ada.leave();
  await until(() => message.puts.length === 2, "the save on leaving");
  // Not held back by the pause between saves.
  assert.ok(Date.now() - left < 50);
  assert.deepEqual(message.puts[1]!.files[0]!.bytes, png(300));
  const saved = readBoardFile(new TextDecoder().decode(message.puts[1]!.files[1]!.bytes), { shapes: 9, imageBytes: 1 });
  assert.equal(saved.shapes.length, 2);
  assert.equal(keeper.unsaved(ROOM), false);
  hub.stop();
});

test("too much for the chat drops the picture first and never saves half a board", async () => {
  const { hub, keeper, message } = setup();
  // Room for the file and a little more, but not for a picture.
  await keeper.enter(target({ limit: 16 * 1024 + 2000 }));
  const ada = join(hub, "ada");
  await online(ada);
  let asked = 0;
  ada.paints = () => (asked++, png(100));
  draw(ada.doc, "small");
  await until(() => message.puts.length === 1, "the save");
  assert.equal(asked, 0);
  assert.deepEqual(message.puts[0]!.files.map((file) => file.name), ["Plan.mvboard"]);
  // Now the file alone is too large.
  draw(ada.doc, "x".repeat(3000));
  await until(() => ada.saves().at(-1)?.state === "failed", "the refusal");
  assert.match(ada.saves().at(-1)!.reason!, /too large for this chat\. Use Export/);
  assert.equal(message.puts.length, 1);
  // What was saved before is still what the room says it has.
  assert.equal(ada.saves().at(-1)!.at, message.puts[0]!.card.savedAt);
  ada.leave();
  hub.stop();
});

test("a chat that can no longer be saved into is said so, and trouble on the way is tried again", async () => {
  const { hub, keeper, message } = setup();
  await keeper.enter(target({ kind: "doc", name: "Notes" }));
  const ada = join(hub, "ada");
  await online(ada);
  message.answer = "busy";
  restoreNote(ada.doc, "first");
  await until(() => ada.saves().at(-1)?.state === "failed", "the failed save");
  assert.match(ada.saves().at(-1)!.reason!, /Trying again/);
  // Without another change: it is tried again by itself.
  message.answer = "saved";
  await until(() => message.puts.length === 1, "the retry");
  assert.deepEqual(message.puts[0]!.files.map((file) => [file.name, file.type]), [["Notes.md", "text/markdown"]]);
  assert.equal(new TextDecoder().decode(message.puts[0]!.files[0]!.bytes), "first\n");
  message.answer = "expired";
  restoreNote(ada.doc, "second");
  await until(() => ada.saves().at(-1)?.state === "stopped", "the stop");
  assert.match(ada.saves().at(-1)!.reason!, /can no longer update the message/);
  await tick(150);
  // Nothing is retried on its own once the chat is closed to us.
  assert.equal(ada.saves().filter((save) => save.state === "stopped").length, 1);
  ada.leave();
  hub.stop();
});
test("a card only its starter sees is never saved into, and the room says so from the start", async () => {
  const hidden: RoomCard = { kind: "board", name: "Plan", starterId: "100", hidden: true };
  assert.match(roomCardText(hidden), /^### Plan\nA board\. Only you see this: MPEG-V may not post in this channel\.\nPress Join, then Invite/);
  const json = JSON.stringify(roomCard(hidden));
  assert.ok(json.includes("mv:room:join:board:100") && !json.includes("mv:room:end"));
  assert.equal(validateRoomRecord({ ...target(), hidden: true }).hidden, true);
  assert.equal("hidden" in validateRoomRecord({ ...target(), hidden: "yes" }), false);

  const { hub, keeper, message } = setup();
  await keeper.enter(target({ hidden: true }));
  const ada = join(hub, "ada");
  await online(ada);
  // Said on the way in, before anything is drawn.
  const told = ada.events.flatMap((event) => (event.type === "welcome" ? [event.welcome.save] : []))[0];
  assert.equal(told?.state, "stopped");
  assert.match(told!.reason!, /may not post in this channel\. Use Export/);
  draw(ada.doc);
  await tick(150);
  ada.leave();
  await tick(50);
  assert.equal(message.puts.length, 0);
  assert.equal(keeper.unsaved(ROOM), false);
  hub.stop();
});
/** Types a line into the room's document, as an editor would. */
function restoreNote(doc: Y.Doc, line: string) {
  const body = itemsOf(doc).get(listItems(doc)[0]!.id)!.get("body") as Y.XmlFragment;
  doc.transact(() => {
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText(line)]);
    body.insert(body.length, [paragraph]);
  });
}

test("a room that left memory comes back from its last save, and an old copy is dropped, not merged", async () => {
  const { hub, keeper, message } = setup({ emptyMs: 0 });
  await keeper.enter(target());
  const ada = join(hub, "ada");
  await online(ada);
  draw(ada.doc, "saved");
  await until(() => message.puts.length === 1, "the save");
  await settle();
  const firstEpoch = (ada.events.find((event) => event.type === "welcome") as any).welcome.kept.epoch;
  // The server forgets the room while Ada's browser still holds it, with
  // something drawn that never reached the server.
  hub.close(ROOM, CloseCode.idle, "Dropped.");
  await settle();
  assert.equal(hub.stats().rooms, 0);
  draw(ada.doc, "never sent");
  const sentBefore = ada.socket().sent;
  // Bo presses Join: the room is rebuilt from the message, once.
  await keeper.enter(target({ saved: message.saved() }));
  assert.deepEqual(message.fetched, ["Plan.mvboard"]);
  const bo = join(hub, "bo");
  await online(bo);
  assert.deepEqual(texts(bo.doc), ["saved"]);
  const secondEpoch = (bo.events.find((event) => event.type === "welcome") as any).welcome.kept.epoch;
  assert.notEqual(secondEpoch, firstEpoch);
  // Ada's browser reconnects by itself and is told its copy is out of date.
  await until(() => ada.events.some((event) => event.type === "reset"), "the reset");
  await settle();
  assert.equal(ada.link.status(), "closed");
  // It sent no content: what it would have merged in is not in the room.
  assert.deepEqual(texts(bo.doc), ["saved"]);
  assert.ok(ada.socket().sent - sentBefore <= 2, "only its greeting left the stale browser");
  assert.equal(hub.read(ROOM, (doc) => texts(doc).join()), "saved");
  ada.leave();
  bo.leave();
  hub.stop();
});

test("a save that cannot be read opens an empty room, says so, and is tried again next time", async () => {
  const { hub, keeper, message } = setup();
  message.puts.push({
    card: { kind: "board", name: "Plan", starterId: "100" },
    files: [{ name: "Plan.mvboard", type: "application/json", bytes: new TextEncoder().encode("{broken") }],
  });
  await keeper.enter(target({ saved: message.saved() }));
  const ada = join(hub, "ada");
  await online(ada);
  const welcome = ada.events.find((event) => event.type === "welcome") as any;
  assert.match(welcome.welcome.kept.note, /could not be read, so this board starts empty/);
  assert.equal(listItems(ada.doc).length, 1);
  assert.equal(boardOf(ada.doc).size, 0);
  // Leaving without touching it forgets the room, so the next Join reads the save again.
  ada.leave();
  await settle();
  assert.equal(hub.stats().rooms, 0);
  assert.equal(message.puts.length, 1);
  // The same when Discord does not hand the file over at all.
  message.unreadable = true;
  await keeper.enter(target({ saved: message.saved() }));
  const bo = join(hub, "bo");
  await online(bo);
  assert.match((bo.events.find((event) => event.type === "welcome") as any).welcome.kept.note, /could not be loaded/);
  bo.leave();
  hub.stop();
});

test("ending it in chat saves once more without the Join button and closes the room", async () => {
  const { hub, keeper, message, membership } = setup({ recheckMs: 0 });
  await keeper.enter(target());
  const ada = join(hub, "ada", { via: "d:one" }), bo = join(hub, "bo", { via: "d:two" });
  await online(ada);
  await online(bo);
  // People who came through different Activities are checked against their own.
  membership.set("d:one", new Set(["ada"]));
  membership.set("d:two", new Set(["someone-else"]));
  await hub.sweep();
  await settle();
  assert.equal(ada.link.status(), "online");
  assert.equal(bo.link.status(), "closed");
  assert.equal(closedWith(bo), CloseCode.removed);
  membership.set("d:one", "ended");
  const cy = join(hub, "cy", { via: "d:three" });
  await online(cy);
  await hub.sweep();
  await settle();
  assert.equal(ada.link.status(), "closed");
  assert.equal(cy.link.status(), "online");

  draw(cy.doc, "last words");
  await settle();
  message.ended = true;
  await hub.sweep();
  await until(() => cy.link.status() === "closed", "the room closing");
  assert.equal(closedWith(cy), CloseCode.finished);
  const last = message.puts.at(-1)!;
  assert.equal(last.card.ended, true);
  assert.ok(new TextDecoder().decode(last.files.at(-1)!.bytes).includes("last words"));
  assert.equal(hub.stats().rooms, 0);
  for (const client of [ada, bo, cy]) client.leave();
  hub.stop();
});

test("a stopping server saves what is not in its message yet", async () => {
  const { hub, keeper, message } = setup();
  await keeper.enter(target());
  const ada = join(hub, "ada");
  await online(ada);
  draw(ada.doc, "just now");
  // Long enough to reach the server, too short for the quiet moment to pass.
  await tick();
  assert.equal(message.puts.length, 0);
  assert.equal(keeper.unsaved(ROOM), true);
  await keeper.flush();
  assert.equal(message.puts.length, 1);
  assert.equal(keeper.unsaved(ROOM), false);
  ada.leave();
  hub.stop();
});

test("saving edits the bot's own message, or uses the command's token where the bot is no member", async () => {
  const config = {
    discordBotToken: "bot-token",
    preferencesUrl: "http://worker.example",
    preferencesToken: "service",
    public: { discordClientId: "555" },
  };
  const calls: { url: string; method: string; auth: string | null; payload?: any; files: string[] }[] = [];
  let answers: Record<string, () => Response> = {};
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body;
    const call = {
      url,
      method: init?.method ?? "GET",
      auth: new Headers(init?.headers).get("Authorization"),
      payload: body instanceof FormData ? JSON.parse(String(body.get("payload_json"))) : undefined,
      files: body instanceof FormData
        ? [...body.entries()].filter(([name]) => name.startsWith("files[")).map(([, file]) => (file as File).name)
        : [],
    };
    calls.push(call);
    const key = Object.keys(answers).find((part) => url.includes(part));
    return key ? answers[key]!() : new Response(null, { status: 500 });
  }) as typeof fetch;
  const keeping = discordKeeping(config, fetcher);
  const card: RoomCard = { kind: "board", name: "Plan", starterId: "100", savedAt: 5000, picture: "Plan.png", file: "Plan.mvboard" };
  const files: SavedUpload[] = [
    { name: "Plan.png", type: "image/png", bytes: png() },
    { name: "Plan.mvboard", type: "application/json", bytes: new Uint8Array([123, 125]) },
  ];
  const refused = (status: number, code: number) => () => Response.json({ code }, { status });

  // In a server the bot is in: its own message, edited with its own token.
  answers = { "/channels/300/messages/900": () => Response.json({ id: "900" }) };
  assert.equal(await keeping.put(target(), card, files), "saved");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "PATCH");
  assert.equal(calls[0]!.auth, "Bot bot-token");
  assert.deepEqual(calls[0]!.files, ["Plan.png", "Plan.mvboard"]);
  assert.deepEqual(calls[0]!.payload.attachments, [{ id: 0, filename: "Plan.png" }, { id: 1, filename: "Plan.mvboard" }]);
  assert.deepEqual(calls[0]!.payload.allowed_mentions, { parse: [] });
  assert.equal(calls[0]!.payload.flags, 1 << 15);
  assert.ok(JSON.stringify(calls[0]!.payload.components).includes("attachment://Plan.mvboard"));

  // In a private chat the bot's token is refused; the command's token works for now.
  calls.length = 0;
  const dm = target({ id: "901", room: "m:901", channelId: "301" });
  const token = "t".repeat(40);
  answers = {
    "/channels/301/": refused(403, 50001),
    "/rooms/901": () => Response.json({ ended: false, tokens: [token] }),
    [`/webhooks/555/${token}/messages/@original`]: () => Response.json({ id: "901" }),
  };
  assert.equal(await keeping.put(dm, card, files), "saved");
  assert.deepEqual(calls.map((call) => call.url.replace("https://discord.com/api/v10", "")), [
    "/channels/301/messages/901",
    "http://worker.example/rooms/901",
    `/webhooks/555/${token}/messages/@original`,
  ]);
  assert.equal(calls[2]!.auth, null);
  // The bot's token is not tried there again.
  calls.length = 0;
  answers[`/webhooks/555/${token}/messages/@original`] = refused(401, 50027);
  answers["/rooms/901"] = () => Response.json({ ended: false, tokens: [token] });
  assert.equal(await keeping.put(dm, card, files), "expired");
  assert.ok(!calls.some((call) => call.url.includes("/channels/")));
  answers["/rooms/901"] = () => Response.json({ ended: false, tokens: [] });
  assert.equal(await keeping.put(dm, card, files), "expired");
  answers["/rooms/901"] = () => Response.json({ ended: true, tokens: [] });
  assert.equal(await keeping.over(dm), true);

  // A deleted message, a busy Discord and a file it finds too large are told apart.
  for (
    const [status, code, expected] of [[404, 10008, "gone"], [429, 0, "busy"], [503, 0, "busy"], [413, 0, "large"], [400, 40005, "large"], [400, 50035, "refused"]] as const
  ) {
    const one = target({ id: `95${status}${code % 7}`, channelId: "302" });
    answers = { "/channels/302/": refused(status, code) };
    const quiet = console.warn;
    console.warn = () => {};
    try {
      assert.equal(await keeping.put(one, card, files), expected, `${status} ${code}`);
    } finally {
      console.warn = quiet;
    }
  }

  // Saved files are fetched from Discord's attachment addresses and nowhere else.
  calls.length = 0;
  answers = { "cdn.discordapp.com": () => new Response("12345") };
  const file = { url: "https://cdn.discordapp.com/attachments/1/2/Plan.mvboard?ex=1", name: "Plan.mvboard", size: 5 };
  assert.equal(new TextDecoder().decode(await keeping.fetch(file, 10)), "12345");
  await assert.rejects(keeping.fetch(file, 4));
  await assert.rejects(keeping.fetch({ ...file, url: "https://evil.test/attachments/1/2/a" }, 10));
  await assert.rejects(keeping.fetch({ ...file, url: "kept:900/Plan.mvboard" }, 10));
  assert.equal(calls.length, 2);
});
