import { settingValue } from "../../web/utils/core/settingValue.ts";

/**
 * An on/off setting from the environment. Hosting dashboards and env files do
 * not agree on quotes, capitals, stray spaces or a `# note` after the value,
 * so `"true"`, `True` and `1 # on` all mean on. Anything unreadable leaves the
 * fallback in place.
 */
export function flagValue(value: string | undefined): boolean | undefined {
  const plain = settingValue(value).toLowerCase();
  if (plain === "true" || plain === "1" || plain === "yes" || plain === "on") {
    return true;
  }
  if (plain === "false" || plain === "0" || plain === "no" || plain === "off") {
    return false;
  }
  return undefined;
}
export const flag = (name: string, fallback: boolean): boolean =>
  flagValue(Deno.env.get(name)) ?? fallback;
