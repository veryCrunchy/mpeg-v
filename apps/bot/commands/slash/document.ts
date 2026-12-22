import {
  Command,
  type CommandContext,
  createStringOption,
  Declare,
  IgnoreCommand,
  Options,
} from "seyfert";
import { ROOM_NAME_LENGTH } from "../../../web/utils/core/messageRoom.ts";
import { startRoom } from "utils/rooms.ts";

const options = {
  name: createStringOption({
    description: "What to call it",
    max_length: ROOM_NAME_LENGTH,
  }),
};
@Declare({
  name: "document",
  description: "Start a document that others in this chat can write in",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
export default class Document extends Command {
  override run(ctx: CommandContext<typeof options>) {
    return startRoom(ctx, "doc", ctx.options.name);
  }
}
