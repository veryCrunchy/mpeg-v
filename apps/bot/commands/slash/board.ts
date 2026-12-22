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
  name: "board",
  description: "Start a whiteboard that others in this chat can join",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options(options)
export default class Board extends Command {
  override run(ctx: CommandContext<typeof options>) {
    return startRoom(ctx, "board", ctx.options.name);
  }
}
