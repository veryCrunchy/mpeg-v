import {
  Command,
  type CommandContext,
  createAttachmentOption,
  createBooleanOption,
  Declare,
  IgnoreCommand,
  Options,
  SubCommand,
} from "seyfert";
import { ALLOWED_EXTENSIONS } from "utils/general.ts";
import { errorReply } from "utils/error.ts";
import { isValidAudioFile, videoReply } from "utils/generateVideo.ts";
import { audioVideoOptions, audioVideoOverrides } from "utils/preferences.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import { failureText, notice } from "utils/ui.ts";

const options = {
  file: createAttachmentOption({
    description: `The audio file to convert (${ALLOWED_EXTENSIONS.join(", ")})`,
    required: true,
  }),
  private: createBooleanOption({
    description: "Show the result only to you (default: everyone here sees it)",
    required: false,
  }),
  ...audioVideoOptions,
};
@Declare({
  name: "video",
  description: "Generate a video from an audio file",
  integrationTypes: ["GuildInstall", "UserInstall"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
class Video extends SubCommand {
  override async run(ctx: CommandContext<typeof options>) {
    const audio = ctx.options.file;
    // Mistakes in what was typed are answered privately, before anything is posted.
    let overrides;
    try {
      if (!isValidAudioFile(audio.filename)) {
        throw new Error(
          `Choose an audio file: ${ALLOWED_EXTENSIONS.join(", ")}.`,
        );
      }
      overrides = audioVideoOverrides(ctx.options);
    } catch (error) {
      return ctx.write(
        notice(failureText(error, "Check the options and try again."), {
          tone: "error",
        }),
      );
    }
    const place = placement(ctx, { private: ctx.options.private === true });
    await begin(ctx, place);
    return deliver(
      ctx,
      place,
      await videoReply(ctx, {
        file: audio,
        type: "slash",
        ownerId: ctx.author.id,
        ephemeral: place.ephemeral,
        overrides,
        // A failure is told to the person who asked, never to the channel.
      }).catch((error) => errorReply(error)),
    );
  }
}

@Declare({
  name: "generate",
  description: "Generate ...",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
})
@Options([Video])
export default class ParentCommand extends Command {}
