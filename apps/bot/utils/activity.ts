import {
  ActionRow,
  Button,
  type CommandContext,
  type EntryPointContext,
} from "seyfert";
import {
  ButtonStyle,
  InteractionResponseType,
  MessageFlags,
} from "seyfert/lib/types/index.js";
/** A page on the public website, or undefined unless a safe HTTPS origin is configured. */
export function siteUrl(
  path: string,
  query: Record<string, string> = {},
  value = Deno.env.get("WEB_PUBLIC_URL"),
) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      return undefined;
    }
    const page = new URL(path, url);
    for (const [key, item] of Object.entries(query)) {
      page.searchParams.set(key, item);
    }
    return page.href;
  } catch {
    return undefined;
  }
}
export function workspaceUrl(value = Deno.env.get("WEB_PUBLIC_URL")) {
  return siteUrl("/workspace", {}, value);
}
export function toolboxReply(
  activity = Deno.env.get("DISCORD_ACTIVITY_ENABLED") === "true",
) {
  const url = workspaceUrl();
  return {
    content:
      "**MPEG-V file tools**\nUse `/file image`, `/file audio`, `/file video`, `/file pdf`, `/file archive`, `/file text`, `/file checksum` or `/file info`. Stop a job with `/file cancel`.\n\nUse `/settings audio-video` to save visualization, color, size and audio defaults for yourself or your server. `/settings reset` restores inherited defaults. `/settings auto-convert` turns automatic audio conversion on or off for a server or one channel, and `/stats` shows your usage.\n\nBot tools process Discord attachments on the server and return private replies unless you choose `public:true`. The browser toolbox and Activity process files on your device, including PDF-to-image conversion.\n\n" +
      (activity
        ? "Use `/activity` or the App Launcher to open the file workspace inside Discord."
        : "The Activity is not connected to this Discord application yet."),
    flags: MessageFlags.Ephemeral,
    allowed_mentions: { parse: [] as never[] },
    components: url
      ? [
        new ActionRow<Button>().addComponents(
          new Button().setStyle(ButtonStyle.Link).setLabel(
            "Open browser toolbox",
          ).setURL(url),
        ),
      ]
      : [],
  };
}
export async function launchWorkspace(ctx: CommandContext | EntryPointContext) {
  if (Deno.env.get("DISCORD_ACTIVITY_ENABLED") !== "true") {
    return ctx.write(toolboxReply());
  }
  try {
    // Launch must be the initial response. Do not defer before this callback.
    return await ctx.interaction.reply({
      type: InteractionResponseType.LaunchActivity,
    });
  } catch (error) {
    // Discord refuses the launch while Activities are switched off for the
    // application. The interaction is still unanswered, so answer it with the
    // toolbox instead of letting it time out.
    console.error("Activity launch failed:", error);
    return ctx.client.interactions.reply(
      ctx.interaction.id,
      ctx.interaction.token,
      {
        type: InteractionResponseType.ChannelMessageWithSource,
        data: toolboxReply(false),
      },
    );
  }
}
