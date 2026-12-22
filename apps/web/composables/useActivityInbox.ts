/** A file the workspace was asked to open, as listed before it is downloaded. */
export interface InboxEntry {
  name: string;
  size: number;
  contentType: string;
}
export interface ActivityInbox {
  /** The files that arrived, ready for the workspace's own file handling. */
  files: File[];
  /** The Discord message they were attached to. Any of the ids may be missing. */
  source: { guildId?: string; channelId?: string; messageId?: string };
  /** Attachments the bot left out because they were too large or too many. */
  skipped: number;
  /** Names of listed files that could not be downloaded. */
  failed: string[];
  /** A page of this site to show instead, when the message was about one. */
  page?: string;
}
type Workspace = Pick<
  ReturnType<typeof useDiscordWorkspace>,
  "api" | "request"
>;

/**
 * Receives files sent to the Activity with "Open in MPEG-V" in Discord.
 *
 * Pass the same object `useDiscordWorkspace()` returned to the component, and
 * call `receive()` once `connect()` has finished and `connected` is true:
 *
 *   const inbox = useActivityInbox(workspace);
 *   const arrived = await inbox.receive();
 *   if (arrived) addFiles(arrived.files);
 *
 * `receive()` resolves to null when nothing is waiting. Waiting files can be
 * collected once, so a second call resolves to null as well. It rejects with a
 * message fit to show when the files could not be collected at all.
 */
export function useActivityInbox(workspace: Workspace) {
  /** True from the start of `receive()` until it settles. */
  const receiving = ref(false);
  /** Files downloaded so far and how many are expected, for a progress line. */
  const progress = ref({ done: 0, total: 0 });

  async function download(id: string, index: number, entry: InboxEntry) {
    const response = await workspace.request(
      `/api/activity/file?id=${encodeURIComponent(id)}&index=${index}`,
    );
    if (!response.ok) throw new Error("Download failed.");
    const blob = await response.blob();
    return new File([blob], entry.name, { type: entry.contentType });
  }
  async function receive(): Promise<ActivityInbox | null> {
    if (receiving.value) return null;
    receiving.value = true;
    progress.value = { done: 0, total: 0 };
    try {
      const { pending } = await workspace.api("/api/activity/inbox", "POST") as {
        pending:
          | (Pick<ActivityInbox, "source" | "skipped" | "page"> & {
            id: string;
            files: InboxEntry[];
            text?: { name: string; content: string };
          })
          | null;
      };
      if (!pending) return null;
      progress.value = { done: 0, total: pending.files.length };
      const files: File[] = [], failed: string[] = [];
      // One at a time: the files can be large and the server limits parallel downloads.
      for (const [index, entry] of pending.files.entries()) {
        try {
          files.push(await download(pending.id, index, entry));
        } catch {
          failed.push(entry.name);
        }
        progress.value = { done: index + 1, total: pending.files.length };
      }
      // A message without files arrives as its words, opened like a text file.
      if (pending.text?.content) {
        files.push(
          new File([pending.text.content], pending.text.name, {
            type: "text/plain",
          }),
        );
      }
      // Best effort: the server forgets the files by itself a few minutes later.
      workspace.api(
        `/api/activity/inbox?id=${encodeURIComponent(pending.id)}`,
        "DELETE",
      ).catch(() => {});
      return {
        files,
        source: pending.source,
        skipped: pending.skipped,
        failed,
        page: pending.page,
      };
    } finally {
      receiving.value = false;
    }
  }
  return { receive, receiving, progress };
}
