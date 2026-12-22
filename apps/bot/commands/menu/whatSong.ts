import {
  ContextMenuCommand,
  Declare,
  type MenuCommandContext,
  type MessageCommandInteraction,
} from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { recogniseReply, songFile } from "utils/recognise.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import { notice } from "utils/ui.ts";

@Declare({
  name: "What song is this?",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.Message,
})
export default class WhatSong extends ContextMenuCommand {
  override async run(ctx: MenuCommandContext<MessageCommandInteraction>) {
    // The bot's own results carry their video or audio as an attachment too.
    const file = songFile(ctx.target.attachments);
    if (!file) {
      return ctx.write(
        notice("This message has no audio or video to listen to."),
      );
    }
    // The answer goes under the message that has the song.
    const place = placement(ctx, { target: ctx.target });
    await begin(ctx, place);
    return deliver(
      ctx,
      place,
      await recogniseReply(
        ctx,
        file,
        "menu",
        place.ephemeral,
        place.replyTo ? undefined : ctx.target.url,
      ),
    );
  }
}
