import {
  Command,
  type CommandContext,
  createBooleanOption,
  Declare,
  IgnoreCommand,
  Options,
  SubCommand,
} from "seyfert";
import { panel, type PanelContext } from "utils/panelActions.ts";
import {
  begin,
  deliver,
  type DeliverContext,
  type PlaceContext,
  placement,
} from "utils/posting.ts";
import { manages } from "utils/preferences.ts";
import { statsOptions } from "utils/stats.ts";
import { statsReply, statsTitle } from "utils/statsView.ts";
import { failureText, notice, type Reply, send } from "utils/ui.ts";

interface StatsContext extends PanelContext {
  interaction?: PanelContext["interaction"] & { replied?: boolean };
  deferReply(ephemeral?: boolean): unknown;
  editOrReply(body: Reply): unknown;
}
type ShownContext = StatsContext & PlaceContext & DeliverContext & {
  author: { username?: string; globalName?: string | null };
  options?: { private?: boolean };
};
const visibility = {
  private: createBooleanOption({
    description: "Show the stats only to you (default: everyone here sees them)",
  }),
};
const failure = (error: unknown) =>
  notice(failureText(error, "Usage stats are unavailable. Try again later."), {
    tone: "error",
  });

export async function runStats(ctx: ShownContext, target: "user" | "guild") {
  const place = placement(ctx, { private: ctx.options?.private === true });
  await begin(ctx, place);
  try {
    let shared = !place.ephemeral;
    if (target === "guild") {
      if (!ctx.guildId) throw new Error("Use server stats inside a server.");
      const open = (await statsOptions("guild", ctx.guildId)).public;
      // Members may view a server's stats only after a manager makes them public.
      if (!manages(ctx) && !open) {
        throw new Error(
          "This server's stats are private. Someone with Manage Server can view or share them.",
        );
      }
      // A server that keeps its stats to its managers does not get them posted.
      shared &&= open;
    }
    // In a channel a person's card names them instead of saying "Your".
    const owner = target === "guild" ? "server" : shared ? "other" : "me";
    return await deliver(
      ctx,
      place,
      await statsReply({
        scope: target,
        id: target === "guild" ? ctx.guildId! : ctx.author.id,
        owner,
        title: statsTitle(owner, ctx.author.globalName || ctx.author.username),
        viewerId: ctx.author.id,
        shared,
      }),
    );
  } catch (error) {
    // Told to the person who asked, never to the channel.
    return deliver(ctx, place, failure(error));
  }
}
export async function runStatsOptions(ctx: StatsContext) {
  await ctx.deferReply(true);
  return send(ctx, await panel(ctx, "stats"));
}

@Declare({
  name: "me",
  description: "See how you have used MPEG-V",
  ignore: IgnoreCommand.Message,
})
@Options(visibility)
class MyStats extends SubCommand {
  override run(ctx: CommandContext<typeof visibility>) {
    return runStats(ctx, "user");
  }
}
@Declare({
  name: "server",
  description: "See how this server has used MPEG-V",
  ignore: IgnoreCommand.Message,
})
@Options(visibility)
class ServerStats extends SubCommand {
  override run(ctx: CommandContext<typeof visibility>) {
    return runStats(ctx, "guild");
  }
}
@Declare({
  name: "options",
  description: "Choose who can see your stats and this server's",
  ignore: IgnoreCommand.Message,
})
class StatsOptions extends SubCommand {
  override run(ctx: CommandContext) {
    return runStatsOptions(ctx);
  }
}

@Declare({
  name: "stats",
  description: "Usage statistics for you or this server",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options([MyStats, ServerStats, StatsOptions])
export default class Stats extends Command {}
