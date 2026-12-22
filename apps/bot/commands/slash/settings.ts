import {
  Command,
  type CommandContext,
  Declare,
  IgnoreCommand,
  Options,
  SubCommand,
} from "seyfert";
import { panel, type PanelContext } from "utils/panelActions.ts";
import type { Tab } from "utils/panels.ts";
import { type Reply, send } from "utils/ui.ts";

interface SettingsContext extends PanelContext {
  interaction?: PanelContext["interaction"] & { replied?: boolean };
  deferReply(ephemeral?: boolean): unknown;
  editOrReply(body: Reply): unknown;
}
/** Opens the settings panel. Everything after this happens through its controls. */
export async function runSettings(ctx: SettingsContext, tab: Tab = "user") {
  await ctx.deferReply(true);
  return send(ctx, await panel(ctx, tab));
}
/** Each subcommand opens the same panel on a different tab. */
function opens(name: string, description: string, tab: Tab) {
  @Declare({ name, description, ignore: IgnoreCommand.Message })
  class OpenSettings extends SubCommand {
    override run(ctx: CommandContext) {
      return runSettings(ctx, tab);
    }
  }
  return OpenSettings;
}

@Declare({
  name: "settings",
  description: "Your waveform look, server defaults and automatic conversion",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options([
  opens("look", "Choose how your waveform videos look", "user"),
  opens("server", "Set the look this server starts from", "guild"),
  opens(
    "auto-convert",
    "Choose where posted audio is converted automatically",
    "auto",
  ),
])
export default class Settings extends Command {}
