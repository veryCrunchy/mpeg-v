import { Command, type CommandContext, Declare, IgnoreCommand } from "seyfert";
import { notice } from "utils/ui.ts";

@Declare({
  name: "ping",
  description: "Show latency with Discord",
  ignore: IgnoreCommand.Message,
})
export default class PingCommand extends Command {
  override async run(ctx: CommandContext) {
    // Average latency between existing connections
    await ctx.write(
      notice(`Latency to Discord: \`${ctx.client.latency}\` ms`, {
        hint: Deno.env.get("HOSTNAME"),
      }),
    );
  }
}
