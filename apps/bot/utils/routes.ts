import type { ComponentContext, ModalContext } from "seyfert";
import { MessageFlags } from "seyfert/lib/types/index.js";
import {
  type AudioVideoSettings,
  type PreferenceScope,
  resolveAudioVideo,
  validateAudioVideoPatch,
  validDiscordId,
} from "../../web/utils/core/audioVideo.ts";
import { launchWorkspace } from "utils/activity.ts";
import { cid, parseCid } from "utils/customId.ts";
import { errorReply } from "utils/error.ts";
import { audioFormats } from "utils/menus.ts";
import { fileJob, fileJobs, jobFailure, jobReply } from "utils/fileJobs.ts";
import { videoReply } from "utils/generateVideo.ts";
import { openMessage } from "utils/openFiles.ts";
import { begin, deliver, placement } from "utils/posting.ts";
import {
  colorModal,
  modalValues,
  restyleModal,
  submittedHex,
  submittedLook,
} from "utils/modals.ts";
import {
  change,
  panel,
  saveAuto,
  saveLook,
  saveStatsOption,
} from "utils/panelActions.ts";
import { isTab, lookKeys, lookValue } from "utils/panels.ts";
import { manages } from "utils/preferences.ts";
import { pictureLimit } from "utils/rateLimit.ts";
import { rawComponents as raw, resendable } from "utils/resultFiles.ts";
import {
  describeLook,
  parseLook,
  progress,
  sourceFromArgs,
  workingCard,
} from "utils/results.ts";
import { statsOptions } from "utils/stats.ts";
import {
  isStatsView,
  shownTitle,
  statsReply,
  statsTitle,
} from "utils/statsView.ts";
import { roomPressed } from "utils/rooms.ts";
import { resolveSource, type SourceFile } from "utils/sources.ts";
import { shareButton } from "utils/share.ts";
import {
  button,
  edited,
  failureText,
  notice,
  plain,
  plainText,
  remember,
  replaced,
  type Reply,
  send,
  type TopLevel,
} from "utils/ui.ts";

export { resolveSource };
type Component = ComponentContext;
type Select = ComponentContext<"StringSelect">;
type Channels = ComponentContext<"ChannelSelect">;
type Handler<T> = (ctx: T, args: string[]) => unknown;

const isScope = (value: unknown): value is PreferenceScope =>
  value === "user" || value === "guild";
const stale = () =>
  notice("This control is out of date. Run the command again.");

const isEphemeral = (message: { flags?: number } | undefined) =>
  Boolean((message?.flags ?? 0) & MessageFlags.Ephemeral);
const hasPermission = (ctx: Component, permission: string) => {
  const permissions = ctx.member?.permissions as
    | { has?(bits: string[]): boolean }
    | undefined;
  return Boolean(permissions?.has?.([permission]));
};

/** Edits the message a component sits on, after the interaction was acknowledged. */
async function redraw(ctx: Component | ModalContext, body: Promise<unknown>) {
  await ctx.deferUpdate();
  return ctx.editResponse(replaced(await body as Reply));
}
/**
 * Puts a card Discord sent us back on its message. Its media is referred to
 * by attachment name first, then by address if that is refused.
 */
async function showAgain(ctx: Component | ModalContext, components: unknown[]) {
  const card = (attachments: boolean): Reply => ({
    components: resendable(components, attachments) as TopLevel[],
    flags: MessageFlags.IsComponentsV2,
    allowed_mentions: { parse: [] },
  });
  try {
    return await ctx.editResponse(card(true));
  } catch {
    return await ctx.editResponse(card(false));
  }
}

const settings: Handler<Component> = async (ctx, [action, target, confirm]) => {
  // From a card that is not the panel: open the panel as its own private reply.
  if (action === "open" && isTab(target)) {
    await ctx.deferReply(true);
    return send(ctx, await panel(ctx, target));
  }
  if (action === "tab" && isTab(target)) {
    return redraw(ctx, panel(ctx, target));
  }
  if (action === "reset" && isScope(target)) {
    return redraw(
      ctx,
      confirm === "yes"
        ? change(ctx, target, () => saveLook(ctx, target, "reset"))
        : panel(ctx, target, { confirmReset: true }),
    );
  }
};
const auto: Handler<Component> = (ctx, [action, first, second]) => {
  // The channel on show travels with every control so it stays in view.
  if (action === "server" && (first === "on" || first === "off")) {
    return redraw(
      ctx,
      change(ctx, "auto", () => saveAuto(ctx, "server", first), {
        channelId: validDiscordId(second) ? second : undefined,
      }),
    );
  }
  if (
    action === "set" && validDiscordId(first) &&
    (second === "on" || second === "off" || second === "default")
  ) {
    return redraw(
      ctx,
      change(ctx, "auto", () => saveAuto(ctx, first, second), {
        channelId: first,
      }),
    );
  }
};
const stats: Handler<Component> = (ctx, [action, scope, field, value]) => {
  if (
    action === "opt" && isScope(scope) &&
    // Recording tools run on a person's own device is that person's choice only.
    (field === "public" || field === "deviceTools" && scope === "user") &&
    (value === "0" || value === "1")
  ) {
    return redraw(
      ctx,
      change(
        ctx,
        "stats",
        () => saveStatsOption(ctx, scope, field, value === "1"),
      ),
    );
  }
};
const close: Handler<Component> = async (ctx) => {
  await ctx.deferUpdate();
  return ctx.deleteResponse();
};
const remove: Handler<Component> = async (ctx, [ownerId]) => {
  // Private replies belong to whoever sees them; public ones to whoever asked.
  if (
    !isEphemeral(ctx.interaction.message) && ctx.author.id !== ownerId &&
    !hasPermission(ctx, "ManageMessages")
  ) {
    return ctx.write(notice(
      "Only the person who asked for this, or someone who can manage messages, can delete it.",
    ));
  }
  await ctx.deferUpdate();
  return ctx.deleteResponse();
};
const cancel: Handler<Component> = (ctx, [ownerId]) => {
  if (ctx.author.id !== ownerId) {
    return ctx.write(
      notice("Only the person who started this job can cancel it."),
    );
  }
  // The job reports its own cancellation in place of the progress card.
  return fileJobs.cancel(ctx.author.id)
    ? ctx.deferUpdate()
    : ctx.write(notice("That job has already finished."));
};
const open: Handler<Component> = (ctx) =>
  openMessage(ctx, ctx.interaction.message);
const restyle: Handler<Component> = (ctx, [ownerId, ...source]) => {
  if (ctx.author.id !== ownerId) {
    return ctx.write(notice(
      "Only the person who made this video can change its look. To make your own, use **Generate Video** from the Apps menu on the audio.",
    ));
  }
  if (!sourceFromArgs(source)) return;
  return ctx.modal(
    restyleModal(source, parseLook(plainText(raw(ctx.interaction.message)))),
  );
};
const saveAsDefault: Handler<Component> = async (ctx) => {
  const look = parseLook(plainText(raw(ctx.interaction.message)));
  if (!look) {
    return ctx.write(notice("This message does not say which look it used."));
  }
  await ctx.deferReply(true);
  try {
    await saveLook(ctx, "user", look);
    return await send(
      ctx,
      notice("This is now your default look.", {
        tone: "success",
        buttons: [button("Open settings", cid("set", "open", "user"))],
      }),
    );
  } catch (error) {
    return send(
      ctx,
      notice(
        failureText(error, "Your settings could not be saved. Try again later."),
        { tone: "error" },
      ),
    );
  }
};

export const buttonRoutes: Record<string, Handler<Component>> = {
  set: settings,
  auto,
  stats,
  close,
  del: remove,
  cancel,
  open,
  launch: (ctx) => launchWorkspace(ctx),
  room: (ctx, args) => roomPressed(ctx, args),
  restyle,
  savelook: saveAsDefault,
  share: shareButton,
};
/** Overflow menu entries share their handlers with the buttons they stand in for. */
export const menuRoutes: Record<string, Handler<Component>> = {
  del: remove,
  savelook: saveAsDefault,
};

/** Reads a colour back from the select it is shown in, to start the modal from it. */
function shownColor(message: unknown[], customId: string): string | undefined {
  let found: string | undefined;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const item = node as Record<string, unknown>;
    if (item.custom_id === customId && typeof item.placeholder === "string") {
      found = item.placeholder.match(/#[a-f\d]{6}/i)?.[0].toLowerCase();
    }
    visit(item.components);
  };
  visit(message);
  return found;
}

const quickly = () =>
  notice("That was a lot of pictures in a short time. Try again in a moment.");
export const selectRoutes: Record<string, Handler<Select>> = {
  async statsv(ctx, [scope, id, asker]) {
    const view = ctx.interaction.values[0];
    if (!isScope(scope) || !validDiscordId(id) || !isStatsView(view)) return;
    const mine = scope === "user" && id === ctx.author.id;
    // A server's card only answers inside that server.
    if (scope === "guild" && id !== ctx.guildId) return;
    // A card in the channel is redrawn for everyone, so only by who asked for it.
    const shared = !isEphemeral(ctx.interaction.message);
    if (shared && asker && asker !== ctx.author.id) {
      return ctx.write(notice(
        "Only the person who asked for these stats can change the chart. Use `/stats me` to see your own.",
      ));
    }
    if (!pictureLimit.take(ctx.author.id)) return ctx.write(quickly());
    // In a channel a person's card names them instead of saying "Your".
    const owner = scope === "guild" ? "server" : mine && !shared ? "me" : "other";
    const shown = shownTitle(plainText(raw(ctx.interaction.message)));
    await ctx.deferUpdate();
    let body: Reply;
    try {
      // Checked again on every redraw: sharing may have been switched off since.
      if (
        !mine && !(scope === "guild" && manages(ctx)) &&
        !(await statsOptions(scope, id)).public
      ) throw new Error("These stats are no longer shared.");
      body = await statsReply({
        scope,
        id,
        owner,
        view,
        viewerId: ctx.author.id,
        title: owner === "other" && shown ? shown : statsTitle(owner),
        shared,
      }, true);
    } catch (error) {
      body = notice(
        failureText(error, "Usage stats are unavailable. Try again later."),
        {
          tone: "error",
          ephemeral: !shared,
          buttons: [
            shared
              ? button("Delete", cid("del", ctx.author.id))
              : button("Dismiss", cid("close")),
          ],
        },
      );
    }
    return ctx.editResponse(replaced(body));
  },
  set(ctx, [action, scope, key]) {
    const choice = ctx.interaction.values[0];
    const setting = lookKeys.find((item) => item === key);
    if (action !== "pick" || !isScope(scope) || !setting || !choice) return;
    if (choice === "custom") {
      if (setting !== "color" && setting !== "background") return;
      // A modal has to be the first response, so nothing is loaded before it.
      return ctx.modal(
        colorModal(
          scope,
          setting,
          shownColor(raw(ctx.interaction.message), ctx.customId),
        ),
      );
    }
    return redraw(
      ctx,
      change(ctx, scope, () =>
        saveLook(
          ctx,
          scope,
          validateAudioVideoPatch({ [setting]: lookValue(setting, choice) }),
        )),
    );
  },
  async conv(ctx, args) {
    const ref = sourceFromArgs(args), format = ctx.interaction.values[0];
    if (!ref || !audioFormats.some((item) => item.value === format)) return;
    // A new response, so the menu stays usable for the other formats. The
    // result goes under the message the file is on.
    const place = placement(ctx, {
      target: ref.channelId && ref.messageId
        ? { id: ref.messageId, channelId: ref.channelId }
        : undefined,
    });
    await begin(ctx, place);
    try {
      const file = await resolveSource(ctx, ref);
      await send(
        ctx,
        progress(
          `Converting **${plain(file.filename)}**…`,
          ctx.author.id,
          place.ephemeral,
        ),
      );
      const result = await fileJob(
        ctx,
        "audio",
        { format },
        [{ filename: file.filename, url: file.url, size: file.size ?? 0 }],
        "menu",
      );
      return await deliver(
        ctx,
        place,
        jobReply(result, "audio", { format }, ctx.author.id, place.ephemeral),
      );
    } catch (error) {
      const cause = error instanceof Error && typeof error.cause === "string"
        ? new Error(`${error.message}. ${error.cause}`)
        : error;
      return deliver(ctx, place, jobFailure(cause));
    }
  },
};
export const channelRoutes: Record<string, Handler<Channels>> = {
  auto(ctx, [action]) {
    const channelId = ctx.interaction.values[0];
    if (action !== "chan" || !validDiscordId(channelId)) return;
    return redraw(ctx, panel(ctx, "auto", { channelId }));
  },
};

export const modalRoutes: Record<string, Handler<ModalContext>> = {
  set(ctx, [action, scope, key]) {
    if (
      action !== "hex" || !isScope(scope) ||
      (key !== "color" && key !== "background")
    ) return;
    return redraw(
      ctx,
      change(ctx, scope, () =>
        // Runs inside `change` so a mistyped code is reported on the panel.
        Promise.resolve().then(() =>
          saveLook(ctx, scope, {
            [key]: submittedHex(modalValues(ctx.components), key),
          })
        )),
    );
  },
  async restyle(ctx, args) {
    const ref = sourceFromArgs(args);
    if (!ref) return;
    let overrides;
    try {
      overrides = submittedLook(modalValues(ctx.components));
    } catch (error) {
      return ctx.write(
        notice(failureText(error, "Choose a valid look."), { tone: "error" }),
      );
    }
    // Asked for before anything is posted, so a missing file is only told to the caller.
    let file: SourceFile;
    try {
      file = await resolveSource(ctx, ref);
    } catch (error) {
      return ctx.write(errorReply(error));
    }
    const message = ctx.interaction.message;
    const before = raw(message);
    const look: Partial<AudioVideoSettings> = {
      ...parseLook(plainText(before)),
      ...overrides,
    };
    // The video changes in place, in the message the button was pressed on.
    await ctx.deferUpdate();
    const job = videoReply(ctx, {
      file,
      type: "button",
      ownerId: ctx.author.id,
      ephemeral: isEphemeral(message),
      overrides,
      message: ref.channelId && ref.messageId
        ? {
          id: ref.messageId,
          channelId: ref.channelId,
          url: `https://discord.com/channels/${
            ctx.guildId ?? "@me"
          }/${ref.channelId}/${ref.messageId}`,
        }
        : undefined,
    });
    // A look made for this file a moment ago comes back at once; only a real
    // render is worth announcing.
    let timer: number | undefined;
    const finished = await Promise.race([
      job.then(() => true, () => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), 400);
      }),
    ]);
    clearTimeout(timer);
    if (!finished) {
      await showAgain(
        ctx,
        workingCard(
          before,
          `Rendering ${describeLook(resolveAudioVideo(look))}…`,
        ),
      ).catch(() => {});
    }
    try {
      const body = await job;
      remember(await ctx.editResponse(edited(body)), body);
    } catch (error) {
      // The earlier video is still attached, so its card goes back as it was.
      await showAgain(ctx, before).catch(() => {});
      await ctx.interaction.followup(errorReply(error));
    }
  },
};

interface Routed {
  customId: string;
  interaction: { replied?: boolean };
  write(body: ReturnType<typeof notice>): unknown;
}
/**
 * Runs the handler named in the custom id. A control this version no longer
 * understands still gets an answer instead of a failed interaction.
 */
export async function dispatch<T extends Routed>(
  routes: Record<string, Handler<T>>,
  ctx: T,
) {
  const parsed = parseCid(ctx.customId);
  if (parsed && Object.hasOwn(routes, parsed.route)) {
    await routes[parsed.route]!(ctx, parsed.args);
  }
  if (!ctx.interaction.replied) await ctx.write(stale());
}
