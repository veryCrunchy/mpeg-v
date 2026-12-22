/**
 * Entering a room on the website, where there is no Discord call to say which
 * room a person belongs in. There is one public room, and private rooms whose
 * name nobody can guess: the link to one is what lets a person in.
 */

/** The room everyone on the site shares. */
export const PUBLIC_ROOM = "public";
export const GUEST_NAME = "Guest";
export const NAME_MAX = 32;

/** A room name as the server accepts it, or nothing. */
export function roomId(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w-]{1,64}$/.test(value) ? value : undefined;
}

/** A private room's name: 128 random bits, written with letters, digits, `-` and `_`. */
export function newRoomId(random: (bytes: Uint8Array) => Uint8Array = (bytes) => crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(16));
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The name a person typed, tidied: one line, no stray spaces, not too long. */
export function guestName(value: unknown): string {
  const text = typeof value === "string"
    // Control characters and the marks that flip reading direction have no place in a name.
    ? value.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim()
    : "";
  return [...text].slice(0, NAME_MAX).join("").trim() || GUEST_NAME;
}

/** The address that brings someone into a room. */
export function inviteLink(origin: string, room: string): string {
  return `${origin.replace(/\/+$/, "")}/?room=${encodeURIComponent(room)}`;
}

const NAME_KEY = "mpeg-v:room-name";
type Kept = Pick<Storage, "getItem" | "setItem">;
/** The name used last time, so it is asked for once and not on every visit. */
export function keptName(storage: Kept | undefined): string {
  try {
    const kept = storage?.getItem(NAME_KEY);
    return kept ? guestName(kept) : "";
  } catch {
    return "";
  }
}
export function keepName(storage: Kept | undefined, name: string) {
  try {
    storage?.setItem(NAME_KEY, guestName(name));
  } catch {
    // Storage can be unavailable, for example in a private window.
  }
}
