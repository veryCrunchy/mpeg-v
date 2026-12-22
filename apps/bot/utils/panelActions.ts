import type {
  AudioVideoPatch,
  PreferenceScope,
} from "../../web/utils/core/audioVideo.ts";
import type { MetricOptions } from "../../web/utils/core/metrics.ts";
import { channelSettingsRequest } from "utils/channelSettings.ts";
import { cid } from "utils/customId.ts";
import { lookPreview } from "utils/lookPreview.ts";
import {
  autoPanel,
  lookPanel,
  shownLook,
  statsOptionsPanel,
  type Tab,
} from "utils/panels.ts";
import {
  type Actor,
  manages,
  preferenceRequest,
  settingsOwner,
} from "utils/preferences.ts";
import { statsOptions } from "utils/stats.ts";
import { button, failureText, notice, type Reply } from "utils/ui.ts";

export interface PanelContext extends Actor {
  channelId: string;
  interaction?: {
    channel?: { parentId?: string | null; isThread?: () => boolean };
  };
}
const unavailable = "Settings could not be loaded or saved. Try again later.";

/** A thread follows its parent channel, so the parent is what gets a setting. */
export function focusChannel(ctx: PanelContext): string {
  const here = ctx.interaction?.channel;
  return here?.isThread?.() && here.parentId ? here.parentId : ctx.channelId;
}

export interface PanelExtra {
  note?: string;
  confirmReset?: boolean;
  /** Channel shown on the auto-convert tab. Defaults to where the panel was opened. */
  channelId?: string;
}
/** Loads what a tab shows and builds it. Failures become a card with a retry. */
export async function panel(
  ctx: PanelContext,
  tab: Tab,
  extra: PanelExtra = {},
): Promise<Reply> {
  try {
    if (tab === "auto") {
      if (!ctx.guildId) {
        throw new Error("Use automatic conversion settings inside a server.");
      }
      return autoPanel({
        settings: await channelSettingsRequest(ctx.guildId),
        channelId: extra.channelId ?? focusChannel(ctx),
        canManage: manages(ctx),
        guildId: ctx.guildId,
        note: extra.note,
      });
    }
    if (tab === "stats") {
      const [personal, server] = await Promise.all([
        statsOptions("user", ctx.author.id),
        ctx.guildId ? statsOptions("guild", ctx.guildId) : undefined,
      ]);
      return statsOptionsPanel({
        personal,
        server,
        canManage: manages(ctx),
        inGuild: Boolean(ctx.guildId),
        note: extra.note,
      });
    }
    if (tab === "guild" && !ctx.guildId) {
      throw new Error("Use server settings inside a server.");
    }
    const [personal, server] = await Promise.all([
      preferenceRequest("user", ctx.author.id),
      ctx.guildId ? preferenceRequest("guild", ctx.guildId) : undefined,
    ]);
    const view = {
      scope: tab,
      personal: personal.values,
      server: server?.values,
    };
    return lookPanel({
      ...view,
      canManage: manages(ctx),
      guildId: ctx.guildId,
      note: extra.note,
      confirmReset: extra.confirmReset,
      preview: await lookPreview(ctx.author.id, shownLook(view)),
    });
  } catch (error) {
    return notice(failureText(error, unavailable), {
      tone: "error",
      buttons: [
        button("Try again", cid("set", "tab", ctx.guildId ? tab : "user")),
        button("Close", cid("close")),
      ],
    });
  }
}

/** Runs a change, then shows the tab again with what happened. */
export async function change(
  ctx: PanelContext,
  tab: Tab,
  work: () => Promise<string>,
  extra: PanelExtra = {},
): Promise<Reply> {
  let note: string;
  try {
    note = await work();
  } catch (error) {
    note = `Not saved. ${failureText(error, unavailable)}`;
  }
  return panel(ctx, tab, { ...extra, note });
}

/** Saves look settings for the caller or, with Manage Server, the server. */
export async function saveLook(
  ctx: Actor,
  scope: PreferenceScope,
  changes: AudioVideoPatch | "reset",
): Promise<string> {
  const id = settingsOwner(ctx, scope, true);
  // The revision makes a save fail rather than overwrite a newer edit.
  const current = await preferenceRequest(scope, id);
  await preferenceRequest(
    scope,
    id,
    changes === "reset" ? "DELETE" : "PATCH",
    {
      revision: current.revision,
      changes: changes === "reset" ? undefined : changes,
    },
  );
  return changes === "reset" ? "Saved choices cleared." : "Saved.";
}

export async function saveAuto(
  ctx: Actor,
  target: "server" | string,
  state: "on" | "off" | "default",
): Promise<string> {
  const guildId = settingsOwner(ctx, "guild", true);
  const patch = { autoConvert: state === "default" ? null : state === "on" };
  await channelSettingsRequest(
    guildId,
    target === "server"
      ? { server: patch }
      : { channels: { [target]: patch } },
  );
  return "Saved.";
}

export async function saveStatsOption(
  ctx: Actor,
  scope: "user" | "guild",
  field: keyof MetricOptions,
  value: boolean,
): Promise<string> {
  // Server choices need Manage Server; personal ones belong to the caller.
  const id = settingsOwner(ctx, scope, true);
  await statsOptions(scope, id, { [field]: value });
  return "Saved.";
}
