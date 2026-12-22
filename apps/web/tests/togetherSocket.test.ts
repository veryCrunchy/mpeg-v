import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import nodeAdapter from "crossws/adapters/node";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { createHub } from "../server/utils/together";
import { togetherSocket } from "../server/utils/togetherSocket";
import { linkRoom, type LinkEvent, type SocketLike } from "../utils/together/client";
import { CloseCode } from "../utils/together/protocol";

// The same adapter the site's server uses, on a real port with real sockets.
const until = async (check: () => boolean, what: string) => {
  for (let waited = 0; waited < 5000; waited += 10) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`Timed out waiting for ${what}.`);
};

test("real sockets: join with a ticket, edit together, get refused without one", async () => {
  const hub = createHub();
  const adapter = nodeAdapter({ hooks: togetherSocket(() => hub) as never });
  const server = createServer((_, response) => response.writeHead(404).end());
  server.on("upgrade", adapter.handleUpgrade);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const sockets: WebSocket[] = [];
  const presences: Awareness[] = [];
  const open = (address: string) => {
    const socket = new WebSocket(base + address);
    sockets.push(socket);
    return socket as unknown as SocketLike;
  };
  const join = (id: string, name: string) => {
    const doc = new Y.Doc(), awareness = new Awareness(doc), events: LinkEvent[] = [];
    presences.push(awareness);
    const link = linkRoom({
      doc,
      awareness,
      ticket: async () => ({
        ticket: hub.issue("d:real", { id, name, avatar: null }, true),
        path: "/api/together/socket",
      }),
      open,
      on: (event) => events.push(event),
      retryMs: () => 20,
    });
    link.connect();
    return { doc, awareness, events, link };
  };
  try {
    const ada = join("1", "Ada"), ben = join("2", "Ben");
    await until(() => ada.link.status() === "online" && ben.link.status() === "online", "both online");
    ada.doc.getText("t").insert(0, "from ada. ");
    ben.doc.getText("t").insert(0, "from ben. ");
    ada.doc.getMap("m").set("picture", new Uint8Array(300_000).fill(7));
    ada.awareness.setLocalState({ view: "board-1" });
    await until(
      () =>
        ben.doc.getMap("m").has("picture") &&
        ada.doc.getText("t").toString() === ben.doc.getText("t").toString() &&
        ada.doc.getText("t").length === 20,
      "the same content on both",
    );
    assert.equal((ben.doc.getMap("m").get("picture") as Uint8Array)[299_999], 7);
    await until(() => ben.awareness.getStates().has(ada.doc.clientID), "presence");
    assert.deepEqual(
      (ben.awareness.getStates().get(ada.doc.clientID) as { user: { name: string } }).user.name,
      "Ada",
    );
    // The size of the room comes back with a ping.
    assert.ok(ada.events.some((event) => event.type === "welcome"));

    // No ticket, a used ticket and a made-up ticket never become a connection.
    const used = hub.issue("d:real", { id: "3", name: "Cy", avatar: null }, true);
    assert.ok(hub.redeem(used));
    for (const query of ["", `?ticket=${used}&client=5`, "?ticket=made-up&client=5", "?client=5"]) {
      const outcome = await new Promise<string>((resolve) => {
        const socket = new WebSocket(`${base}/api/together/socket${query}`);
        socket.onopen = () => resolve("open");
        socket.onerror = () => resolve("refused");
      });
      assert.equal(outcome, "refused", query || "no query");
    }
    // A valid ticket with a client ID that is not a number is refused too.
    const fresh = hub.issue("d:real", { id: "3", name: "Cy", avatar: null }, true);
    const outcome = await new Promise<string>((resolve) => {
      const socket = new WebSocket(`${base}/api/together/socket?ticket=${fresh}&client=abc`);
      socket.onopen = () => resolve("open");
      socket.onerror = () => resolve("refused");
    });
    assert.equal(outcome, "refused");
    assert.equal(hub.stats().people, 2);

    // The relay's close codes reach the browser as sent.
    hub.receive(hub.connect(hub.redeem(hub.issue("d:real", { id: "9", name: "X", avatar: null }, true))!, 77, {
      send: () => {},
      close: () => {},
    })!, new Uint8Array([99]));
    const codes: number[] = [];
    const raw = new WebSocket(
      `${base}/api/together/socket?ticket=${
        hub.issue("d:real", { id: "4", name: "Dee", avatar: null }, true)
      }&client=4242`,
    );
    raw.binaryType = "arraybuffer";
    sockets.push(raw);
    raw.onclose = (event) => codes.push(event.code);
    await new Promise((resolve) => (raw.onopen = resolve));
    raw.send(new Uint8Array([99]));
    await until(() => codes.length === 1, "the close code");
    assert.deepEqual(codes, [CloseCode.malformed]);

    // Leaving is noticed by the others.
    ada.link.destroy();
    await until(() => !ben.awareness.getStates().has(ada.doc.clientID), "Ada gone");
    ben.link.destroy();
    await until(() => hub.stats().people === 0, "an empty room");
  } finally {
    for (const socket of sockets) socket.close();
    // Presence keeps a timer that would hold the process open.
    for (const awareness of presences) awareness.destroy();
    hub.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
