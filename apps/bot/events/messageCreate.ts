import { createEvent } from "seyfert";
import {
  BlockedError,
  generateVideo,
  isValidAudioFile,
} from "utils/generateVideo.ts";
import { autoConvertEnabled } from "utils/channelSettings.ts";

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
        const [attachment, res] = await generateVideo(file, message, "auto");
        await message.reply({
          content: `Completed in ${
            Number(res.headers.get("Conversion-Time")) / 1000
          } seconds`,
          files: [attachment],
          allowed_mentions: { parse: [], replied_user: false },
        });
      } catch (error) {
        // Blocked accounts and servers get no automatic replies at all.
        if (error instanceof BlockedError) return;
        await message.reply({
          content:
            "This audio could not be converted. Try a smaller file or use /generate video for details.",
          allowed_mentions: { parse: [], replied_user: false },
        });
      }
    }
  },
});
