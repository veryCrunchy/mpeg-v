import { strict as assert } from "node:assert";
import { COMPONENTS_V2, EPHEMERAL, fake } from "./helpers.ts";
const { begin, deliver, placement } = await import("../utils/posting.ts");
const { container, notice, plainText, reply, text } = await import(
  "../utils/ui.ts"
);

const VIEW = 1n << 10n, SEND = 1n << 11n, FILES = 1n << 15n, HISTORY = 1n << 16n;
const IN_THREADS = 1n << 38n;
const target = { id: "400", channelId: "300" };
const result = (words = "the result") =>
  reply([container([text(words)])], { ephemeral: false });

Deno.test("results are for everyone, unless kept private or the server keeps the bot out", () => {
  // Installed by a person only: the command's own response carries the result.
  assert.deepEqual(placement(fake().ctx), { ephemeral: false, replyTo: undefined });
  assert.deepEqual(placement(fake().ctx, { target }), {
    ephemeral: false,
    replyTo: undefined,
  });
  assert.deepEqual(placement(fake().ctx, { private: true, target }), {
    ephemeral: true,
  });

  // A member of the server posts under the message, where it may write.
  const member = (appPermissions: bigint, thread = false) =>
    placement(
      fake({
        installed: true,
        appPermissions,
        thread: thread ? { parentId: "1" } : undefined,
      }).ctx,
      { target },
    );
  assert.deepEqual(member(VIEW | SEND | FILES | HISTORY), {
    ephemeral: false,
    replyTo: target,
  });
  // Without the history it cannot point at a message, but it can still post.
  assert.deepEqual(member(VIEW | SEND | FILES), {
    ephemeral: false,
    replyTo: undefined,
  });
  // Kept out of the channel, in any of these ways: nothing is posted there.
  for (const missing of [0n, SEND | FILES | HISTORY, VIEW | FILES | HISTORY, VIEW | SEND | HISTORY]) {
    assert.deepEqual(member(missing), { ephemeral: true });
  }
  // Threads have their own permission to write.
  assert.deepEqual(member(VIEW | SEND | FILES | HISTORY, true), { ephemeral: true });
  assert.deepEqual(member(VIEW | IN_THREADS | FILES | HISTORY, true), {
    ephemeral: false,
    replyTo: target,
  });

  // In its own direct messages the bot can reply under a message too.
  assert.deepEqual(
    placement(fake({ guildId: null, context: 1 }).ctx, { target }),
    { ephemeral: false, replyTo: target },
  );
  assert.deepEqual(
    placement(fake({ guildId: null, context: 2 }).ctx, { target }),
    { ephemeral: false, replyTo: undefined },
  );
});

Deno.test("an answer about a message is posted as a reply under it", async () => {
  const { ctx, log } = fake();
  const place = { ephemeral: false, replyTo: target };
  await begin(ctx, place);
  // Only the person who asked sees that the bot is working.
  assert.deepEqual(log.deferred, [true]);
  await deliver(ctx, place, result("first"));
  assert.equal(log.posted.length, 1);
  assert.equal(log.posted[0]!.channelId, "300");
  assert.deepEqual(log.posted[0]!.message_reference, {
    message_id: "400",
    fail_if_not_exists: false,
  });
  assert.equal(log.posted[0]!.flags, COMPONENTS_V2);
  // Nobody is pinged, not even whoever wrote the message.
  assert.deepEqual(log.posted[0]!.allowed_mentions, {
    parse: [],
    replied_user: false,
  });
  // The private "working" note goes; nothing else is said to the asker.
  assert.deepEqual([log.deleted, log.edits.length, log.replies.length], [1, 0, 0]);

  // More results of the same command go under the same message.
  await deliver(ctx, place, result("second"));
  assert.deepEqual(log.posted.map((sent) => plainText(sent)), ["first", "second"]);
  assert.equal(log.deleted, 1);
  // A failure after that is still only for the asker.
  await deliver(ctx, place, notice("It failed.", { tone: "error" }));
  assert.equal(log.posted.length, 2);
  assert.equal(log.replies[0]!.flags, COMPONENTS_V2 | EPHEMERAL);
  assert.equal(plainText(log.replies[0]), "It failed.");
});

Deno.test("a failure never reaches the channel", async () => {
  // Under a message: the private "working" note becomes the failure.
  const under = fake();
  const reply = { ephemeral: false, replyTo: target };
  await begin(under.ctx, reply);
  await deliver(under.ctx, reply, notice("No match."));
  assert.deepEqual([under.log.posted.length, under.log.deleted], [0, 0]);
  assert.equal(plainText(under.log.edits[0]), "No match.");

  // After a command: the "working" note everyone saw goes, and the failure
  // follows for one person.
  const command = fake();
  const open = { ephemeral: false };
  await begin(command.ctx, open);
  assert.deepEqual(command.log.deferred, [false]);
  await deliver(command.ctx, open, notice("No match."));
  assert.deepEqual([command.log.deleted, command.log.edits.length], [1, 0]);
  assert.equal(command.log.replies[0]!.flags, COMPONENTS_V2 | EPHEMERAL);

  // A result simply takes the place of the note.
  const fine = fake(), again = { ephemeral: false };
  await begin(fine.ctx, again);
  await deliver(fine.ctx, again, result());
  assert.deepEqual([fine.log.deleted, fine.log.replies.length], [0, 0]);
  assert.equal(plainText(fine.log.edits[0]), "the result");
});

Deno.test("when Discord refuses the reply, the person who asked still gets the result", async () => {
  const warned: string[] = [];
  const { ctx, log } = fake({
    refuseWrite: { status: 403, code: 50013, message: "Missing Permissions" },
  });
  Object.assign(ctx.client, { logger: { warn: (line: string) => warned.push(line) } });
  const place = { ephemeral: false, replyTo: target };
  await begin(ctx, place);
  await deliver(ctx, place, result());
  assert.deepEqual([log.posted.length, log.deleted], [0, 0]);
  assert.equal(plainText(log.edits[0]), "the result");
  // The reason is logged, without anything of the card.
  assert.deepEqual(warned, [
    "A result could not be posted as a reply: 403 50013 Missing Permissions",
  ]);
});

Deno.test("a private command stays private from start to finish", async () => {
  const { ctx, log } = fake();
  const place = placement(ctx, { private: true, target });
  await begin(ctx, place);
  assert.deepEqual(log.deferred, [true]);
  await deliver(ctx, place, result("first"));
  await deliver(ctx, place, result("second"));
  assert.deepEqual([log.posted.length, log.deleted], [0, 0]);
  assert.equal(plainText(log.edits[0]), "first");
  // Later answers follow, still for one person.
  assert.equal(log.replies[0]!.flags, COMPONENTS_V2 | EPHEMERAL);
  assert.equal(plainText(log.replies[0]), "second");
});
