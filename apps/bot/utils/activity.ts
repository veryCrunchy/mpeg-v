import {
  type APIMessageActionRowComponent,
  ButtonStyle,
  ComponentType,
  InteractionResponseType,
  type RESTAPICollapsibleComponent,
} from "seyfert/lib/types/index.js";
import { cid } from "utils/customId.ts";
import { flag } from "utils/flags.ts";
import { reportError } from "utils/errors.ts";
import {
  button,
  container,
  link,
  type Reply,
  reply,
  row,
  text,
} from "utils/ui.ts";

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
/** The browser toolbox, which lives on the site's home page. */
export function workspaceUrl(value = Deno.env.get("WEB_PUBLIC_URL")) {
  return siteUrl("/", {}, value);
}
export const activityEnabled = () => flag("DISCORD_ACTIVITY_ENABLED", false);
/**
 * Collapsible sections, overflow menus and colour pickers reached Discord in
 * December 2026. Set DISCORD_LATEST_COMPONENTS=false to fall back to components
 * every client version understands.
 */
export const latestComponents = () =>
  flag("DISCORD_LATEST_COMPONENTS", true);

const topics: [label: string, description: string, body: string][] = [
  [
    "On a message",
    "Right-click or long-press a message, then Apps",
    "**Open in MPEG-V** opens what the message is about: its files, the files of the message it replies to or forwards, a file link in its text, the text itself, or the board, document, request or stats behind one of MPEG-V's own messages.\n**Generate Video** turns its audio into a waveform video.\n**Convert audio** changes the format or pulls the audio out of a video.\n**What song is this?** names the music in its audio or video.\n**File info** shows size, type and SHA-256.\nResults are posted as a reply to the message.",
  ],
  [
    "File commands",
    "Work on files you attach to the command",
    "`/file image` `/file audio` `/file video` `/file pdf` `/file archive` `/file text` `/file checksum` `/file info`\n`/generate video` makes a waveform video from audio. `/recognise` names a song.\nResults are posted for everyone unless you add `private:true`. `/file cancel` stops a running job.",
  ],
  [
    "Together",
    "Boards, documents and large files",
    "`/board` and `/document` start a whiteboard or a document with a Join button. It is saved into that message while people work.\n`/activity invite:true` posts a Join button for the workspace.\n`/share` sends a file that is too large to attach. `/request` asks someone for one, and they need no account.",
  ],
  [
    "Settings and stats",
    "Your look, server defaults and automatic conversion",
    "`/settings look` opens a panel for your waveform look. Its tabs cover this server's defaults and the channels where audio is converted automatically.\n`/stats me` and `/stats server` show usage. `/stats options` chooses who can see the totals.",
  ],
  [
    "Where files are processed",
    "Server for bot tools, your device for the workspace",
    "Bot tools download the attachment to the MPEG-V server, convert it and send the result back. Nothing is kept afterwards.\nThe workspace and the browser toolbox convert on your device.",
  ],
];

/** The help card, also shown when the Activity cannot be launched. */
export function toolboxReply(activity = activityEnabled()): Reply {
  const url = workspaceUrl();
  const buttons: APIMessageActionRowComponent[] = [
    ...(activity
      ? [button("Open workspace", cid("launch"), ButtonStyle.Primary)]
      : []),
    button("Settings", cid("set", "open", "user")),
    ...(url ? [link("Browser toolbox", url)] : []),
  ];
  const collapsible: RESTAPICollapsibleComponent = {
    type: ComponentType.Collapsible,
    items: topics.map(([label, description, body], index) => ({
      label,
      description,
      expanded: index === 0,
      components: [text(body)],
    })),
  };
  return reply([
    container([
      text(
        `### MPEG-V file tools\nConvert images, audio, video, PDFs, archives and text without leaving Discord.${
          activity
            ? ""
            : "\n-# The workspace is not connected to this Discord application yet."
        }`,
      ),
      ...(latestComponents()
        ? [collapsible]
        : topics.map(([label, , body]) => text(`**${label}**\n${body}`))),
      row(...buttons),
    ]),
  ], { ephemeral: true });
}

interface Launchable {
  write(body: Reply): unknown;
  client: {
    interactions: {
      reply(id: string, token: string, body: unknown): Promise<unknown>;
    };
  };
  interaction: {
    id: string;
    token: string;
    replied?: boolean;
    reply(body: { type: InteractionResponseType.LaunchActivity }): unknown;
  };
}
/**
 * Launches the Activity as the initial response. Returns false after falling
 * back to `fallback` because Activities are off or Discord refused the launch.
 */
export async function launchActivity(
  ctx: Launchable,
  fallback: () => Reply = () => toolboxReply(false),
): Promise<boolean> {
  if (!activityEnabled()) {
    await ctx.write(fallback());
    return false;
  }
  try {
    // Launch must be the initial response. Do not defer before this callback.
    await ctx.interaction.reply({
      type: InteractionResponseType.LaunchActivity,
    });
    return true;
  } catch (error) {
    // Discord refuses the launch while Activities are switched off for the
    // application. The interaction is still unanswered, so answer it with the
    // toolbox instead of letting it time out.
    console.error("Activity launch failed:", error);
    reportError("Activity launch", error);
    await ctx.client.interactions.reply(
      ctx.interaction.id,
      ctx.interaction.token,
      {
        type: InteractionResponseType.ChannelMessageWithSource,
        data: fallback(),
      },
    );
    // Sent around the interaction object, which would otherwise look unanswered.
    ctx.interaction.replied = true;
    return false;
  }
}
export const launchWorkspace = (ctx: Launchable) => launchActivity(ctx);
