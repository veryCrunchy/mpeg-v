import {
  ContextMenuCommand,
  Declare,
  type MenuCommandContext,
  type MessageCommandInteraction,
} from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { fileJob, jobFailure } from "utils/fileJobs.ts";
import { infoReply } from "utils/menus.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import { notice } from "utils/ui.ts";

@Declare({
  name: "File info",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.Message,
})
export default class FileInfo extends ContextMenuCommand {
  override async run(ctx: MenuCommandContext<MessageCommandInteraction>) {
    const files = ctx.target.attachments.slice(0, 5);
    if (!files.length) {
      return ctx.write(notice("This message has no files to look at."));
    }
    // The answer goes under the message that has the files.
    const place = placement(ctx, { target: ctx.target });
    await begin(ctx, place);
    try {
      const result = await fileJob(ctx, "checksum", {}, files, "menu");
      return await deliver(
        ctx,
        place,
        infoReply(
          files,
          new TextDecoder().decode(result.bytes),
          ctx.author.id,
          place.ephemeral,
        ),
      );
    } catch (error) {
      return deliver(ctx, place, jobFailure(error));
    }
  }
}
