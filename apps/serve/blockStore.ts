import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import { HttpError } from "./http.ts";
import { type PreferencesStore, preferencesStore } from "./preferencesStore.ts";

export type BlockScope = "user" | "guild";
export interface Block {
  scope: BlockScope;
  id: string;
  reason: string;
  createdAt: number;
}
export const blockedMessage = {
  user:
    "Your account can no longer use MPEG-V because of a terms of service violation.",
  guild:
    "This server can no longer use MPEG-V because of a terms of service violation.",
} as const;

/** Accounts and servers barred from the bot for abuse. Managed by the operator only. */
export class BlockStore {
  constructor(private store: PreferencesStore) {}
  private check(scope: BlockScope, id: string) {
    if (!["user", "guild"].includes(scope) || !validDiscordId(id)) {
      throw new HttpError(400, "Choose a user or server ID.");
    }
  }
  get(scope: BlockScope, id: string): Block | undefined {
    this.check(scope, id);
    const row = this.store.database.prepare(
      "SELECT reason, created_at FROM blocks WHERE scope=? AND subject_id=?",
    ).get(scope, id) as { reason: string; created_at: number } | undefined;
    return row && { scope, id, reason: row.reason, createdAt: row.created_at };
  }
  list(): Block[] {
    return (this.store.database.prepare(
      "SELECT scope, subject_id, reason, created_at FROM blocks ORDER BY created_at DESC LIMIT 1000",
    ).all() as {
      scope: BlockScope;
      subject_id: string;
      reason: string;
      created_at: number;
    }[]).map((row) => ({
      scope: row.scope,
      id: row.subject_id,
      reason: row.reason,
      createdAt: row.created_at,
    }));
  }
  add(scope: BlockScope, id: string, reason: unknown, now = Date.now()): Block {
    this.check(scope, id);
    const text = typeof reason === "string" ? reason.trim().slice(0, 500) : "";
    this.store.database.prepare(
      "INSERT INTO blocks(scope,subject_id,reason,created_at) VALUES(?,?,?,?) ON CONFLICT(scope,subject_id) DO UPDATE SET reason=excluded.reason",
    ).run(scope, id, text, now);
    return this.get(scope, id)!;
  }
  remove(scope: BlockScope, id: string): boolean {
    this.check(scope, id);
    return Number(
      this.store.database.prepare(
        "DELETE FROM blocks WHERE scope=? AND subject_id=?",
      ).run(scope, id).changes,
    ) > 0;
  }
  /** Returns which of the two is blocked, checking the account first. */
  blocked(userId?: string, guildId?: string): BlockScope | undefined {
    if (userId && this.get("user", userId)) return "user";
    if (guildId && this.get("guild", guildId)) return "guild";
  }
}
/** Refuses work for blocked accounts and servers. Storage failures refuse too. */
export function assertAllowed(
  actor: { userId?: string; guildId?: string } | undefined,
  getStore: () => PreferencesStore = preferencesStore,
) {
  if (!actor) return;
  const scope = new BlockStore(getStore()).blocked(actor.userId, actor.guildId);
  if (scope) throw new HttpError(403, blockedMessage[scope]);
}
