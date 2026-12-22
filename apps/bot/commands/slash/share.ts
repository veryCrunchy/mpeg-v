import {
  Command,
  type CommandContext,
  Declare,
  IgnoreCommand,
  Options,
} from "seyfert";
import { keepChoices, keepOptions, shareReply } from "utils/share.ts";
import { send } from "utils/ui.ts";

@Declare({
  name: "share",
  description: "Share a file that is too large to attach in Discord",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(keepOptions)
export default class Share extends Command {
  override async run(ctx: CommandContext<typeof keepOptions>) {
    // A command cannot carry a file over Discord's limit, so it hands out a
    // private link to the upload page instead.
    await ctx.deferReply(true);
    return send(ctx, await shareReply(ctx, keepChoices(ctx.options)));
  }
}
