/**
 * Telling whether a share page runs inside the Discord Activity, where it is
 * signed in by the Activity itself instead of by this site's own sign-in.
 */

/** What Discord puts in the address when it opens the Activity. */
const launchNames = [
  "frame_id",
  "instance_id",
  "platform",
  "guild_id",
  "channel_id",
  "location_id",
  "launch_id",
  "referrer_id",
  "custom_id",
  "mobile_app_version",
] as const;

function launchOf(read: (name: string) => unknown) {
  const found: Record<string, string> = {};
  for (const name of launchNames) {
    const value = read(name);
    if (typeof value === "string" && value && value.length <= 200) {
      found[name] = value;
    }
  }
  // Discord's connection cannot be made without these three.
  return found.frame_id && found.instance_id && found.platform
    ? found
    : undefined;
}
/**
 * Discord's launch query, or undefined outside the Activity. A page reached
 * from the workspace no longer has it in its own address, so it is also
 * looked for in the address the visitor came from.
 */
export function activityLaunch(
  query: Record<string, unknown>,
  cameFrom?: unknown,
): Record<string, string> | undefined {
  const here = launchOf((name) => query[name]);
  if (here || typeof cameFrom !== "string") return here;
  try {
    const before = new URL(cameFrom, "https://page.invalid").searchParams;
    return launchOf((name) => before.get(name));
  } catch {
    return undefined;
  }
}
/** Discord serves every Activity from an address of its own. Links people pass on must not use it. */
export const discordHost = (hostname: string) =>
  hostname.endsWith(".discordsays.com");
/** The address links to this site start with, wherever the page itself is served from. */
export const linkOrigin = (
  place: { hostname: string; origin: string },
  site: unknown,
) =>
  discordHost(place.hostname) && typeof site === "string" && site
    ? site.replace(/\/+$/, "")
    : place.origin;
