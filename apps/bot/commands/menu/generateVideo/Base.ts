import {
  ContextMenuCommand,
  type MenuCommandContext,
  type MessageCommandInteraction,
} from "seyfert";
import { ALLOWED_EXTENSIONS } from "utils/general.ts";
import { errorReply } from "utils/error.ts";
import { isValidAudioFile, videoReply } from "utils/generateVideo.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import { notice } from "utils/ui.ts";

export class GenerateVideoBase extends ContextMenuCommand {
  protected privateReply = false;
  async run(ctx: MenuCommandContext<MessageCommandInteraction>) {
    const audio = ctx.target.attachments.filter((file) =>
      isValidAudioFile(file.filename)
    );
    // Said privately, before anything public is posted.
    if (!audio.length) {
      return ctx.write(notice(
        `This message has no audio to convert. Supported: ${
          ALLOWED_EXTENSIONS.join(", ")
        }.`,
      ));
    }
    // Each video goes under the message that has the audio.
    const place = placement(ctx, {
      private: this.privateReply,
      target: ctx.target,
    });
    await begin(ctx, place);
    for (const file of audio) {
      await deliver(
        ctx,
        place,
        // A failure is told to the person who asked, never to the channel.
        await videoReply(ctx, {
          file,
          type: "menu",
          ownerId: ctx.author.id,
          ephemeral: place.ephemeral,
          message: {
            id: ctx.target.id,
            channelId: ctx.target.channelId,
            // A reply already points at the message.
            url: place.replyTo ? undefined : ctx.target.url,
          },
        }).catch((error) => errorReply(error)),
      );
    }
  }
}
