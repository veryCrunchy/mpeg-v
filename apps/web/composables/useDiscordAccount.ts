/**
 * Website sign-in with Discord, for pages outside the Activity. The access
 * token stays in page memory: reloading the page signs you out.
 */
export function useDiscordAccount(returnPath: "/settings" | "/stats") {
  const config = useRuntimeConfig(),
    route = useRoute(),
    router = useRouter();
  const connected = ref(false),
    connecting = ref(false),
    failure = ref("");
  const available = Boolean(config.public.discordClientId);
  const key = "mpeg-v.sign-in";
  const requests = new AbortController();
  let accessToken = "";
  let disposed = false;

  function signIn() {
    if (!available) return;
    const state = crypto.randomUUID();
    const { code: _code, state: _state, error: _error, error_description: _detail, ...query } =
      route.query;
    // Only a random value and the page's own query are kept, never a token.
    sessionStorage.setItem(key, JSON.stringify({ state, query }));
    const url = new URL("https://discord.com/oauth2/authorize");
    url.search = new URLSearchParams({
      client_id: config.public.discordClientId,
      response_type: "code",
      scope: "identify guilds",
      redirect_uri: `${location.origin}${returnPath}`,
      state,
      prompt: "none",
    }).toString();
    location.assign(url);
  }
  /** Finishes a sign-in when Discord has sent the visitor back with a code. */
  async function complete() {
    const { code, state, error } = route.query;
    if (!code && !error) return;
    let saved: { state?: string; query?: Record<string, string> } | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    } catch { /* Treated as an expired sign-in below. */ }
    sessionStorage.removeItem(key);
    // Take the one-time code out of the address bar before doing anything else.
    await router.replace({ path: returnPath, query: saved?.query ?? {} });
    if (error || typeof code !== "string" || !saved?.state || saved.state !== state) {
      failure.value = "Discord sign-in was cancelled or expired. Try again.";
      return;
    }
    connecting.value = true;
    try {
      const response = await fetch("/api/discord/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          redirectUri: `${location.origin}${returnPath}`,
        }),
        signal: AbortSignal.any([requests.signal, AbortSignal.timeout(15_000)]),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || typeof body.access_token !== "string") {
        throw new Error(body.statusMessage || "Discord sign-in failed. Try again.");
      }
      if (disposed) return;
      accessToken = body.access_token;
      connected.value = true;
    } catch (cause) {
      if (!disposed) failure.value = (cause as Error).message;
    } finally {
      connecting.value = false;
    }
  }
  function signOut() {
    accessToken = "";
    connected.value = false;
  }
  /** Calls one of this site's API routes, signed in when a token is held. */
  async function api(path: string, method = "GET", body?: unknown) {
    const response = await fetch(path, {
      method,
      headers: {
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([requests.signal, AbortSignal.timeout(30_000)]),
    });
    if (response.status === 401 && accessToken) signOut();
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(
        data.statusMessage || "This could not be loaded. Try again shortly.",
      );
    }
    return data;
  }
  onBeforeUnmount(() => {
    disposed = true;
    requests.abort();
    accessToken = "";
  });
  return { available, connected, connecting, failure, signIn, signOut, complete, api };
}
