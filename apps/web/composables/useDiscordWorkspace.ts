import type { DiscordSDK } from "@discord/embedded-app-sdk";

/**
 * Discord's connection, one for as long as this site stays loaded in the
 * Activity's frame. Discord closes the Activity when it is told a connection
 * was closed, so moving from one of this site's pages to another must not end
 * it: the next page takes the connection and its sign-in over as they are.
 */
interface Link {
  sdk?: DiscordSDK;
  accessToken: string;
  preparation?: Promise<void>;
  signing?: Promise<void>;
}
const kept: Link = { accessToken: "" };

export function useDiscordWorkspace() {
  const config = useRuntimeConfig();
  const guildId = ref(""),
    channelId = ref("");
  const connected = ref(false),
    connecting = ref(false),
    sharing = ref(false);
  // Nothing is ever kept while a page is drawn on the server.
  const held: Link = import.meta.client ? kept : { accessToken: "" };
  let disposed = false;
  const requests = new AbortController();
  /** Where this Activity runs, as the connection knows it. */
  function placed() {
    guildId.value = held.sdk?.guildId ?? "";
    channelId.value = held.sdk?.channelId ?? "";
  }
  async function prepare() {
    held.preparation ??= (async () => {
      if (!config.public.discordClientId) {
        throw new Error(
          "Discord sharing is unavailable. You can still convert and download files.",
        );
      }
      if (!held.sdk) {
        const { DiscordSDK } = await import("@discord/embedded-app-sdk");
        held.sdk = new DiscordSDK(config.public.discordClientId);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          held.sdk.ready(),
          new Promise((_, reject) => {
            timer = setTimeout(() =>
              reject(
                new Error(
                  "Open the toolbox from Discord's App Launcher to connect.",
                ),
              ), 12_000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    })();
    try {
      await held.preparation;
      if (!disposed) placed();
    } catch (error) {
      held.sdk?.close(1000, "Connection failed");
      held.sdk = undefined;
      held.preparation = undefined;
      throw error;
    }
  }
  async function check(response: Response) {
    if (response.ok) return response.json();
    const body = await response.json().catch(() => ({}));
    throw new Error(
      (typeof body.statusMessage === "string" && body.statusMessage) ||
        (typeof body.error === "string" && body.error) ||
        `This request failed (${response.status}). Try again.`,
    );
  }
  async function connect() {
    if (connecting.value || disposed) return;
    connecting.value = true;
    try {
      await prepare();
      if (disposed) return;
      // A page that follows another in the same Activity takes its sign-in
      // over. Discord is asked once, however many pages wait for the answer.
      if (!held.accessToken) {
        await (held.signing ??= signIn().finally(() => {
          held.signing = undefined;
        }));
      }
      if (disposed || !held.accessToken) return;
      connected.value = true;
    } finally {
      connecting.value = false;
    }
  }
  // Not tied to the page that started it: the page after it can use the result.
  async function signIn() {
    const { code } = await held.sdk!.commands.authorize({
      client_id: config.public.discordClientId,
      response_type: "code",
      prompt: "none",
      state: crypto.randomUUID(),
      scope: ["identify", "guilds"],
    });
    const result = await check(
      await fetch("/api/discord/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
        signal: AbortSignal.timeout(15_000),
      }),
    );
    await held.sdk!.commands.authenticate({ access_token: result.access_token });
    held.accessToken = result.access_token;
  }
  async function share(blob: Blob) {
    if (!held.sdk || !connected.value) {
      throw new Error("Connect to Discord to share this file.");
    }
    sharing.value = true;
    try {
      const response = await fetch("/api/discord/share", {
        method: "POST",
        body: blob,
        headers: {
          Authorization: `Bearer ${held.accessToken}`,
          "Content-Type": blob.type,
        },
        signal: AbortSignal.any([requests.signal, AbortSignal.timeout(60_000)]),
      });
      if (response.status === 401) {
        held.accessToken = "";
        connected.value = false;
      }
      const { url } = await check(response);
      if (disposed) return;
      await held.sdk.commands.openShareMomentDialog({ mediaUrl: url });
    } finally {
      sharing.value = false;
    }
  }
  const several = (blob: Blob, name: string, also: { blob: Blob; name: string }[]) => {
    const form = new FormData();
    for (const file of [{ blob, name }, ...also]) form.append("file", file.blob, file.name);
    return form;
  };
  // Why posting to chat last failed, kept so the same file is not uploaded
  // twice every time. A private chat never changes; the rest may be fixed.
  let unsendable: { reason: string; until: number } | undefined;
  const DEFAULT_SEND_BYTES = 10 * 1024 * 1024;
  let limit: { bytes: number; until: number } | undefined;
  /**
   * How much one message may carry in the channel this Activity runs in.
   * Discord allows more in boosted servers. Where it cannot be found out, the
   * answer is what every server allows.
   */
  async function sendLimit(): Promise<number> {
    if (limit && limit.until > Date.now()) return limit.bytes;
    if (!held.sdk || !connected.value) return DEFAULT_SEND_BYTES;
    try {
      const answer = await api(`/api/discord/send?instanceId=${encodeURIComponent(held.sdk.instanceId)}`);
      const bytes = Number(answer?.bytes);
      if (!Number.isSafeInteger(bytes) || bytes < 1) return DEFAULT_SEND_BYTES;
      limit = { bytes, until: Date.now() + 60_000 };
      return bytes;
    } catch {
      return DEFAULT_SEND_BYTES;
    }
  }
  /**
   * Posts the file straight into the channel this Activity runs in, with any
   * further files in the same message. Resolves with `sent: false` and a
   * reason when that cannot work here, so the caller can open the share dialog
   * instead; other failures throw a showable message.
   */
  async function send(
    blob: Blob,
    name: string,
    also: { blob: Blob; name: string }[] = [],
  ): Promise<{ sent: true; link: string } | { sent: false; reason: string }> {
    if (!held.sdk || !connected.value) {
      throw new Error("Connect to Discord to send this file.");
    }
    if (unsendable && unsendable.until > Date.now()) {
      return { sent: false, reason: unsendable.reason };
    }
    sharing.value = true;
    try {
      const response = await fetch(
        `/api/discord/send?instanceId=${encodeURIComponent(held.sdk.instanceId)}&name=${
          encodeURIComponent(name)
        }`,
        {
          method: "POST",
          body: also.length ? several(blob, name, also) : blob,
          headers: {
            Authorization: `Bearer ${held.accessToken}`,
            // The server works the real type out from the bytes. A form
            // names its own type.
            ...(also.length ? {} : { "Content-Type": "application/octet-stream" }),
          },
          signal: AbortSignal.any([requests.signal, AbortSignal.timeout(90_000)]),
        },
      );
      if (response.status === 401) {
        held.accessToken = "";
        connected.value = false;
      }
      if (response.status === 409) {
        const body = await response.json().catch(() => ({}));
        const reason = typeof body?.data?.reason === "string"
          ? body.data.reason as string
          : "unavailable";
        unsendable = {
          reason,
          until: reason === "dm" ? Infinity : Date.now() + 60_000,
        };
        return { sent: false, reason };
      }
      const { link } = await check(response);
      return { sent: true, link: String(link) };
    } finally {
      sharing.value = false;
    }
  }
  /**
   * Asks people into this Activity with Discord's own dialogs: an invite to
   * the channel in a server, and a link that launches the Activity in a
   * private chat or where the person may not invite. Resolves with a sentence
   * to show when neither could be opened, and with nothing otherwise. `room`
   * is an invite code from the server: the link carries it, so whoever follows
   * the link lands in the room it was sent from.
   */
  async function invite(room = ""): Promise<string> {
    if (!held.sdk || !connected.value) return "Connect to Discord first.";
    if (held.sdk.guildId) {
      try {
        await held.sdk.commands.openInviteDialog();
        return "";
      } catch { /* Not allowed to invite here. A link still works. */ }
    }
    try {
      await held.sdk.commands.shareLink({
        message: "Join me in MPEG-V.",
        ...(room ? { custom_id: room } : {}),
      });
      return "";
    } catch {
      return "Inviting did not work here. Run /activity with invite in chat instead.";
    }
  }
  /** Calls one of this site's signed-in API routes with the in-memory token. */
  async function api(path: string, method = "GET", body?: unknown) {
    if (!connected.value || disposed) {
      throw new Error("Connect to Discord first.");
    }
    const response = await fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${held.accessToken}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.any([requests.signal, AbortSignal.timeout(30_000)]),
    });
    if (response.status === 401) {
      held.accessToken = "";
      connected.value = false;
    }
    return check(response);
  }
  /**
   * Like `api`, for signed-in routes that answer with a file instead of JSON.
   * The caller reads the response; the token itself never leaves this composable.
   */
  async function request(path: string, timeout = 150_000) {
    if (!connected.value || disposed) {
      throw new Error("Connect to Discord first.");
    }
    const response = await fetch(path, {
      headers: { Authorization: `Bearer ${held.accessToken}` },
      signal: AbortSignal.any([requests.signal, AbortSignal.timeout(timeout)]),
    });
    if (response.status === 401) {
      held.accessToken = "";
      connected.value = false;
    }
    return response;
  }
  function preferences(method = "GET", body?: unknown) {
    if (!connected.value || disposed) {
      return Promise.reject(new Error("Connect to Discord to save preferences."));
    }
    return api(
      `/api/preferences${
        guildId.value ? `?guildId=${encodeURIComponent(guildId.value)}` : ""
      }`,
      method,
      body,
    );
  }
  // The page before this one may have left a connection that is signed in.
  if (held.sdk && held.accessToken) {
    placed();
    connected.value = true;
  }
  onBeforeUnmount(() => {
    // The connection itself is left open: closing it would close the Activity.
    disposed = true;
    requests.abort();
    connected.value = false;
  });
  /** Posts a file to one of this site's signed-in routes. The caller reads the response. */
  async function upload(path: string, body: Blob, signal?: AbortSignal) {
    if (!connected.value || disposed) {
      throw new Error("Connect to Discord first.");
    }
    const response = await fetch(path, {
      method: "POST",
      body,
      headers: {
        Authorization: `Bearer ${held.accessToken}`,
        "Content-Type": "application/octet-stream",
      },
      signal: AbortSignal.any([
        requests.signal,
        AbortSignal.timeout(120_000),
        ...(signal ? [signal] : []),
      ]),
    });
    if (response.status === 401) {
      held.accessToken = "";
      connected.value = false;
    }
    return response;
  }

  return {
    connected,
    connecting,
    sharing,
    connect,
    share,
    send,
    sendLimit,
    invite,
    upload,
    prepare,
    guildId,
    channelId,
    preferences,
    api,
    request,
  };
}
