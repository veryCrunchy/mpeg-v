import { randomBytes } from "node:crypto";

/** How long an invite can be used after it was made. */
export const INVITE_MS = 6 * 60 * 60_000;

export interface Invite {
  /** The room the person who invited was in. */
  room: string;
  /** Set when that room is a board or document started in chat. */
  message?: string;
  /** Who made it. */
  by: string;
}

/**
 * Invites that carry a room. A link shared from the Activity opens a new
 * Activity for whoever follows it, which on its own knows nothing of the room
 * the link came from. The link carries one of these codes, and the code names
 * the room. Kept in memory: an invite does not outlive the rooms of this
 * process anyway.
 */
export function createInvites(
  options: { now?: () => number; most?: number } = {},
) {
  const now = options.now ?? Date.now, most = options.most ?? 5000;
  const invites = new Map<string, Invite & { expires: number }>();
  function sweep() {
    const current = now();
    for (const [code, invite] of invites) {
      if (invite.expires <= current) invites.delete(code);
    }
  }
  return {
    /** A code for this room. Asking again for the same room gives the same code, good for longer. */
    make(invite: Invite): string {
      sweep();
      for (const [code, held] of invites) {
        if (held.room === invite.room && held.by === invite.by) {
          held.expires = now() + INVITE_MS;
          return code;
        }
      }
      // The oldest go first when there are too many.
      while (invites.size >= most) {
        invites.delete(invites.keys().next().value!);
      }
      const code = randomBytes(16).toString("base64url");
      invites.set(code, { ...invite, expires: now() + INVITE_MS });
      return code;
    },
    /** The invite behind a code, while it lasts. */
    find(code: unknown): Invite | undefined {
      if (typeof code !== "string" || !/^[\w-]{22}$/.test(code)) return;
      const invite = invites.get(code);
      if (!invite) return;
      if (invite.expires <= now()) {
        invites.delete(code);
        return;
      }
      const { expires: _expires, ...rest } = invite;
      return rest;
    },
    get size() {
      return invites.size;
    },
  };
}
/** The invites of this server process. */
export const togetherInvites = createInvites();
