import { readBoundedBody, rateLimit } from "../../utils/files";
import {
  sessionPassword,
  siteOrigin,
  tokensFrom,
  writeSession,
} from "../../utils/session";
import { SIGN_IN_PATH } from "../../../utils/signIn";

export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  rateLimit(`token:${event.node.req.socket.remoteAddress ?? "unknown"}`, 30);
  const config = useRuntimeConfig(event);
  if (!config.public.discordClientId || !config.discordClientSecret)
    throw createError({
      statusCode: 503,
      statusMessage: "Discord connection is unavailable.",
    });
  let body: unknown;
  try {
    body = JSON.parse((await readBoundedBody(event, 2048)).toString("utf8"));
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid sign-in request.",
    });
  }
  const code = (body as { code?: unknown } | null)?.code;
  if (typeof code !== "string" || !/^[A-Za-z0-9._~\-]{1,1024}$/.test(code))
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid sign-in request.",
    });
  // The website signs in with a redirect, always to the same address; the
  // Activity's SDK flow sends none. Discord also checks this against the
  // application's registered redirects.
  const redirect = (body as { redirectUri?: unknown }).redirectUri;
  const origin = getHeader(event, "origin");
  if (
    redirect !== undefined &&
    (typeof redirect !== "string" || !origin ||
      redirect !== `${origin}${SIGN_IN_PATH}`)
  )
    throw createError({
      statusCode: 400,
      statusMessage: "Invalid sign-in request.",
    });
  const response = await fetch("https://discord.com/api/oauth2/token", {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.public.discordClientId,
      client_secret: config.discordClientSecret,
      grant_type: "authorization_code",
      code,
      ...(typeof redirect === "string" ? { redirect_uri: redirect } : {}),
    }),
  });
  if (!response.ok)
    throw createError({
      statusCode: 401,
      statusMessage: "Discord sign-in expired. Please connect again.",
    });
  const token = await response.json();
  if (typeof token.access_token !== "string")
    throw createError({
      statusCode: 503,
      statusMessage: "Discord sign-in could not be completed.",
    });
  // The client secret and the refresh token never reach the page.
  if (typeof redirect !== "string") return { access_token: token.access_token };
  // Website sign-in only: keep it in a sealed cookie that page scripts cannot
  // read. The Activity runs in a frame inside Discord and gets no cookie.
  const password = sessionPassword(
      config.sessionSecret,
      config.discordClientSecret,
    ),
    site = siteOrigin(event),
    tokens = tokensFrom(token);
  let stored = false;
  if (password && site && tokens) {
    try {
      await writeSession(event, password, site, tokens);
      stored = true;
    } catch { /* Signed in for this page view only. */ }
  }
  return { access_token: token.access_token, stored };
});
