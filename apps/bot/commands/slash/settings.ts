import {
  Command,
  type CommandContext,
  createChannelOption,
  createStringOption,
  Declare,
  IgnoreCommand,
  Options,
  SubCommand,
} from "seyfert";
import {
  audioVideoOptions,
  audioVideoOverrides,
  preferenceRequest,
  settingsOwner,
} from "utils/preferences.ts";
import {
  type PreferenceScope,
  resolveAudioVideo,
} from "../../../web/utils/core/audioVideo.ts";
import { resolveChannelSettings } from "../../../web/utils/core/channelSettings.ts";
import { channelSettingsRequest } from "utils/channelSettings.ts";
import { siteUrl } from "utils/activity.ts";
import { ChannelType } from "seyfert/lib/types/index.js";

const scope = createStringOption({
  description: "Personal preferences or this server's defaults (default: me)",
  choices: [{ name: "me", value: "user" }, { name: "server", value: "guild" }],
});
type Input = Record<string, unknown> & {
  scope?: PreferenceScope;
  setting?: string;
};
function summary(values: Record<string, unknown>) {
  return Object.entries(values).map(([key, value]) => `${key}: ${value}`).join(
    "\n",
  ) || "No overrides saved. Inherited defaults apply.";
}
export async function runSettings(
  ctx: CommandContext,
  action: "show" | "save" | "reset",
) {
  await ctx.deferReply(true);
  try {
    const input = ctx.options as Input, target = input.scope ?? "user";
    const id = settingsOwner(ctx, target, action !== "show");
    const current = await preferenceRequest(target, id);
    let record = current;
    if (action === "save") {
      const changes = audioVideoOverrides(input);
      if (!Object.keys(changes).length) {
        throw new Error("Choose at least one setting to save.");
      }
      record = await preferenceRequest(target, id, "PATCH", {
        revision: current.revision,
        changes,
      });
    } else if (action === "reset") {
      record = await preferenceRequest(
        target,
        id,
        input.setting && input.setting !== "all" ? "PATCH" : "DELETE",
        {
          revision: current.revision,
          changes: input.setting && input.setting !== "all"
            ? { [input.setting]: null }
            : undefined,
        },
      );
    }
    const server = ctx.guildId
      ? (target === "guild"
        ? record
        : await preferenceRequest("guild", ctx.guildId))
      : undefined;
    const personal = target === "user"
      ? record
      : await preferenceRequest("user", ctx.author.id);
    const effective = resolveAudioVideo(server?.values, personal.values);
    return await ctx.editOrReply({
      content: `**${
        target === "user" ? "Your" : "Server"
      } audio-to-video defaults${action === "show" ? "" : " updated"}**\n${
        summary(record.values)
      }\n\n**Your next conversion in this context**\n${
        summary(effective as unknown as Record<string, unknown>)
      }\n\nOne-time options override your preferences, which override server defaults. Reset a setting to inherit it.`,
      allowed_mentions: { parse: [] },
    });
  } catch (error) {
    return ctx.editOrReply({
      content:
        error instanceof Error && !/fetch|http|network/i.test(error.message)
          ? error.message
          : "Settings could not be loaded or saved. Try again later.",
      allowed_mentions: { parse: [] },
    });
  }
}
@Declare({
  name: "show",
  description: "View saved and effective audio-to-video settings",
  ignore: IgnoreCommand.Message,
})
@Options({ scope })
class ShowSettings extends SubCommand {
  override run(ctx: CommandContext) {
    return runSettings(ctx, "show");
  }
}
@Declare({
  name: "audio-video",
  description: "Save personal or server audio-to-video defaults",
  ignore: IgnoreCommand.Message,
})
@Options({ scope, ...audioVideoOptions })
class SaveSettings extends SubCommand {
  override run(ctx: CommandContext) {
    return runSettings(ctx, "save");
  }
}
@Declare({
  name: "reset",
  description: "Remove saved overrides and inherit defaults",
  ignore: IgnoreCommand.Message,
})
@Options({
  scope,
  setting: createStringOption({
    description: "Setting to reset (default: all)",
    choices: ["all", ...Object.keys(audioVideoOptions)].map((value) => ({
      name: value,
      value,
    })),
  }),
})
class ResetSettings extends SubCommand {
  override run(ctx: CommandContext) {
    return runSettings(ctx, "reset");
  }
}
const autoConvertOptions = {
  state: createStringOption({
    description: "Turn it on or off, or go back to the default. Leave empty to view.",
    choices: [
      { name: "on", value: "on" },
      { name: "off", value: "off" },
      { name: "default", value: "default" },
    ],
  }),
  channel: createChannelOption({
    description: "Channel to change. Leave empty to change the whole server.",
    channel_types: [
      ChannelType.GuildText,
      ChannelType.GuildAnnouncement,
      ChannelType.GuildVoice,
      ChannelType.GuildStageVoice,
      ChannelType.GuildForum,
      ChannelType.GuildMedia,
    ],
  }),
};
const onOff = (value: boolean) => (value ? "On" : "Off");
export async function runAutoConvert(ctx: CommandContext) {
  await ctx.deferReply(true);
  try {
    const input = ctx.options as { state?: string; channel?: { id: string } };
    if (!ctx.guildId) {
      throw new Error("Use automatic conversion settings inside a server.");
    }
    const permissions = ctx.member?.permissions;
    const canManage = Boolean(
      permissions && typeof permissions !== "function" &&
        permissions.has(["ManageGuild"]),
    );
    let settings;
    if (input.state) {
      settingsOwner(ctx, "guild", true);
      const patch = {
        autoConvert: input.state === "default" ? null : input.state === "on",
      };
      settings = await channelSettingsRequest(
        ctx.guildId,
        input.channel
          ? { channels: { [input.channel.id]: patch } }
          : { server: patch },
      );
    } else settings = await channelSettingsRequest(ctx.guildId);
    // A thread follows its parent channel.
    const here = ctx.interaction?.channel as
      | { parentId?: string | null; isThread?: () => boolean }
      | undefined;
    const ids = [
      ctx.channelId,
      here?.isThread?.() ? here.parentId : undefined,
    ];
    const overrides = Object.entries(settings.channels).filter(([, value]) =>
      value.autoConvert !== undefined
    );
    const page = siteUrl("/settings", { guild: ctx.guildId });
    return await ctx.editOrReply({
      content: [
        `**Automatic audio conversion${input.state ? " updated" : ""}**`,
        `Server default: ${
          onOff(resolveChannelSettings(settings).autoConvert)
        }`,
        `This channel: ${
          onOff(resolveChannelSettings(settings, ids).autoConvert)
        }`,
        // Channel names are only listed for people who can manage the server.
        canManage && overrides.length
          ? `Channel overrides: ${
            overrides.slice(0, 20).map(([id, value]) =>
              `<#${id}> ${onOff(value.autoConvert!)}`
            ).join(", ")
          }${overrides.length > 20 ? ` and ${overrides.length - 20} more` : ""}`
          : "",
        "",
        "When it is off, audio files are left alone. `/generate video` and the Generate Video message menu still work.",
        canManage
          ? `Change it with \`/settings auto-convert state:off channel:#channel\`${
            page ? ` or on the [settings page](${page})` : ""
          }.`
          : "Changing this needs the Manage Server permission.",
      ].filter((line, index) => line || index === 4).join("\n"),
      allowed_mentions: { parse: [] },
    });
  } catch (error) {
    return ctx.editOrReply({
      content:
        error instanceof Error && !/fetch|http|network/i.test(error.message)
          ? error.message
          : "Settings could not be loaded or saved. Try again later.",
      allowed_mentions: { parse: [] },
    });
  }
}
@Declare({
  name: "auto-convert",
  description: "Turn automatic audio conversion on or off for a server or channel",
  ignore: IgnoreCommand.Message,
})
@Options(autoConvertOptions)
class AutoConvertSettings extends SubCommand {
  override run(ctx: CommandContext) {
    return runAutoConvert(ctx);
  }
}

@Declare({
  name: "settings",
  description: "Personal and server file-tool preferences",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  ignore: IgnoreCommand.Message,
})
@Options([ShowSettings, SaveSettings, ResetSettings, AutoConvertSettings])
export default class Settings extends Command {}
