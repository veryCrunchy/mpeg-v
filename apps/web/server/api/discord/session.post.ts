import { rateLimit } from "../../utils/files";
import {
  dropSession,
  readSession,
  refreshDue,
  requireSiteOrigin,
  rotateTokens,
  sessionCookie,
  sessionPassword,
  writeSession,
} from "../../utils/session";

/**
 * Hands the page the access token behind its stored sign-in, renewing it when
 * it is about to expire or when `?refresh=1` says the last one was refused.
 * `{ access_token: null }` means there is no usable sign-in.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  // Checked first, so another site cannot use up a visitor's allowance.
  const origin = requireSiteOrigin(event);
  rateLimit(`session:${event.node.req.socket.remoteAddress ?? "unknown"}`, 60);
  const config = useRuntimeConfig(event);
  const password = sessionPassword(
    config.sessionSecret,
    config.discordClientSecret,
  );
  const saved = await readSession(event, password);
  const none = () => {
    if (getCookie(event, sessionCookie)) dropSession(event, origin);
    return { access_token: null };
  };
  if (!saved) return none();
  const forced = getQuery(event).refresh !== undefined;
  if (!forced && !refreshDue(saved.expires)) {
    // Each visit starts the cookie's 30 days again.
    await writeSession(event, password, origin, saved);
    return { access_token: saved.access };
  }
  const tokens = await rotateTokens(
    {
      clientId: config.public.discordClientId,
      clientSecret: config.discordClientSecret,
    },
    saved.refresh,
  );
  if (tokens === "rejected") return none();
  if (!tokens) {
    // Discord gave no answer. A token that still has time left keeps working.
    if (!forced && saved.expires > Date.now()) {
      return { access_token: saved.access };
    }
    throw createError({
      statusCode: 503,
      statusMessage: "Discord could not be reached. Try again shortly.",
    });
  }
  await writeSession(event, password, origin, tokens);
  return { access_token: tokens.access };
});
