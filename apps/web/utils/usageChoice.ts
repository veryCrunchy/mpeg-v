/**
 * What this browser last heard about one choice of the signed-in account:
 * whether tools run on the device are recorded. Kept so the toolbox does not
 * ask the server after every run. It holds a yes or no and a time, nothing
 * about the account or about any file.
 */
export const usageChoiceKey = "mpeg-v.device-tools";

/** A "no" is believed for this long, then asked again, in case it was switched back on elsewhere. */
export const CHOICE_FRESH_MS = 24 * 60 * 60_000;

export interface UsageChoice {
  on: boolean;
  /** When the server said so, in milliseconds. */
  at: number;
}

export function readUsageChoice(
  storage: Pick<Storage, "getItem"> | undefined,
): UsageChoice | undefined {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(usageChoiceKey) ?? "null");
    if (!saved || typeof saved !== "object") return;
    const { on, at } = saved as Partial<UsageChoice>;
    if (typeof on === "boolean" && typeof at === "number" && Number.isFinite(at)) {
      return { on, at };
    }
  } catch {
    // Unreadable or blocked storage is the same as nothing remembered.
  }
}
export function writeUsageChoice(
  storage: Pick<Storage, "setItem"> | undefined,
  on: boolean,
  now = Date.now(),
) {
  try {
    storage?.setItem(usageChoiceKey, JSON.stringify({ on, at: now }));
  } catch {
    // Storage can be full or switched off; the server is then asked each time.
  }
}
export function forgetUsageChoice(storage: Pick<Storage, "removeItem"> | undefined) {
  try {
    storage?.removeItem(usageChoiceKey);
  } catch {
    // Nothing to forget.
  }
}

/**
 * Whether a finished run is worth reporting, going by what is remembered: yes
 * while the answer is "on" or unknown, and again once a "no" has gone stale.
 */
export function worthReporting(choice: UsageChoice | undefined, now = Date.now()) {
  return !choice || choice.on || now - choice.at >= CHOICE_FRESH_MS || now < choice.at;
}
