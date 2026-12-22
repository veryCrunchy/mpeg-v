import {
  type APILabelComponent,
  type APIModalInteractionResponseCallbackData,
  ComponentType,
  TextInputStyle,
} from "seyfert/lib/types/index.js";
import {
  type AudioVideoSettings,
  defaultAudioVideo,
  validateAudioVideoPatch,
} from "../../web/utils/core/audioVideo.ts";
import { latestComponents } from "utils/activity.ts";
import { cid } from "utils/customId.ts";
import { lookChoices } from "utils/panels.ts";

export type Modal = APIModalInteractionResponseCallbackData;
type Field = APILabelComponent["component"];

const label = (
  name: string,
  component: Field,
  description?: string,
): APILabelComponent => ({
  type: ComponentType.Label,
  label: name,
  ...(description ? { description } : {}),
  component,
});
const hexInput = (id: string, value: string, required: boolean): Field => ({
  type: ComponentType.TextInput,
  custom_id: id,
  style: TextInputStyle.Short,
  ...(required ? { min_length: 6 } : {}),
  max_length: 7,
  required,
  placeholder: value,
  ...(required ? { value } : {}),
});
const picker = (id: string, value: string): Field => ({
  type: ComponentType.ColorPicker,
  custom_id: id,
  required: false,
  default: parseInt(value.slice(1), 16),
});
const options = (key: keyof AudioVideoSettings, current: unknown) =>
  lookChoices(key).map((choice) => ({
    label: choice.label,
    value: choice.value,
    ...(choice.description ? { description: choice.description } : {}),
    default: choice.value === String(current),
  }));

/** One colour: a picker where the client has one, and always a hex field. */
export function colorModal(
  scope: "user" | "guild",
  key: "color" | "background",
  current: string = defaultAudioVideo[key],
): Modal {
  const name = key === "color" ? "Waveform colour" : "Background colour";
  const latest = latestComponents();
  return {
    custom_id: cid("set", "hex", scope, key),
    title: name,
    components: [
      ...(latest ? [label("Pick a colour", picker("picker", current))] : []),
      label(
        "Hex code",
        hexInput("hex", current, !latest),
        latest
          ? "Optional. A code typed here is used instead of the picker."
          : "Six digits, such as #ff893a",
      ),
    ],
  };
}

/** Converts the same audio again with a different look. Starts from the look in use. */
export function restyleModal(
  sourceArgs: readonly string[],
  look: AudioVideoSettings = defaultAudioVideo,
): Modal {
  const latest = latestComponents();
  const colour = (id: "color" | "background") =>
    latest ? picker(id, look[id]) : hexInput(id, look[id], true);
  return {
    custom_id: cid("restyle", ...sourceArgs),
    title: "Change the look",
    components: [
      label("Style", {
        type: ComponentType.RadioGroup,
        custom_id: "visualization",
        required: true,
        options: options("visualization", look.visualization),
      }),
      label("Waveform colour", colour("color")),
      label("Background colour", colour("background")),
      label("Size", {
        type: ComponentType.StringSelect,
        custom_id: "size",
        options: options("size", look.size),
      }),
      label("Frame rate", {
        type: ComponentType.StringSelect,
        custom_id: "fps",
        options: options("fps", look.fps),
      }),
    ],
  };
}

interface Submitted {
  component?: {
    customId: string;
    value?: unknown;
    values?: unknown;
  };
}
/** Submitted modal fields by their id. Multi-value fields keep their list. */
export function modalValues(components: Submitted[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const { component } of components) {
    if (!component) continue;
    result[component.customId] = component.values ?? component.value;
  }
  return result;
}
const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);
/** A colour from either kind of field: the picker's number or typed hex digits. */
export function submittedColor(value: unknown): string | undefined {
  const item = first(value);
  if (typeof item === "number" && Number.isInteger(item)) {
    return item >= 0 && item <= 0xffffff
      ? `#${item.toString(16).padStart(6, "0")}`
      : undefined;
  }
  return typeof item === "string" && item.trim() ? item.trim() : undefined;
}
/** The colour modal's answer. Typed hex wins over the picker. Throws on a bad code. */
export function submittedHex(
  values: Record<string, unknown>,
  key: "color" | "background",
): string {
  const chosen = submittedColor(values.hex) ?? submittedColor(values.picker);
  if (!chosen) throw new Error("Pick a colour or type a hex code.");
  return validateAudioVideoPatch({ [key]: chosen }, false)[key] as string;
}
/** The restyle modal's answer as conversion overrides. Throws on a bad value. */
export function submittedLook(
  values: Record<string, unknown>,
): Partial<AudioVideoSettings> {
  const look: Record<string, unknown> = {};
  for (const key of ["visualization", "size"] as const) {
    const value = first(values[key]);
    if (typeof value === "string" && value) look[key] = value;
  }
  for (const key of ["color", "background"] as const) {
    const value = submittedColor(values[key]);
    if (value) look[key] = value;
  }
  const fps = Number(first(values.fps));
  if (first(values.fps) !== undefined && first(values.fps) !== "") {
    look.fps = fps;
  }
  return validateAudioVideoPatch(look, false) as Partial<AudioVideoSettings>;
}
