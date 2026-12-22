import { Command, type CommandContext, Declare, IgnoreCommand } from "seyfert";
import { toolboxReply } from "utils/activity.ts";

@Declare({
  name: "help",
  description: "What MPEG-V can do and where to find it",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
export default class HelpCommand extends Command {
  override run(ctx: CommandContext) {
    return ctx.write(toolboxReply());
  }
}
