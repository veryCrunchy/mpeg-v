import {
  createError,
  deleteCookie,
  getCookie,
  getHeader,
  getSession,
  type H3Event,
  type SessionConfig,
  unsealSession,
  updateSession,
} from "h3";
import { createHash, createHmac } from "node:crypto";

/**
 * The website's stored Discord sign-in: a sealed, HttpOnly cookie that only
 * the routes under /api/discord receive. Page scripts never see its contents.
 */
export const sessionCookie = "mpegv_session";
export const sessionPath = "/api/discord";
export const sessionDays = 30;
/** A token this close to expiry is replaced before it is handed out. */
export const refreshMargin = 5 * 60_000;

export interface SessionTokens {
  access: string;
  refresh: string;
  /** When the access token stops working, in milliseconds since 1970. */
  expires: number;
}

/**
 * The key the cookie is sealed with. A configured secret wins; without one the
 * key is derived from the Discord client secret, so no extra setup is needed.
 * Empty when neither exists: sign-in then works without being stored.
 */
export function sessionPassword(sessionSecret: string, clientSecret: string) {
  const source = sessionSecret || clientSecret;
  return source
    ? createHmac("sha256", source).update("mpeg-v website session v1").digest(
      "hex",
    )
    : "";
}

export function refreshDue(expires: number, now = Date.now()) {
  return !Number.isFinite(expires) || expires - now <= refreshMargin;
}

/**
 * True when the Origin header names this site: the host the request was sent
 * to, over https. Plain http is accepted on this machine only.
 */
export function sameOrigin(
  origin: string | undefined,
  hosts: (string | undefined)[],
) {
  let url: URL;
  try {
    url = new URL(origin ?? "");
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return false;
  }
  return hosts.some((host) =>
    host?.split(",")[0]!.trim().toLowerCase() === url.host
  );
}

const token = /^[A-Za-z0-9._~\-]{10,2048}$/;
/** Reads Discord's token answer. Undefined when any part is missing or odd. */
export function tokensFrom(
  body: unknown,
  now = Date.now(),
): SessionTokens | undefined {
  const value = body as Record<string, unknown> | null;
  if (
    typeof value?.access_token !== "string" || !token.test(value.access_token) ||
    typeof value.refresh_token !== "string" || !token.test(value.refresh_token) ||
    typeof value.expires_in !== "number" || !(value.expires_in > 0) ||
    !Number.isFinite(value.expires_in)
  ) return undefined;
  return {
    access: value.access_token,
    refresh: value.refresh_token,
    expires: now + value.expires_in * 1000,
  };
}
function savedTokens(data: unknown): SessionTokens | undefined {
  const value = data as Partial<SessionTokens> | undefined;
  return typeof value?.access === "string" && token.test(value.access) &&
      typeof value.refresh === "string" && token.test(value.refresh) &&
      typeof value.expires === "number"
    ? { access: value.access, refresh: value.refresh, expires: value.expires }
    : undefined;
}

/** The request's own origin, or undefined when it came from somewhere else. */
export function siteOrigin(event: H3Event) {
  const origin = getHeader(event, "origin");
  const fetchSite = getHeader(event, "sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") return undefined;
  return sameOrigin(origin, [
      getHeader(event, "host"),
      getHeader(event, "x-forwarded-host"),
    ])
    ? origin
    : undefined;
}
export function requireSiteOrigin(event: H3Event) {
  const origin = siteOrigin(event);
  if (!origin) {
    throw createError({
      statusCode: 403,
      statusMessage: "This request must come from the site itself.",
    });
  }
  return origin;
}

const cookie = (origin: string) => ({
  httpOnly: true,
  secure: origin.startsWith("https:"),
  sameSite: "lax" as const,
  path: sessionPath,
});
const settings = (password: string, origin: string): SessionConfig => ({
  password,
  name: sessionCookie,
  maxAge: sessionDays * 86_400,
  cookie: cookie(origin),
  sessionHeader: false,
});

/** The tokens in the request's cookie. Reading never sets or changes a cookie. */
export async function readSession(event: H3Event, password: string) {
  const sealed = getCookie(event, sessionCookie);
  if (!sealed || !password) return undefined;
  try {
    return savedTokens(
      (await unsealSession(event, settings(password, ""), sealed)).data,
    );
  } catch {
    return undefined;
  }
}
/** Seals the tokens into the cookie and starts its 30 days again. */
export async function writeSession(
  event: H3Event,
  password: string,
  origin: string,
  tokens: SessionTokens,
) {
  const config = settings(password, origin);
  const session = await getSession(event, config);
  session.createdAt = Date.now();
  await updateSession(event, config, { ...tokens });
}
export function dropSession(event: H3Event, origin: string) {
  if (event.context.sessions) delete event.context.sessions[sessionCookie];
  deleteCookie(event, sessionCookie, cookie(origin));
}

export interface DiscordApp {
  clientId: string;
  clientSecret: string;
}
const form = (app: DiscordApp, fields: Record<string, string>) => ({
  method: "POST",
  signal: AbortSignal.timeout(10_000),
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    client_id: app.clientId,
    client_secret: app.clientSecret,
    ...fields,
  }),
});

/** New tokens, "rejected" when Discord refuses the refresh token, or undefined when Discord gave no clear answer. */
type Rotation = SessionTokens | "rejected" | undefined;
const rotations = new Map<string, { result: Promise<Rotation>; until: number }>();
/**
 * Trades a refresh token for new tokens. Discord retires the old refresh token
 * as it does, so requests that arrive together with the same one (two tabs)
 * share a single exchange and its answer for a minute.
 */
export function rotateTokens(
  app: DiscordApp,
  refresh: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<Rotation> {
  for (const [key, entry] of rotations) {
    if (entry.until <= now) rotations.delete(key);
  }
  const key = createHash("sha256").update(refresh).digest("hex");
  const known = rotations.get(key);
  if (known) return known.result;
  const result = (async (): Promise<Rotation> => {
    try {
      const response = await fetcher(
        "https://discord.com/api/oauth2/token",
        form(app, { grant_type: "refresh_token", refresh_token: refresh }),
      );
      if (response.ok) return tokensFrom(await response.json(), now);
      await response.body?.cancel();
      if (response.status === 400 || response.status === 401) return "rejected";
    } catch { /* Treated as no clear answer. */ }
    return undefined;
  })();
  if (rotations.size < 1000) {
    rotations.set(key, { result, until: now + 60_000 });
    // An outage is not remembered: the next request asks Discord again.
    void result.then((value) => {
      if (!value) rotations.delete(key);
    });
  }
  return result;
}
/** Tells Discord to retire the sign-in. Best effort: failures are ignored. */
export async function revokeTokens(
  app: DiscordApp,
  refresh: string,
  fetcher: typeof fetch = fetch,
) {
  try {
    const response = await fetcher(
      "https://discord.com/api/oauth2/token/revoke",
      form(app, { token: refresh, token_type_hint: "refresh_token" }),
    );
    await response.body?.cancel();
  } catch { /* The cookie is already gone; the token expires by itself. */ }
}
