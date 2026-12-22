/**
 * Signing in on the website goes through one address, whichever page it was
 * started from, so only that one has to be registered with Discord. What the
 * visitor was looking at is noted in their own browser before they leave and
 * read back here when they return.
 */
export const SIGN_IN_PATH = "/signin";

export interface SignInNote {
  /** A random value Discord hands back, to tell this sign-in from a forged one. */
  state: string;
  path: string;
  query: Record<string, string>;
}

/** Never carried back: they belong to the sign-in itself. */
const spent = new Set(["code", "state", "error", "error_description"]);

/**
 * Where a visitor goes after signing in: the page of this site they started
 * from, with its query. Anything that is not plainly one of this site's own
 * paths is answered with the settings page instead.
 */
export function signInReturn(note: unknown): { path: string; query: Record<string, string> } {
  const { path, query } = (note && typeof note === "object" ? note : {}) as Partial<SignInNote>;
  const safe = typeof path === "string" && path.length <= 200 &&
    /^\/(?!\/)[\w\-./]*$/.test(path) && !path.includes("..") && path !== SIGN_IN_PATH;
  const kept: Record<string, string> = {};
  if (safe && query && typeof query === "object") {
    for (const [name, value] of Object.entries(query)) {
      if (typeof value === "string" && !spent.has(name) && name.length <= 64 && value.length <= 512) {
        kept[name] = value;
      }
    }
  }
  return { path: safe ? path! : "/settings", query: kept };
}

/** The note to leave before going to Discord. */
export function signInNote(state: string, path: string, query: Record<string, unknown>): SignInNote {
  return { state, ...signInReturn({ path, query }) };
}
