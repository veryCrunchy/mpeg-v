import type { SourceRef } from "utils/results.ts";

export interface SourceFile {
  id: string;
  url: string;
  filename: string;
  size?: number;
}
/**
 * Attachments the bot recently worked on, so a follow-up button can use the
 * same file again. Held in memory for an hour and gone after a restart; message
 * attachments can be looked up again from Discord, command uploads cannot.
 */
export class RecentSources {
  private items = new Map<string, { file: SourceFile; expires: number }>();
  constructor(private ttl = 60 * 60_000, private capacity = 2000) {}
  remember(file: SourceFile, now = Date.now()) {
    this.items.delete(file.id);
    for (const [id, item] of this.items) {
      if (item.expires > now && this.items.size < this.capacity) break;
      this.items.delete(id);
    }
    this.items.set(file.id, { file, expires: now + this.ttl });
  }
  recall(id: string, now = Date.now()): SourceFile | undefined {
    const item = this.items.get(id);
    if (!item) return undefined;
    if (item.expires > now) return item.file;
    this.items.delete(id);
    return undefined;
  }
  get size() {
    return this.items.size;
  }
}
export const recentSources = new RecentSources();

export interface SourceContext {
  client: {
    messages: {
      fetch(
        messageId: string,
        channelId: string,
        force?: boolean,
      ): Promise<{
        attachments: {
          id: string;
          url: string;
          filename: string;
          size: number;
        }[];
      }>;
    };
  };
}
/**
 * Finds the file a follow-up refers to: from memory while it is recent, or by
 * reading the original message again, which also gives a fresh download link.
 */
export async function resolveSource(
  ctx: SourceContext,
  ref: SourceRef,
): Promise<SourceFile> {
  const recent = recentSources.recall(ref.attachmentId);
  if (recent) return recent;
  if (ref.channelId && ref.messageId) {
    try {
      const message = await ctx.client.messages.fetch(
        ref.messageId,
        ref.channelId,
        true,
      );
      const found = message.attachments.find((item) =>
        item.id === ref.attachmentId
      );
      if (found) {
        return {
          id: found.id,
          url: found.url,
          filename: found.filename,
          size: found.size,
        };
      }
    } catch { /* Reported below: deleted, or in a place the bot cannot read. */ }
  }
  throw new Error("The original file is no longer available", {
    cause: "Attach it again, or use the Apps menu on the message that has it.",
  });
}
