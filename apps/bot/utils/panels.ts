import { ButtonStyle, ChannelType } from "seyfert/lib/types/index.js";
import {
  type AudioVideoSettings,
  defaultAudioVideo,
  type PreferenceScope,
  resolveAudioVideo,
  videoSizes,
} from "../../web/utils/core/audioVideo.ts";
import { readsMessages } from "utils/intents.ts";
import {
  type GuildChannelSettings,
  resolveChannelSettings,
} from "../../web/utils/core/channelSettings.ts";
import type { MetricOptions } from "../../web/utils/core/metrics.ts";
import { siteUrl } from "utils/activity.ts";
import type { LookPreview } from "utils/lookPreview.ts";
import { cid } from "utils/customId.ts";
import {
  accentOf,
  button,
  channelSelect,
  type Choice,
  container,
  link,
  picture,
  type Reply,
  reply,
  type Row,
  row,
  section,
  select,
  separator,
  text,
} from "utils/ui.ts";

export type Tab = "user" | "guild" | "auto" | "stats";
export const isTab = (value: unknown): value is Tab =>
  ["user", "guild", "auto", "stats"].includes(value as string);

export interface Preset {
  name: string;
  hex: string;
  emoji: string;
}
/** Swatches offered before the custom picker. The emoji is only a rough preview. */
export const colorPresets: Preset[] = [
  { name: "Orange", hex: "#ff893a", emoji: "🟠" },
  { name: "Red", hex: "#ef4444", emoji: "🔴" },
  { name: "Yellow", hex: "#facc15", emoji: "🟡" },
  { name: "Green", hex: "#22c55e", emoji: "🟢" },
  { name: "Blue", hex: "#3b82f6", emoji: "🔵" },
  { name: "Purple", hex: "#a855f7", emoji: "🟣" },
  { name: "White", hex: "#ffffff", emoji: "⚪" },
  { name: "Black", hex: "#000000", emoji: "⚫" },
];
export const backgroundPresets: Preset[] = [
  { name: "Charcoal", hex: "#101313", emoji: "⚫" },
  { name: "Black", hex: "#000000", emoji: "⚫" },
  { name: "Navy", hex: "#0b1b3a", emoji: "🔵" },
  { name: "Forest", hex: "#10201a", emoji: "🟢" },
  { name: "Plum", hex: "#2a1033", emoji: "🟣" },
  { name: "Brown", hex: "#2b1a10", emoji: "🟤" },
  { name: "White", hex: "#ffffff", emoji: "⚪" },
];
const presetsFor = (key: "color" | "background") =>
  key === "color" ? colorPresets : backgroundPresets;

type Key = keyof AudioVideoSettings;
export const lookKeys = Object.keys(defaultAudioVideo) as Key[];
const names: Record<Key, string> = {
  visualization: "Style",
  color: "Colour",
  background: "Background",
  size: "Size",
  fps: "Frame rate",
  bitrate: "Audio",
};
const styles: Record<AudioVideoSettings["visualization"], string> = {
  wave: "A thin line that follows the sound",
  filled: "A solid wave",
  dots: "A wave drawn in chunky pixels",
  bars: "Frequency bars",
  classic: "The original: a filled wave with a line on top",
};
const title = (value: string) => value[0]!.toUpperCase() + value.slice(1);
/** How one setting's value reads to a person. */
export function showValue(key: Key, value: unknown): string {
  if (key === "color" || key === "background") {
    const preset = presetsFor(key).find((item) => item.hex === value);
    return preset ? `${preset.name} ${preset.hex}` : String(value);
  }
  if (key === "size") {
    const [width, height] = videoSizes[value as keyof typeof videoSizes];
    return `${title(String(value))} ${width}×${height}`;
  }
  if (key === "fps") return `${value} fps`;
  if (key === "bitrate") return `${value} kbps`;
  return title(String(value));
}
/** The choices for one setting. Colours add "custom"; every list ends with "inherit". */
export function lookChoices(key: Key): Choice[] {
  if (key === "visualization") {
    return Object.entries(styles).map(([value, description]) => ({
      label: title(value),
      value,
      description,
    }));
  }
  if (key === "color" || key === "background") {
    return [
      ...presetsFor(key).map((item) => ({
        label: item.name,
        value: item.hex,
        description: item.hex,
        emoji: item.emoji,
      })),
      {
        label: "Custom colour…",
        value: "custom",
        description: "Pick any colour or type a hex code",
      },
    ];
  }
  const values = key === "size"
    ? Object.keys(videoSizes)
    : key === "fps"
    ? [15, 24, 30]
    : [64, 128, 192, 256];
  return values.map((value) => ({
    label: showValue(key, value),
    value: String(value),
  }));
}
/** Turns a chosen option back into a stored value. `null` clears the setting. */
export function lookValue(key: Key, choice: string): string | number | null {
  if (choice === "inherit") return null;
  return key === "fps" || key === "bitrate" ? Number(choice) : choice;
}

/** The tab strip above every settings view. Server tabs only exist in a server. */
export function tabs(active: Tab, inGuild: boolean): Row {
  const tab = (id: Tab, label: string) =>
    button(
      label,
      cid("set", "tab", id),
      id === active ? ButtonStyle.Primary : ButtonStyle.Secondary,
      id === active,
    );
  return row(
    tab("user", "My look"),
    ...(inGuild
      ? [tab("guild", "Server look"), tab("auto", "Auto-convert")]
      : []),
    tab("stats", "Stats"),
  );
}
const closeRow = (...first: Parameters<typeof row>) =>
  row(...first, button("Close", cid("close")));

export interface LookView {
  scope: PreferenceScope;
  personal: Partial<AudioVideoSettings>;
  /** Undefined outside a server. */
  server?: Partial<AudioVideoSettings>;
  canManage: boolean;
  guildId?: string;
  note?: string;
  /** Second step of "Reset all": the button now asks to confirm. */
  confirmReset?: boolean;
  /** The look on show, drawn over a sample sound. */
  preview?: LookPreview;
}
/** The look a tab ends up with once defaults fill what was left alone. */
export function shownLook(
  view: Pick<LookView, "scope" | "personal" | "server">,
): AudioVideoSettings {
  const user = view.scope === "user";
  return {
    ...(user ? resolveAudioVideo(view.server) : defaultAudioVideo),
    ...((user ? view.personal : view.server) ?? {}),
  };
}
export function lookPanel(view: LookView): Reply {
  const user = view.scope === "user";
  const saved = (user ? view.personal : view.server) ?? {};
  const below = user ? resolveAudioVideo(view.server) : defaultAudioVideo;
  const effective = shownLook(view);
  const editable = user || view.canManage;
  const from = (key: Key) =>
    user && view.server?.[key] !== undefined
      ? "server default"
      : "built-in default";
  const picker = (key: Key) =>
    row(select(
      cid("set", "pick", view.scope, key),
      `${names[key]}: ${showValue(key, effective[key])}${
        saved[key] === undefined ? ` (${from(key)})` : ""
      }`,
      [
        ...lookChoices(key),
        {
          label: `Use the ${from(key)}`,
          value: "inherit",
          description: showValue(key, below[key]),
        },
      ],
      !editable,
    ));
  const page = siteUrl(
    "/settings",
    // Each tab links to the matching place on the website.
    user || !view.guildId
      ? { view: "you" }
      : { guild: view.guildId, tab: "look" },
  );
  const count = Object.keys(saved).length;
  return reply([
    tabs(view.scope, view.server !== undefined),
    container([
      text(
        `### ${user ? "Your" : "Server"} waveform look\n${
          user
            ? "Used whenever you turn audio into a video. Anything you leave alone follows the server, then the built-in look."
            : "The starting point for everyone in this server. Members can still choose their own look."
        }`,
      ),
      view.note && text(`-# ${view.note}`),
      !editable &&
      text("-# Changing server defaults needs the Manage Server permission."),
      view.preview &&
      picture(view.preview.filename, view.preview.description),
      separator(),
      ...(["visualization", "color", "background"] as const).map(picker),
      separator(),
      ...(["size", "fps", "bitrate"] as const).map(picker),
    ], accentOf(effective.color)),
    closeRow(
      button(
        view.confirmReset
          ? `Confirm: clear ${count} saved ${count === 1 ? "choice" : "choices"}`
          : "Reset all",
        cid("set", "reset", view.scope, view.confirmReset ? "yes" : "ask"),
        view.confirmReset ? ButtonStyle.Danger : ButtonStyle.Secondary,
        !editable || !count,
      ),
      ...(page ? [link("Website settings", page)] : []),
    ),
  ], { ephemeral: true, files: view.preview && [view.preview.file] });
}

const onOff = (value: boolean) => (value ? "On" : "Off");
/** Channel kinds where people can post audio. Threads follow their parent. */
export const autoChannelTypes = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
];
export interface AutoView {
  settings: GuildChannelSettings;
  /** The channel being looked at; a thread's parent stands in for the thread. */
  channelId: string;
  canManage: boolean;
  guildId: string;
  note?: string;
}
export function autoPanel(view: AutoView): Reply {
  const server = resolveChannelSettings(view.settings).autoConvert;
  const own = view.settings.channels[view.channelId]?.autoConvert;
  const here = resolveChannelSettings(view.settings, [view.channelId])
    .autoConvert;
  const overrides = Object.entries(view.settings.channels).filter(([, value]) =>
    value.autoConvert !== undefined
  );
  const locked = !view.canManage;
  const state = (label: string, value: "default" | "on" | "off") => {
    const active = value === "default"
      ? own === undefined
      : own === (value === "on");
    return button(
      label,
      cid("auto", "set", view.channelId, value),
      active ? ButtonStyle.Primary : ButtonStyle.Secondary,
      locked || active,
    );
  };
  const page = siteUrl("/settings", { guild: view.guildId });
  return reply([
    tabs("auto", true),
    container([
      text(
        "### Automatic conversion\nWhen someone posts an audio file, MPEG-V replies with a waveform video. Turn that off wherever it gets in the way. `/generate video` and the message menu always work.",
      ),
      view.note && text(`-# ${view.note}`),
      // Discord has not let this bot see posted files, except where it is named.
      !readsMessages() &&
      text(
        "-# For now this only happens when the message mentions MPEG-V. Discord has not yet granted the bot access to posted files.",
      ),
      locked &&
      text("-# Changing this needs the Manage Server permission."),
      separator(),
      section(
        `**Server default**\n${onOff(server)} in every channel without its own setting`,
        button(
          server ? "Turn off" : "Turn on",
          cid("auto", "server", server ? "off" : "on"),
          server ? ButtonStyle.Secondary : ButtonStyle.Success,
          locked,
        ),
      ),
      separator(),
      text(
        `**Channel** <#${view.channelId}>\n${onOff(here)}${
          own === undefined ? ", following the server default" : ""
        }`,
      ),
      row(
        channelSelect(cid("auto", "chan"), "Choose a channel", {
          selected: view.channelId,
          types: autoChannelTypes,
        }),
      ),
      row(
        state("Server default", "default"),
        state("On", "on"),
        state("Off", "off"),
      ),
      // Channel names are only listed for people who can manage the server.
      view.canManage && overrides.length > 0 && text(
        `**Channels with their own setting**\n${
          overrides.slice(0, 20).map(([id, value]) =>
            `<#${id}> ${onOff(value.autoConvert!)}`
          ).join(" · ")
        }${overrides.length > 20 ? ` and ${overrides.length - 20} more` : ""}`,
      ),
    ]),
    closeRow(...(page ? [link("Website settings", page)] : [])),
  ], { ephemeral: true });
}

export interface StatsOptionsView {
  personal: MetricOptions;
  /** Undefined outside a server or when the server's choices could not be read. */
  server?: MetricOptions;
  canManage: boolean;
  inGuild: boolean;
  note?: string;
}
export function statsOptionsPanel(view: StatsOptionsView): Reply {
  const toggle = (
    scope: "user" | "guild",
    field: keyof MetricOptions,
    value: boolean,
    locked: boolean,
  ) =>
    button(
      onOff(value),
      cid("stats", "opt", scope, field, value ? "0" : "1"),
      value ? ButtonStyle.Success : ButtonStyle.Secondary,
      locked,
    );
  const group = (
    scope: "user" | "guild",
    options: MetricOptions,
    locked: boolean,
  ) => [
    section(
      `**Share ${scope === "user" ? "my" : "the server's"} totals**\nAnyone with the link can see the totals while this is on.`,
      toggle(scope, "public", options.public, locked),
    ),
    ...(scope === "user"
      ? [
        section(
          "**Count tools I run on my own device**\nThe website toolbox and the Activity work on your device. While this is on, each run is counted: the tool, the kind of file, sizes and timings. Never names or content. On unless you turn it off.",
          toggle(scope, "deviceTools", options.deviceTools, locked),
        ),
      ]
      : []),
  ];
  const privacy = siteUrl("/privacy");
  return reply([
    tabs("stats", view.inGuild),
    container([
      text(
        "### Usage stats\nEverything the bot and its servers do for you is counted: conversions, file tools, song lookups, files sent to chat and time in shared rooms. Choose who can see the totals. `/stats me` and `/stats server` show the numbers.",
      ),
      view.note && text(`-# ${view.note}`),
      separator(),
      ...group("user", view.personal, false),
      ...(view.server
        ? [
          separator(),
          ...group("guild", view.server, !view.canManage),
          !view.canManage &&
          text("-# Server choices need the Manage Server permission."),
        ]
        : []),
    ]),
    closeRow(...(privacy ? [link("Privacy policy", privacy)] : [])),
  ], { ephemeral: true });
}
