import { createEvent } from "seyfert";
import {
  BlockedError,
  isValidAudioFile,
  videoReply,
} from "utils/generateVideo.ts";
import { autoConvertEnabled } from "utils/channelSettings.ts";
import { cid } from "utils/customId.ts";
import { button, notice, remember } from "utils/ui.ts";

// Replies are threaded under the audio without pinging whoever posted it.
const quiet = { parse: [] as never[], replied_user: false };

export default createEvent({
  data: { name: "messageCreate" },
  async run(message) {
    // Avoid conversion loops and never execute source code from chat messages.
    if (message.author.bot || message.webhookId) return;
    // Only the attachment list is read. Message text is never inspected here.
    const files = message.attachments.filter((file) =>
      isValidAudioFile(file.filename)
    );
    if (!files.length) return;
    try {
      if (!(await autoConvertEnabled(message))) return;
    } catch {
      // Without the server's settings, stay quiet rather than risk an unwanted reply.
      return;
    }
    for (const file of files) {
      try {
        const body = await videoReply(message, {
          file,
          type: "auto",
          ownerId: message.author.id,
          ephemeral: false,
          message: { id: message.id, channelId: message.channelId },
        });
        remember(
          await message.reply({ ...body, allowed_mentions: quiet }),
          body,
        );
      } catch (error) {
        // Blocked accounts and servers get no automatic replies at all.
        if (error instanceof BlockedError) return;
        await message.reply({
          ...notice(
            "This audio could not be converted. Try a smaller file, or use `/generate video` to see why.",
            {
              tone: "error",
              ephemeral: false,
              buttons: [button("Delete", cid("del", message.author.id))],
            },
          ),
          allowed_mentions: quiet,
        });
      }
    }
  },
});
