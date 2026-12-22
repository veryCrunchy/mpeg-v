import assert from "node:assert/strict";
import test from "node:test";
import {
  guestName,
  inviteLink,
  keepName,
  keptName,
  newRoomId,
  PUBLIC_ROOM,
  roomId,
} from "../utils/together/entry";

test("a private room's name cannot be guessed and is one the server accepts", () => {
  const made = new Set(Array.from({ length: 200 }, () => newRoomId()));
  assert.equal(made.size, 200);
  for (const id of made) {
    assert.equal(id.length, 22);
    assert.equal(roomId(id), id);
  }
  // Every possible byte ends up as a letter, digit, "-" or "_".
  assert.equal(roomId(newRoomId((bytes) => bytes.fill(255))), "_____________________w");
  assert.equal(roomId(newRoomId((bytes) => bytes.fill(251))), "-_v7-_v7-_v7-_v7-_v7-w");
  assert.equal(roomId(PUBLIC_ROOM), PUBLIC_ROOM);
});

test("only a plain room name is taken from a link", () => {
  for (const bad of ["", "a b", "a/b", "../x", "x".repeat(65), ["a"], undefined, 4, "ä"]) {
    assert.equal(roomId(bad), undefined);
  }
  assert.equal(roomId("Team-room_1"), "Team-room_1");
});

test("a typed name is tidied and never empty", () => {
  assert.equal(guestName("  Ada   Lovelace \n"), "Ada Lovelace");
  assert.equal(guestName(""), "Guest");
  assert.equal(guestName("   "), "Guest");
  assert.equal(guestName(undefined), "Guest");
  assert.equal(guestName("\u202eevil\u202c"), "evil");
  assert.equal([...guestName("😀".repeat(50))].length, 32);
  assert.equal(guestName("a".repeat(31) + " b"), "a".repeat(31));
});

test("the invite link leads to the room on this site", () => {
  assert.equal(inviteLink("https://mpeg-v.com/", "abc-DEF_1"), "https://mpeg-v.com/?room=abc-DEF_1");
  const link = new URL(inviteLink("https://mpeg-v.com", newRoomId()));
  assert.equal(link.origin, "https://mpeg-v.com");
  assert.equal(roomId(link.searchParams.get("room")), link.searchParams.get("room"));
});

test("the name is remembered, and a browser without storage is no trouble", () => {
  const held = new Map<string, string>();
  const storage = {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  };
  assert.equal(keptName(storage), "");
  keepName(storage, "  Ada ");
  assert.equal(keptName(storage), "Ada");
  const broken = {
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  };
  assert.equal(keptName(broken), "");
  keepName(broken, "Ada");
  assert.equal(keptName(undefined), "");
});
