import {
  ContextMenuCommand,
  Declare,
  type MenuCommandContext,
  type UserCommandInteraction,
} from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { statsOptions } from "utils/stats.ts";
import { statsReply, statsTitle } from "utils/statsView.ts";
import { failureText, notice, plain, send } from "utils/ui.ts";

@Declare({
  name: "MPEG-V stats",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.User,
})
export default class UserStats extends ContextMenuCommand {
  override async run(ctx: MenuCommandContext<UserCommandInteraction>) {
    const target = ctx.target, mine = target.id === ctx.author.id;
    if (target.bot) return ctx.write(notice("Bots have no usage stats."));
    await ctx.deferReply(true);
    try {
      // Other people's numbers are shown only after they chose to share them.
      if (!mine && !(await statsOptions("user", target.id)).public) {
        return await send(
          ctx,
          notice(
            `**${plain(target.username)}** has not shared their stats.`,
            { hint: "People share theirs with /stats options." },
          ),
        );
      }
      return await send(
        ctx,
        await statsReply({
          scope: "user",
          id: target.id,
          owner: mine ? "me" : "other",
          title: statsTitle(mine ? "me" : "other", target.username),
          viewerId: ctx.author.id,
        }),
      );
    } catch (error) {
      return send(
        ctx,
        notice(
          failureText(error, "Usage stats are unavailable. Try again later."),
          { tone: "error" },
        ),
      );
    }
  }
}
