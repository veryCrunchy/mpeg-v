import {
  ContextMenuCommand,
  Declare,
  type MenuCommandContext,
  type MessageCommandInteraction,
} from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { convertPrompt, convertible } from "utils/menus.ts";
import { placement } from "utils/posting.ts";
import { recentSources } from "utils/sources.ts";
import { notice } from "utils/ui.ts";

@Declare({
  name: "Convert audio",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.Message,
})
export default class ConvertAudio extends ContextMenuCommand {
  override run(ctx: MenuCommandContext<MessageCommandInteraction>) {
    const files = ctx.target.attachments.filter((file) =>
      convertible(file.filename)
    );
    if (!files.length) {
      return ctx.write(
        notice("This message has no audio or video files to convert."),
      );
    }
    // Where the bot cannot read the message again, the choice still finds the file.
    for (const file of files) recentSources.remember(file);
    return ctx.write(
      convertPrompt(
        files,
        ctx.target.channelId,
        ctx.target.id,
        !placement(ctx, { target: ctx.target }).ephemeral,
      ),
    );
  }
}
