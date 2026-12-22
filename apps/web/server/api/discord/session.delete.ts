import { rateLimit } from "../../utils/files";
import {
  dropSession,
  readSession,
  requireSiteOrigin,
  revokeTokens,
  sessionCookie,
  sessionPassword,
} from "../../utils/session";

/** Signs the browser out: removes the cookie, then asks Discord to retire the tokens. */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  // Checked first, so another site cannot use up a visitor's allowance.
  const origin = requireSiteOrigin(event);
  rateLimit(`session:${event.node.req.socket.remoteAddress ?? "unknown"}`, 60);
  const config = useRuntimeConfig(event);
  const saved = await readSession(
    event,
    sessionPassword(config.sessionSecret, config.discordClientSecret),
  );
  if (getCookie(event, sessionCookie)) dropSession(event, origin);
  if (saved && config.discordClientSecret) {
    await revokeTokens(
      {
        clientId: config.public.discordClientId,
        clientSecret: config.discordClientSecret,
      },
      saved.refresh,
    );
  }
  return { signed_out: true };
});
