import {
  Command,
  type CommandContext,
  createBooleanOption,
  createStringOption,
  Declare,
  IgnoreCommand,
  Options,
  SubCommand,
} from "seyfert";
import { settingsOwner } from "utils/preferences.ts";
import { statsMessage, statsOptions, statsRequest } from "utils/stats.ts";
import { siteUrl } from "utils/activity.ts";
import type { MetricOptions } from "../../../web/utils/core/metrics.ts";

const scope = createStringOption({
  description: "Your own stats or this server's (default: me)",
  choices: [{ name: "me", value: "user" }, { name: "server", value: "guild" }],
});
const note = (options: MetricOptions, server: boolean) =>
  `-# ${
    options.recording
      ? "Recording is on."
      : "Recording is off, so new jobs are not counted."
  } ${
    options.public
      ? "Anyone with the link can see these totals."
      : server
      ? "Only people who can manage this server can see these."
      : "Only you can see these."
  } Change this with \`/stats options\`.`;
const failure = (error: unknown) => ({
  content: error instanceof Error && !/fetch|http|network/i.test(error.message)
    ? error.message
    : "Usage stats are unavailable. Try again later.",
  allowed_mentions: { parse: [] as never[] },
});
const manages = (ctx: CommandContext) => {
  const permissions = ctx.member?.permissions;
  return Boolean(
    permissions && typeof permissions !== "function" &&
      permissions.has(["ManageGuild"]),
  );
};

export async function runStats(ctx: CommandContext, target: "user" | "guild") {
  await ctx.deferReply(true);
  try {
    if (target === "guild") {
      if (!ctx.guildId) throw new Error("Use server stats inside a server.");
      // Members may view a server's stats only after a manager makes them public.
      if (
        !manages(ctx) && !(await statsOptions("guild", ctx.guildId)).public
      ) {
        throw new Error(
          "This server's stats are private. Someone with Manage Server can view or share them.",
        );
      }
    }
    const id = target === "guild" ? ctx.guildId! : ctx.author.id;
    const view = await statsRequest(target, id);
    const page = siteUrl("/stats", target === "guild" ? { guild: id } : {});
    return await ctx.editOrReply({
      content: `${
        statsMessage(
          target === "guild" ? "This server's MPEG-V usage" : "Your MPEG-V usage",
          view.summary,
        )
      }\n${note(view.options, target === "guild")}${
        page ? `\n[Open the stats page](${page})` : ""
      }`,
      allowed_mentions: { parse: [] },
    });
  } catch (error) {
    return ctx.editOrReply(failure(error));
  }
}
export async function runStatsOptions(ctx: CommandContext) {
  await ctx.deferReply(true);
  try {
    const input = ctx.options as {
      scope?: "user" | "guild";
      public?: boolean;
      recording?: boolean;
    };
    const target = input.scope ?? "user";
    const changes: Partial<MetricOptions> = {};
    if (input.public !== undefined) changes.public = input.public;
    if (input.recording !== undefined) changes.recording = input.recording;
    const writing = Object.keys(changes).length > 0;
    // Server choices need Manage Server; personal ones belong to the caller.
    const id = settingsOwner(ctx, target, writing);
    const options = await statsOptions(target, id, writing ? changes : undefined);
    return await ctx.editOrReply({
      content: `**${target === "guild" ? "Server" : "Your"} stats options${
        writing ? " updated" : ""
      }**\nRecording: ${options.recording ? "On" : "Off"}\nVisibility: ${
        options.public ? "Public (anyone with the link)" : "Private"
      }\n\nTurning recording off stops new jobs from being counted. It does not remove earlier records; see the privacy policy for how to have those deleted.`,
      allowed_mentions: { parse: [] },
    });
  } catch (error) {
    return ctx.editOrReply(failure(error));
  }
}

@Declare({
  name: "me",
  description: "See how you have used MPEG-V",
  ignore: IgnoreCommand.Message,
})
class MyStats extends SubCommand {
  override run(ctx: CommandContext) {
    return runStats(ctx, "user");
  }
}
@Declare({
  name: "server",
  description: "See how this server has used MPEG-V",
  ignore: IgnoreCommand.Message,
})
class ServerStats extends SubCommand {
  override run(ctx: CommandContext) {
    return runStats(ctx, "guild");
  }
}
@Declare({
  name: "options",
  description: "Choose whether usage is recorded and who can see the stats",
  ignore: IgnoreCommand.Message,
})
@Options({
  scope,
  recording: createBooleanOption({
    description: "Record new jobs for these stats",
  }),
  public: createBooleanOption({
    description: "Let anyone with the link see the totals",
  }),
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
