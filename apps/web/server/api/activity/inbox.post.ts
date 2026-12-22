import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import { serviceJson } from "../../utils/service";
import { openablePage } from "../../../utils/core/openPage";

interface Pending {
  id: string;
  expiresAt: number;
  skipped: number;
  source: { guildId?: string; channelId?: string; messageId?: string };
  files: { url: string; name: string; size: number; contentType: string }[];
  page?: string;
  text?: { name: string; content: string };
}

/**
 * Collects the files this person sent to the workspace from a Discord message.
 * They can be collected once. Attachment addresses stay on the server: the
 * browser gets names and sizes, and asks for the bytes by position.
 */
export default defineEventHandler(async (event) => {
  const identity = await discordIdentity(event);
  rateLimit(`activity-inbox:${identity.id}`, 20);
  const config = useRuntimeConfig(event);
  const { pending } = await serviceJson<{ pending: Pending | null }>(
    config.preferencesUrl,
    config.preferencesToken,
    `/pending-open/${identity.id}/claim`,
    "POST",
  );
  if (!pending) return { pending: null };
  return {
    pending: {
      id: pending.id,
      expiresAt: pending.expiresAt,
      skipped: pending.skipped,
      source: pending.source,
      // Checked again here: only this site's own openable pages are passed on.
      page: openablePage(pending.page),
      // The words of the message this person chose, when it had no files.
      text: pending.text,
      files: pending.files.map(({ name, size, contentType }) => ({
        name,
        size,
        contentType,
      })),
    },
  };
});
