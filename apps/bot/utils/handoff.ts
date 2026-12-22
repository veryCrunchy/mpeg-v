import {
  type PendingSource,
  selectPendingFiles,
} from "../../mpeg-v/types/pendingOpen.ts";
import {
  activityEnabled,
  launchActivity,
  toolboxReply,
} from "utils/activity.ts";
import { failureText, notice, type Reply } from "utils/ui.ts";
import { workerJson } from "utils/worker.ts";

interface Attached {
  url: string;
  filename: string;
  size: number;
  contentType?: string | null;
}
type Launchable = Parameters<typeof launchActivity>[0];
export interface HandoffContext extends Launchable {
  author: { id: string };
  guildId?: string;
  channelId?: string;
}
const failed = "The files could not be handed to the workspace. Try again.";

/**
 * Leaves the attachments with the worker for this person, then launches the
 * Activity, which collects them once it knows who is signed in. Discord allows
 * three seconds for the launch, so the handoff has a short deadline of its own.
 */
export async function openInActivity(
  ctx: HandoffContext,
  attachments: readonly Attached[],
  messageId?: string,
  /** A page of the site to show instead, when the message is about one. */
  page?: string,
  /** The words of a message that has nothing else, to open as a text file. */
  text?: { name: string; content: string },
): Promise<boolean> {
  const tell = async (body: Reply) => {
    await ctx.write(body);
    return false;
  };
  if (!activityEnabled()) return tell(toolboxReply(false));
  if (!attachments.length && !page && !text) {
    return tell(notice(
      "There is nothing in this message to open.",
      {
        hint:
          "Open in MPEG-V works on messages with files or text, on replies to them, and on MPEG-V's own messages.",
      },
    ));
  }
  const { files, skipped } = selectPendingFiles(attachments);
  if (!files.length && !page && !text) {
    return tell(notice(
      "These files are too large to open here. The workspace takes up to 100 MiB at a time.",
    ));
  }
  const source: PendingSource = {
    guildId: ctx.guildId,
    channelId: ctx.channelId,
    messageId,
  };
  const path = `/pending-open/${ctx.author.id}`;
  try {
    await workerJson(
      path,
      "PUT",
      {
        files,
        source,
        skipped,
        // Files come first; a page or the message's words only stand in for them.
        ...(files.length ? {} : page ? { page } : { text }),
      },
      failed,
      2_000,
    );
  } catch (error) {
    return tell(notice(failureText(error, failed), { tone: "error" }));
  }
  const launched = await launchActivity(ctx);
  // Nothing will collect the files if the workspace did not open.
  if (!launched) await workerJson(path, "DELETE").catch(() => {});
  return launched;
}
