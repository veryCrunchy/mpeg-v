import {
  ContextMenuCommand,
  Declare,
  type MenuCommandContext,
  type MessageCommandInteraction,
} from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { openMessage } from "utils/openFiles.ts";

@Declare({
  name: "Open in MPEG-V",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.Message,
})
export default class OpenInActivity extends ContextMenuCommand {
  override run(ctx: MenuCommandContext<MessageCommandInteraction>) {
    // No deferral: launching the workspace has to be the first response.
    // Looks inside component cards too: the bot's own results keep their files there.
    return openMessage(ctx, ctx.target);
  }
}
