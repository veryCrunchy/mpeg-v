import { forgetUsageChoice } from "~/utils/usageChoice";
import { SIGN_IN_PATH, signInNote, signInReturn } from "~/utils/signIn";

// What the sign-in page hands to the page the visitor returns to: the token it
// was given, or why there is none. Held in memory for the few moments the
// change of page takes, and never on the server.
let carried: { token?: string; failure?: string } = {};

/**
 * Website sign-in with Discord, for pages outside the Activity. The server
 * keeps the sign-in in a sealed cookie that scripts cannot read; this page only
 * ever holds the current access token, in memory.
 *
 * Every page signs in through the one address `/signin`, which sends the
 * visitor back to where they were.
 */
export function useDiscordAccount() {
  const config = useRuntimeConfig(),
    route = useRoute(),
    router = useRouter();
  const connected = ref(false),
    connecting = ref(false),
    ready = ref(false),
    failure = ref("");
  const available = Boolean(config.public.discordClientId);
  const key = "mpeg-v.sign-in";
  // Says only that this browser has signed in before, so visitors who never
  // did are not sent to the session route. It holds no token.
  const mark = "mpeg-v.signed-in";
  const requests = new AbortController();
  let accessToken = "";
  let disposed = false;
  let renewal: Promise<boolean> | undefined;

  function remember(value: boolean) {
    try {
      if (value) localStorage.setItem(mark, "1");
      else {
        localStorage.removeItem(mark);
        // What the last account chose about counting says nothing about the next.
        forgetUsageChoice(localStorage);
      }
    } catch { /* Storage is off: every visit asks the server instead. */ }
  }
  function remembered() {
    try {
      return localStorage.getItem(mark) === "1";
    } catch {
      return true;
    }
  }
  function forget() {
    accessToken = "";
    connected.value = false;
  }
  /**
   * Signs in from the stored cookie, without a trip to Discord. `fresh` asks
   * for a new token because the last one was refused.
   */
  function restore(fresh = false) {
    if (!available || disposed) return Promise.resolve(false);
    if (renewal) return renewal;
    const attempt = (async () => {
      try {
        const response = await fetch(
          `/api/discord/session${fresh ? "?refresh=1" : ""}`,
          {
            method: "POST",
            signal: AbortSignal.any([requests.signal, AbortSignal.timeout(15_000)]),
          },
        );
        const body = await response.json().catch(() => ({}));
        if (disposed || !response.ok) return false;
        if (typeof body.access_token !== "string") {
          remember(false);
          return false;
        }
        accessToken = body.access_token;
        connected.value = true;
        return true;
      } catch {
        return false;
      }
    })();
    renewal = attempt;
    void attempt.then(() => {
      if (renewal === attempt) renewal = undefined;
    });
    return attempt;
  }
  function signIn() {
    if (!available) return;
    const state = crypto.randomUUID();
    const { code: _code, state: _state, error: _error, error_description: _detail, ...query } =
      route.query;
    // Only a random value and where the visitor was are kept, never a token.
    sessionStorage.setItem(key, JSON.stringify(signInNote(state, route.path, query)));
    const url = new URL("https://discord.com/oauth2/authorize");
    url.search = new URLSearchParams({
      client_id: config.public.discordClientId,
      response_type: "code",
      scope: "identify guilds",
      redirect_uri: `${location.origin}${SIGN_IN_PATH}`,
      state,
      prompt: "none",
    }).toString();
    location.assign(url);
  }
  /**
   * Finishes a sign-in when Discord has sent the visitor back with a code,
   * then returns them to the page they started from. Only the sign-in page
   * calls this.
   */
  async function complete() {
    const { code, state, error } = route.query;
    let saved: { state?: string } | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
    } catch { /* Treated as an expired sign-in below. */ }
    sessionStorage.removeItem(key);
    // Take the one-time code out of the address bar before doing anything else.
    await router.replace({ path: SIGN_IN_PATH });
    const result: typeof carried = {};
    if (error || typeof code !== "string" || !saved?.state || saved.state !== state) {
      result.failure = "Discord sign-in was cancelled or expired. Try again.";
    } else {
      connecting.value = true;
      try {
        const response = await fetch("/api/discord/token", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code,
            redirectUri: `${location.origin}${SIGN_IN_PATH}`,
          }),
          signal: AbortSignal.timeout(15_000),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || typeof body.access_token !== "string") {
          throw new Error(body.statusMessage || "Discord sign-in failed. Try again.");
        }
        result.token = body.access_token;
        // A new sign-in may be another account: its choices are read afresh.
        try { forgetUsageChoice(localStorage); } catch { /* Nothing was kept. */ }
        remember(body.stored === true);
      } catch (cause) {
        result.failure = (cause as Error).message;
      } finally {
        connecting.value = false;
      }
    }
    carried = result;
    // Long enough for every part of the next page to pick it up, no longer.
    setTimeout(() => {
      if (carried === result) carried = {};
    }, 5_000);
    await router.replace(signInReturn(saved));
  }
  /**
   * Call once when the page mounts. Picks up the stored sign-in, or finishes
   * the one Discord has just sent back. `ready` turns true when it is settled.
   */
  async function start() {
    try {
      if (carried.token || carried.failure) {
        // Just back from the sign-in page.
        accessToken = carried.token ?? "";
        connected.value = Boolean(accessToken);
        failure.value = carried.failure ?? "";
      } else if (remembered()) {
        await restore();
      }
    } finally {
      ready.value = true;
    }
  }
  /** Signs out here and removes the stored sign-in from the server's cookie. */
  async function signOut() {
    const stored = remembered();
    forget();
    failure.value = "";
    if (!stored) return;
    try {
      const response = await fetch("/api/discord/session", {
        method: "DELETE",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error();
      remember(false);
    } catch {
      failure.value = "Sign-out did not finish. Reload and try again.";
    }
  }
  /** Calls one of this site's API routes, signed in when a token is held. */
  async function api(path: string, method = "GET", body?: unknown) {
    const send = () =>
      fetch(path, {
        method,
        headers: {
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any([requests.signal, AbortSignal.timeout(30_000)]),
      });
    const used = accessToken;
    let response = await send();
    if (response.status === 401 && used) {
      // The token was refused. Try once more with a new one, unless another
      // call has already fetched it, then give up.
      if (accessToken && accessToken !== used || await restore(true)) {
        await response.body?.cancel();
        response = await send();
      }
      if (response.status === 401) forget();
    }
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
  return {
    available,
    connected,
    connecting,
    ready,
    failure,
    signIn,
    signOut,
    restore,
    start,
    complete,
    api,
    /** The header for requests this page sends itself, such as an upload's pieces. Empty when signed out. */
    authorization: () => (accessToken ? `Bearer ${accessToken}` : ""),
  };
}
