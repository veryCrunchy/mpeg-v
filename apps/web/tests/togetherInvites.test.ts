import assert from "node:assert/strict";
import test from "node:test";
import { createInvites, INVITE_MS } from "../server/utils/togetherInvites.ts";

test("an invite code names the room it was made in, for a while", () => {
  let now = 1000;
  const invites = createInvites({ now: () => now });
  const code = invites.make({ room: "d:call-1", by: "100" });
  // Short enough for Discord to carry in a link, and not guessable.
  assert.match(code, /^[\w-]{22}$/);
  assert.deepEqual(invites.find(code), { room: "d:call-1", by: "100" });

  // The same person asking again for the same room shares one code, good for longer.
  now += INVITE_MS - 1;
  assert.equal(invites.make({ room: "d:call-1", by: "100" }), code);
  now += INVITE_MS - 1;
  assert.deepEqual(invites.find(code), { room: "d:call-1", by: "100" });
  // Another room or another person gets a code of their own.
  const board = invites.make({ room: "m:900", message: "900", by: "100" });
  assert.notEqual(board, code);
  assert.deepEqual(invites.find(board), { room: "m:900", message: "900", by: "100" });
  assert.notEqual(invites.make({ room: "d:call-1", by: "101" }), code);

  now += 2;
  assert.equal(invites.find(code), undefined);
  assert.deepEqual(invites.find(board)?.room, "m:900");
});

test("unknown, malformed and crowded-out codes lead nowhere", () => {
  const invites = createInvites({ most: 2 });
  const first = invites.make({ room: "d:a", by: "1" });
  for (const wrong of [undefined, null, 7, "", "short", `${first}x`, first.slice(1), "a".repeat(22), {}]) {
    assert.equal(invites.find(wrong), undefined);
  }
  const second = invites.make({ room: "d:b", by: "1" });
  const third = invites.make({ room: "d:c", by: "1" });
  assert.equal(invites.size, 2);
  assert.equal(invites.find(first), undefined);
  assert.ok(invites.find(second) && invites.find(third));
});
