import { Authorization } from "@mpeg-v/utils";
import { createNumberOption, createStringOption } from "seyfert";
import { backgroundPresets, colorPresets, type Preset } from "utils/panels.ts";
import { readLimited } from "../../web/utils/core/streams.ts";
import {
  type AudioVideoSettings,
  type PreferenceRecord,
  type PreferenceScope,
  validateAudioVideoPatch,
  validDiscordId,
  visualizationStyles,
} from "../../web/utils/core/audioVideo.ts";

/**
 * Suggestions for a colour option: matching presets by name or code, and the
 * typed code itself once it is a full hex colour.
 */
export function colorSuggestions(
  input: string,
  presets: Preset[],
): { name: string; value: string }[] {
  const query = input.trim().toLowerCase();
  const typed = /^#?[a-f\d]{6}$/.test(query)
    ? `#${query.replace(/^#/, "")}`
    : undefined;
  const matches = presets.filter((preset) =>
    !query || preset.name.toLowerCase().includes(query) ||
    preset.hex.includes(query.replace(/^#/, ""))
  ).map((preset) => ({
    name: `${preset.name} ${preset.hex}`,
    value: preset.hex,
  }));
  return [
    ...(typed && !matches.some((item) => item.value === typed)
      ? [{ name: `Custom ${typed}`, value: typed }]
      : []),
    ...matches,
  ].slice(0, 25);
}
interface Typing {
  getInput(): string;
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}
const suggest = (presets: Preset[]) => (interaction: Typing) =>
  interaction.respond(colorSuggestions(interaction.getInput(), presets));

export const audioVideoOptions = {
  visualization: createStringOption({
    description: "Audio visualization style",
    choices: visualizationStyles.map((value) => ({
      name: value,
      value,
    })),
  }),
  color: createStringOption({
    description: "Visualization color: pick a suggestion or type a hex code",
    max_length: 7,
    autocomplete: suggest(colorPresets),
  }),
  background: createStringOption({
    description: "Background color: pick a suggestion or type a hex code",
    max_length: 7,
    autocomplete: suggest(backgroundPresets),
  }),
  size: createStringOption({
    description: "Video size: compact 500x100, standard 500x200, wide 960x360",
    choices: ["compact", "standard", "wide"].map((value) => ({
      name: value,
      value,
    })),
  }),
  fps: createNumberOption({
    description: "Frames per second",
    choices: [15, 24, 30].map((value) => ({ name: String(value), value })),
  }),
  bitrate: createNumberOption({
    description: "Audio bitrate in kbps",
    choices: [64, 128, 192, 256].map((value) => ({
      name: String(value),
      value,
    })),
  }),
};
export function audioVideoOverrides(
  options: Record<string, unknown>,
): Partial<AudioVideoSettings> {
  return validateAudioVideoPatch(
    Object.fromEntries(
      Object.keys(audioVideoOptions).filter((key) => options[key] !== undefined)
        .map((key) => [key, options[key]]),
    ),
    false,
  ) as Partial<AudioVideoSettings>;
}
/** Whoever pressed, typed or submitted, in the terms permission checks need. */
export interface Actor {
  author: { id: string };
  guildId?: string;
  member?: { permissions?: unknown };
}
/** Manage Server, which Discord also grants to administrators and the owner. */
export function manages(ctx: Actor): boolean {
  const permissions = ctx.member?.permissions as
    | { has?(bits: string[]): boolean }
    | undefined;
  return Boolean(
    permissions && typeof permissions !== "function" &&
      typeof permissions.has === "function" &&
      permissions.has(["ManageGuild"]),
  );
}
export function settingsOwner(
  ctx: Actor,
  scope: PreferenceScope,
  writing: boolean,
) {
  if (scope === "user") return ctx.author.id;
  if (!ctx.guildId) throw new Error("Use server settings inside a server.");
  if (writing && !manages(ctx)) {
    throw new Error(
      "You need Manage Server permission to change server defaults.",
    );
  }
  return ctx.guildId;
}
export async function preferenceRequest(
  scope: PreferenceScope,
  id: string,
  method = "GET",
  body?: unknown,
): Promise<PreferenceRecord> {
  if (!validDiscordId(id) || !["user", "guild"].includes(scope)) {
    throw new Error("Invalid settings owner.");
  }
  const base = Deno.env.get("STREAM");
  if (!base || !Authorization) {
    throw new Error("Saved settings are unavailable. Try again later.");
  }
  const response = await fetch(
    `${base.replace(/\/+$/, "")}/preferences/${scope}/${id}`,
    {
      method,
      headers: { Authorization, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      response.status === 409
        ? "Settings changed elsewhere. Try again."
        : "Saved settings are unavailable. Try again later.",
    );
  }
  if (!response.body) throw new Error("Saved settings are unavailable.");
  return JSON.parse(
    new TextDecoder().decode(await readLimited(response.body, 4096)),
  );
}
