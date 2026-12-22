import {
  Command,
  type CommandContext,
  createAttachmentOption,
  createBooleanOption,
  Declare,
  IgnoreCommand,
  Options,
} from "seyfert";
import { recogniseReply, songFile } from "utils/recognise.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import { notice } from "utils/ui.ts";

const options = {
  file: createAttachmentOption({
    description: "Audio or video file to listen to",
    required: true,
  }),
  private: createBooleanOption({
    description: "Show the result only to you (default: everyone here sees it)",
  }),
};
@Declare({
  name: "recognise",
  description: "Find out which song is in an audio or video file",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
export default class Recognise extends Command {
  override async run(ctx: CommandContext<typeof options>) {
    const file = songFile([ctx.options.file]);
    // Said privately, before anything public is posted.
    if (!file) return ctx.write(notice("Choose an audio or video file."));
    const place = placement(ctx, { private: ctx.options.private === true });
    await begin(ctx, place);
    return deliver(
      ctx,
      place,
      await recogniseReply(ctx, file, "slash", place.ephemeral),
    );
  }
}
