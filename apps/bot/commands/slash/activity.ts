import {
  Command,
  type CommandContext,
  createBooleanOption,
  Declare,
  IgnoreCommand,
  Options,
} from "seyfert";
import {
  activityEnabled,
  launchWorkspace,
  toolboxReply,
} from "utils/activity.ts";
import { inviteReply } from "utils/rooms.ts";

const options = {
  invite: createBooleanOption({
    description: "Post a Join button here so others can open it with you",
  }),
};
@Declare({
  name: "activity",
  description: "Open the file workspace inside Discord",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
export default class ActivityCommand extends Command {
  override run(ctx: CommandContext<typeof options>) {
    if (ctx.options.invite !== true) return launchWorkspace(ctx);
    // One response per command: the card is it, and its button launches.
    return ctx.write(
      activityEnabled() ? inviteReply(ctx) : toolboxReply(false),
    );
  }
}
