import { strict as assert } from "node:assert";
import {
  COMPONENTS_V2,
  EPHEMERAL,
  fake,
  type FakeInit,
  type Sent,
  withEnv,
  withWorker,
  type Worker,
} from "./helpers.ts";
import type { JobRecord } from "../../serve/metrics.ts";
const { handleRooms, RoomStore } = await import("../../serve/rooms.ts");
const { handleBlocks } = await import("../../serve/channelSettings.ts");
const { addBlock } = await import("../../serve/settingsStore.ts");
const { default: Board } = await import("../commands/slash/board.ts");
const { default: DocumentCommand } = await import(
  "../commands/slash/document.ts"
);
const { default: ActivityCommand } = await import(
  "../commands/slash/activity.ts"
);
const { buttonRoutes, dispatch } = await import("../utils/routes.ts");
const { customIds, plainText } = await import("../utils/ui.ts");
const { roomCard } = await import("../../web/utils/core/messageRoom.ts");

const MIB = 1024 * 1024;
/** Serves the worker's room and block routes over the fake worker's database. */
function serveRooms(worker: Worker, down = () => false) {
  const rooms = new RoomStore(), records: JobRecord[] = [];
  worker.other = (request) => {
    const path = new URL(request.url).pathname;
    if (path.startsWith("/rooms/")) {
      return down()
        ? new Response(null, { status: 503 })
        : handleRooms(request, rooms, () => true, () => worker.database, (job) =>
          records.push(job));
    }
    return handleBlocks(request, () => worker.database, () => true);
  };
  return { rooms, records };
}
/** A command context whose public reply comes back as a stored message, as Discord answers. */
function command(init: FakeInit, messageId = "777", flags = 0) {
  const made = fake({
    ...init,
    extra: {
      write(body: Sent, withResponse?: boolean) {
        made.log.replies.push(body);
        made.interaction.replied = true;
        return withResponse ? { id: messageId, flags } : undefined;
      },
    },
  });
  made.interaction.attachmentSizeLimit = 50 * MIB;
  return made;
}
const cdn = (name: string) =>
  `https://cdn.discordapp.com/attachments/300/61/${name}?ex=1&is=2&hm=3`;
/** A card as Discord sends it back: uploads listed by address, with their sizes. */
function received(card: Parameters<typeof roomCard>[0]) {
  const resolve = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(resolve);
    if (!node || typeof node !== "object") return node;
    const item = { ...node as Record<string, unknown> };
    for (const key of ["file", "media"]) {
      const media = item[key] as { url?: string } | undefined;
      if (!media?.url?.startsWith("attachment://")) continue;
      const name = media.url.slice("attachment://".length);
      item[key] = { url: cdn(name) };
      if (key === "file") Object.assign(item, { name, size: 2048 });
    }
    for (const key of ["components", "items"]) {
      if (key in item) item[key] = resolve(item[key]);
    }
    return item;
  };
  return resolve(roomCard(card)) as unknown[];
}
const saved = {
  kind: "board" as const,
  name: "Q3 plan",
  starterId: "100",
  savedAt: 1_700_000_000_000,
  picture: "Q3_plan.png",
  file: "Q3_plan.mvboard",
};
const on = { DISCORD_ACTIVITY_ENABLED: "true" };

Deno.test("board, document and activity are offered wherever the app is installed", () => {
  for (
    const [made, name] of [[new Board(), "board"], [
      new DocumentCommand(),
      "document",
    ], [new ActivityCommand(), "activity"]] as const
  ) {
    const json = made.toJSON();
    assert.equal(json.name, name);
    assert.deepEqual(json.integration_types, [0, 1]);
    assert.deepEqual(json.contexts, [0, 1, 2]);
    assert.ok(json.description.length <= 100);
    // One optional setting each: a name, or whether to post an invitation.
    assert.equal(json.options?.length, 1);
    assert.notEqual(json.options![0]!.required, true);
  }
  const name = new Board().toJSON().options![0] as { name: string; max_length: number };
  assert.equal(name.name, "name");
  assert.equal(name.max_length, 60);
  assert.equal(new ActivityCommand().toJSON().options![0]!.name, "invite");
});

Deno.test("/board posts a public card with Join and End, and notes the room under its message", async () => {
  await withEnv(on, () =>
    withWorker(async (worker) => {
      const { rooms, records } = serveRooms(worker);
      const started = command({ options: { name: "  Q3 *plan*\n " } });
      await new Board().run(started.ctx as never);
      assert.deepEqual(worker.calls, [
        "GET /blocks/user/100",
        "GET /blocks/guild/200",
        "PUT /rooms/777/people/100",
      ]);
      const [card] = started.log.replies;
      assert.equal(started.log.replies.length, 1);
      assert.equal(card!.flags & EPHEMERAL, 0);
      assert.ok(card!.flags & COMPONENTS_V2);
      assert.deepEqual(card!.allowed_mentions, { parse: [] });
      // The name is shown as typed, never read as formatting.
      assert.match(plainText(card), /^### Q3 \\\*plan\\\*\nA board started by <@100>\. Press Join to work on it together\.\n-# Nothing saved yet\nJoin\nEnd$/);
      assert.deepEqual(customIds(card), [
        "mv:room:join:board:100",
        "mv:room:end:board:100",
      ]);
      // The starter's own Join is already waiting, and saving has the command's token.
      assert.deepEqual(rooms.waiting("100", "any"), {
        id: "777",
        kind: "board",
        name: "Q3 *plan*",
      });
      const grant = rooms.enter("777", "100", "any");
      assert.equal(grant.limit, 50 * MIB);
      assert.equal(grant.channelId, "300");
      assert.equal(grant.guildId, "200");
      assert.deepEqual(grant.saved, []);
      assert.deepEqual(rooms.state("777").tokens, [started.interaction.token]);
      // Counted once, without the name.
      assert.equal(records.length, 1);
      assert.equal(records[0]!.tool, "room");
      assert.equal(records[0]!.type, "slash");
      assert.ok(!JSON.stringify(records).includes("plan"));
    }));
});

Deno.test("/document works without a name and in a private chat", async () => {
  await withEnv(on, () =>
    withWorker(async (worker) => {
      const { rooms } = serveRooms(worker);
      const started = command({ guildId: null, channelId: "310" }, "778");
      await new DocumentCommand().run(started.ctx as never);
      // No server to ask about.
      assert.deepEqual(worker.calls, [
        "GET /blocks/user/100",
        "PUT /rooms/778/people/100",
      ]);
      assert.match(plainText(started.log.replies[0]), /^### Document\nA document started by <@100>\./);
      assert.deepEqual(customIds(started.log.replies[0]), [
        "mv:room:join:doc:100",
        "mv:room:end:doc:100",
      ]);
      const grant = rooms.enter("778", "100", "any");
      assert.equal(grant.kind, "doc");
      assert.equal(grant.guildId, undefined);
      assert.equal(grant.channelId, "310");
      assert.equal(grant.name, "Document");
    }));
});

Deno.test("where the bot may not post, the card is for its starter alone and nothing is saved into it", async () => {
  await withEnv(on, () =>
    withWorker(async (worker) => {
      const { rooms } = serveRooms(worker);
      // The server installed the bot but keeps it out of this channel.
      const kept = command({ installed: true, appPermissions: 0n });
      await new Board().run(kept.ctx as never);
      const [card] = kept.log.replies;
      assert.ok(card!.flags & EPHEMERAL);
      assert.match(plainText(card), /^### Board\nA board\. Only you see this: MPEG-V may not post in this channel\.\nPress Join, then Invite in the workspace to bring others in\.\n-# Not saved here\. Use Export in the workspace to keep it\.\nJoin$/);
      assert.deepEqual(customIds(card), ["mv:room:join:board:100"]);
      assert.equal(rooms.enter("777", "100", "any").hidden, true);
      // A token would only save into a message nobody else sees.
      assert.deepEqual(rooms.state("777").tokens, []);

      // View Channel, Send Messages and Attach Files: public as anywhere else.
      const allowed = command({
        installed: true,
        appPermissions: 1n << 10n | 1n << 11n | 1n << 15n,
      }, "780");
      await new Board().run(allowed.ctx as never);
      assert.equal(allowed.log.replies[0]!.flags & EPHEMERAL, 0);
      assert.equal(customIds(allowed.log.replies[0]).length, 2);
      assert.equal(rooms.enter("780", "100", "any").hidden, undefined);

      // Discord hides the answer itself where this person may not use apps in
      // public: the card is rewritten to say so, and is not saved into either.
      const forced = command({}, "781", EPHEMERAL);
      await new Board().run(forced.ctx as never);
      assert.equal(forced.log.replies[0]!.flags & EPHEMERAL, 0);
      assert.equal(forced.log.edits.length, 1);
      assert.equal(forced.log.edits[0]!.flags, COMPONENTS_V2);
      assert.match(plainText(forced.log.edits[0]), /Only you see this/);
      assert.deepEqual(customIds(forced.log.edits[0]), ["mv:room:join:board:100"]);
      assert.equal(rooms.enter("781", "100", "any").hidden, true);
      assert.deepEqual(rooms.state("781").tokens, []);

      // Join on such a card after the worker forgot it: still not saved into.
      const again = fake({
        customId: "mv:room:join:board:100",
        message: {
          id: "782",
          flags: EPHEMERAL | COMPONENTS_V2,
          components: roomCard({ kind: "board", name: "Board", starterId: "100", hidden: true }),
        },
      });
      await dispatch(buttonRoutes, again.ctx as never);
      assert.deepEqual(again.log.responses, [{ type: 12 }]);
      assert.equal(rooms.enter("782", "100", "any").hidden, true);

      // /activity invite cannot post there either: said privately, with a way in.
      const inviting = fake({ installed: true, appPermissions: 0n, options: { invite: true } });
      await new ActivityCommand().run(inviting.ctx as never);
      assert.ok(inviting.log.replies[0]!.flags & EPHEMERAL);
      assert.match(plainText(inviting.log.replies[0]), /may not post in this channel\. Open the workspace and use Invite there\./);
      assert.deepEqual(customIds(inviting.log.replies[0]), ["mv:launch"]);
    }));
});

Deno.test("nothing public is posted for a blocked account, a missing workspace or a worker that is down", async () => {
  // The workspace is not connected: said privately, nothing asked of the worker.
  await withEnv({ DISCORD_ACTIVITY_ENABLED: undefined }, () =>
    withWorker(async (worker) => {
      serveRooms(worker);
      const off = command({});
      await new Board().run(off.ctx as never);
      assert.ok(off.log.replies[0]!.flags & EPHEMERAL);
      assert.match(plainText(off.log.replies[0]), /not connected/);
      assert.equal(worker.calls.length, 0);
    }));
  await withEnv(on, () =>
    withWorker(async (worker) => {
      const { rooms } = serveRooms(worker);
      await addBlock(worker.database, "guild", "200", "spam");
      const blocked = command({});
      await new Board().run(blocked.ctx as never);
      assert.equal(blocked.log.replies.length, 1);
      assert.ok(blocked.log.replies[0]!.flags & EPHEMERAL);
      assert.equal(customIds(blocked.log.replies[0]).length, 0);
      assert.ok(!worker.calls.some((call) => call.includes("/rooms/")));
      assert.equal(rooms.size, 0);
    }));
  await withEnv(on, () =>
    withWorker(async (worker) => {
      let down = false;
      serveRooms(worker, () => down);
      // The block list cannot be read: refused before anything is posted.
      worker.other = () => new Response(null, { status: 503 });
      const unknown = command({});
      await new Board().run(unknown.ctx as never);
      assert.ok(unknown.log.replies[0]!.flags & EPHEMERAL);
      assert.equal(customIds(unknown.log.replies[0]).length, 0);
      // The card went out but the room could not be noted: the card is taken back.
      serveRooms(worker, () => down);
      down = true;
      const lost = command({});
      await new Board().run(lost.ctx as never);
      assert.equal(customIds(lost.log.replies[0]).length, 2);
      assert.equal(lost.log.edits.length, 1);
      assert.equal(customIds(lost.log.edits[0]).length, 0);
      assert.match(plainText(lost.log.edits[0]), /could not be opened right now/);
    }));
});

Deno.test("Join notes who pressed it and what the message holds, then launches the Activity", async () => {
  await withEnv(on, () =>
    withWorker(async (worker) => {
      const { rooms, records } = serveRooms(worker);
      const press = (init: FakeInit = {}) => {
        const made = fake({
          customId: "mv:room:join:board:100",
          userId: "101",
          message: { id: "777", components: received(saved) },
          ...init,
        });
        made.interaction.attachmentSizeLimit = 10 * MIB;
        return made;
      };
      // This worker has never heard of the message: the message says enough.
      const joined = press();
      await dispatch(buttonRoutes, joined.ctx as never);
      // The launch is the first and only response.
      assert.deepEqual(joined.log.responses, [{ type: 12 }]);
      assert.equal(joined.log.replies.length + joined.log.updates, 0);
      assert.deepEqual(worker.calls, ["PUT /rooms/777/people/101"]);
      assert.deepEqual(rooms.waiting("101", "call"), {
        id: "777",
        kind: "board",
        name: "Q3 plan",
      });
      const grant = rooms.enter("777", "101", "call");
      assert.equal(grant.starterId, "100");
      assert.deepEqual(grant.saved.map((file) => file.name).sort(), [
        "Q3_plan.mvboard",
        "Q3_plan.png",
      ]);
      assert.equal(grant.saved.find((file) => file.name.endsWith(".mvboard"))!.size, 2048);
      assert.ok(grant.saved.every((file) => file.url.startsWith("https://cdn.discordapp.com/attachments/")));
      // A Join is not a start, and its token is not kept: it cannot edit the message.
      assert.equal(records.length, 0);
      assert.deepEqual(rooms.state("777").tokens, []);
      // The person who did not press Join has nothing waiting.
      assert.equal(rooms.waiting("102", "elsewhere"), undefined);

      // If Discord refuses the launch nothing stays waiting.
      const refused = press({ userId: "103" });
      refused.interaction.reply = () => {
        throw new Error("Activities are not enabled");
      };
      const error = console.error;
      console.error = () => {};
      try {
        await dispatch(buttonRoutes, refused.ctx as never);
      } finally {
        console.error = error;
      }
      assert.equal(worker.calls.at(-1), "DELETE /rooms/777/people/103");
      assert.equal(rooms.waiting("103", "elsewhere"), undefined);

      // A blocked person is told so privately and nothing launches.
      await addBlock(worker.database, "user", "104", "spam");
      const blocked = press({ userId: "104" });
      await dispatch(buttonRoutes, blocked.ctx as never);
      assert.equal(blocked.log.responses.length, 0);
      assert.ok(blocked.log.replies[0]!.flags & EPHEMERAL);
      assert.match(plainText(blocked.log.replies[0]), /terms of service/);
      assert.equal(rooms.waiting("104", "elsewhere"), undefined);

      // A button this bot did not write is answered, not acted on.
      const odd = press({ customId: "mv:room:join:sheet:100" });
      await dispatch(buttonRoutes, odd.ctx as never);
      assert.equal(odd.log.responses.length, 0);
      assert.match(plainText(odd.log.replies[0]), /out of date/);
    }));
});

Deno.test("End is for the starter and moderators: Join goes, the last save stays", async () => {
  await withEnv(on, () =>
    withWorker(async (worker) => {
      let down = false;
      const { rooms } = serveRooms(worker, () => down);
      const press = (init: FakeInit = {}) =>
        fake({
          customId: "mv:room:end:board:100",
          message: { id: "777", components: received(saved) },
          ...init,
        });
      const stranger = press({ userId: "101" });
      await dispatch(buttonRoutes, stranger.ctx as never);
      assert.ok(stranger.log.replies[0]!.flags & EPHEMERAL);
      assert.match(plainText(stranger.log.replies[0]), /Only the person who started this/);
      assert.equal(stranger.log.updates + worker.calls.length, 0);

      // The worker cannot be told: the room would go on, so the card is left alone.
      down = true;
      const failed = press();
      await dispatch(buttonRoutes, failed.ctx as never);
      assert.equal(failed.log.edits.length, 0);
      assert.match(plainText(failed.log.replies[0]), /could not be ended right now/);
      down = false;

      rooms.join("777", "101", {
        kind: "board",
        channelId: "300",
        starterId: "100",
        limit: 10 * MIB,
        saved: [],
      });
      const ended = press();
      await dispatch(buttonRoutes, ended.ctx as never);
      assert.equal(ended.log.updates, 1);
      assert.equal(worker.calls.at(-1), "POST /rooms/777/end");
      const card = ended.log.edits.at(-1)!;
      assert.deepEqual(customIds(card), []);
      assert.match(plainText(card), /^### Q3 plan\nA board started by <@100>\. Ended\.\n-# Saved <t:1700000000:R>$/);
      // The saved picture and file are still shown, by the names they were uploaded under.
      const json = JSON.stringify(card.components);
      assert.ok(json.includes("attachment://Q3_plan.png"));
      assert.ok(json.includes("attachment://Q3_plan.mvboard"));
      // Nothing is dropped from the message.
      assert.equal(card.attachments, undefined);
      assert.equal(card.flags, COMPONENTS_V2);
      // Nobody enters after that, and the token allows one last save.
      assert.deepEqual(rooms.state("777"), {
        ended: true,
        tokens: [ended.interaction.token],
      });
      assert.throws(() => rooms.enter("777", "101", "call"), /ended in chat/);
      const late = fake({
        customId: "mv:room:join:board:100",
        userId: "102",
        message: { id: "777", components: received(saved) },
      });
      await dispatch(buttonRoutes, late.ctx as never);
      assert.equal(late.log.responses.length, 0);
      assert.match(plainText(late.log.replies[0]), /ended in chat/);

      // Someone who can manage messages may end another person's board.
      const moderator = press({
        userId: "105",
        permissions: 1n << 13n,
        message: { id: "779", components: received({ ...saved, picture: undefined }) },
      });
      await dispatch(buttonRoutes, moderator.ctx as never);
      assert.equal(moderator.log.updates, 1);
      assert.equal(rooms.state("779").ended, true);
      assert.ok(!JSON.stringify(moderator.log.edits.at(-1)!.components).includes(".png"));
    }));
});

Deno.test("/activity launches, or posts a Join card others can launch from", async () => {
  await withEnv(on, async () => {
    const alone = fake();
    await new ActivityCommand().run(alone.ctx as never);
    assert.deepEqual(alone.log.responses, [{ type: 12 }]);
    assert.equal(alone.log.replies.length, 0);

    const inviting = fake({ options: { invite: true } });
    await new ActivityCommand().run(inviting.ctx as never);
    // The card is the one response; it is public and pings nobody.
    assert.equal(inviting.log.responses.length, 0);
    const [card] = inviting.log.replies;
    assert.equal(card!.flags & EPHEMERAL, 0);
    assert.deepEqual(card!.allowed_mentions, { parse: [] });
    assert.match(plainText(card), /<@100> invites you to work on files together\. Press Join\.\nJoin$/);
    assert.deepEqual(customIds(card), ["mv:launch"]);
    // Anyone who presses it launches the Activity in this chat.
    const guest = fake({ customId: "mv:launch", userId: "101" });
    await dispatch(buttonRoutes, guest.ctx as never);
    assert.deepEqual(guest.log.responses, [{ type: 12 }]);
  });
  await withEnv({ DISCORD_ACTIVITY_ENABLED: undefined }, async () => {
    const off = fake({ options: { invite: true } });
    await new ActivityCommand().run(off.ctx as never);
    assert.ok(off.log.replies[0]!.flags & EPHEMERAL);
    assert.equal(customIds(off.log.replies[0]).includes("mv:launch"), false);
  });
});
