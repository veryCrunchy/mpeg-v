import {
  Command,
  type CommandContext,
  createBooleanOption,
  createStringOption,
  createUserOption,
  Declare,
  IgnoreCommand,
  Options,
} from "seyfert";
import { SHARE_NOTE_LENGTH } from "../../../web/utils/core/share.ts";
import { keepChoices, keepOptions, runRequest } from "utils/share.ts";
import { notice } from "utils/ui.ts";

const options = {
  note: createStringOption({
    description: "What you are asking for",
    max_length: SHARE_NOTE_LENGTH,
  }),
  from: createUserOption({
    description: "The one person who may upload (default: anyone with the link)",
  }),
  anyone: createBooleanOption({
    description: "Let anyone here download the file (default: only you)",
  }),
  ...keepOptions,
};
@Declare({
  name: "request",
  description: "Ask someone for a file that is too large to attach in Discord",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
export default class RequestFile extends Command {
  override async run(ctx: CommandContext<typeof options>) {
    const from = ctx.options.from;
    // Said privately, before anything public is posted.
    if (from?.bot) return ctx.write(notice("A bot cannot upload a file."));
    return runRequest(ctx, {
      ...keepChoices(ctx.options),
      note: ctx.options.note,
      from,
      anyone: ctx.options.anyone,
    });
  }
}
