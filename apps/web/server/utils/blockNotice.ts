/**
 * The notice a blocked account, or the owner of a blocked server, gets from
 * the bot: what happened, what stops working and how to ask for a review.
 * Sent with the bot token, so it needs no gateway connection.
 */

const API = "https://discord.com/api/v10";
const COMPONENTS_V2 = 1 << 15;
const ERROR_COLOUR = 0xef4444;
export const SUPPORT_SERVER = "https://discord.gg/UeZ3KEbUUm";

export interface BlockNoticeResult {
  /** Where the notice went: a direct message, the server's moderator channel, or nowhere. */
  sent: "dm" | "channel" | "none";
  /** Why it went nowhere, in words for the admin. */
  why?: string;
}
type Fetcher = typeof fetch;

/** What an admin typed for the person: one line, no longer than a message can spare. */
export function noticeNote(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 300) : "";
}
/** A name someone else chose, shown as written and not as formatting. */
const literal = (value: string) => value.replace(/([\\`*_~|>#[\]()])/g, "\\$1");

/** The card itself, as Discord's components. */
export function blockCard(input: {
  scope: "user" | "guild";
  id: string;
  /** The server's name, for a server. */
  name?: string;
  note?: string;
  site: string;
  /** For a server: whether this is the moderator channel, the owner not having been reached. */
  inChannel?: boolean;
}): unknown[] {
  const name = literal((input.name ?? "").replace(/\s+/g, " ").trim().slice(0, 100));
  const note = noticeNote(input.note);
  const lines = input.scope === "user"
    ? [
      "### Your account can no longer use MPEG-V",
      "The operator of MPEG-V has blocked this account for breaking the terms of service. Commands, conversions, file sharing and shared rooms no longer work for it.",
      note ? `**Reason given:** ${note}` : "",
      `If you think this is a mistake, ask for a review in the support server and give your user ID: \`${input.id}\``,
    ]
    : [
      `### MPEG-V is blocked in ${name || "your server"}`,
      "The operator of MPEG-V has blocked this server for breaking the terms of service. The bot no longer works there, for anyone.",
      note ? `**Reason given:** ${note}` : "",
      `If you think this is a mistake, ask for a review in the support server and give the server ID: \`${input.id}\``,
      input.inChannel
        ? "-# Posted here because the server's owner could not be reached by direct message."
        : "-# You are told because you own the server.",
    ];
  const site = input.site.replace(/\/+$/, "");
  return [{
    type: 17,
    accent_color: ERROR_COLOUR,
    components: [
      { type: 10, content: lines.filter(Boolean).join("\n") },
      {
        type: 1,
        components: [
          { type: 2, style: 5, label: "Ask for a review", url: SUPPORT_SERVER },
          ...(/^https:\/\//.test(site)
            ? [{ type: 2, style: 5, label: "Terms of service", url: `${site}/terms` }]
            : []),
        ],
      },
    ],
  }];
}

async function call(
  token: string,
  path: string,
  fetcher: Fetcher,
  body?: unknown,
): Promise<{ status: number; data?: Record<string, unknown> }> {
  try {
    const response = await fetcher(`${API}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bot ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => undefined);
    return { status: response.status, data: data && typeof data === "object" ? data : undefined };
  } catch {
    return { status: 0 };
  }
}
const message = (components: unknown[]) => ({
  flags: COMPONENTS_V2,
  components,
  allowed_mentions: { parse: [] },
});
const id = (value: unknown) => (typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) ? value : undefined);

/** Sends one account a direct message. False when Discord would not deliver it. */
async function direct(token: string, userId: string, components: unknown[], fetcher: Fetcher) {
  const channel = await call(token, "/users/@me/channels", fetcher, { recipient_id: userId });
  const channelId = id(channel.data?.id);
  if (channel.status !== 200 || !channelId) return false;
  const sent = await call(token, `/channels/${channelId}/messages`, fetcher, message(components));
  return sent.status === 200;
}

/**
 * Tells a blocked account, or a blocked server's owner. A server whose owner
 * takes no direct messages is told in its moderator channel, the one Discord
 * calls community updates, when it has one the bot may write in. Never throws:
 * a notice that cannot be delivered does not undo the block.
 */
export async function sendBlockNotice(
  token: string,
  input: { scope: "user" | "guild"; id: string; note?: string; site: string },
  fetcher: Fetcher = fetch,
): Promise<BlockNoticeResult> {
  if (!token) return { sent: "none", why: "The website has no bot token." };
  if (input.scope === "user") {
    return await direct(token, input.id, blockCard(input), fetcher)
      ? { sent: "dm" }
      : { sent: "none", why: "The account takes no direct messages from the bot." };
  }
  const guild = await call(token, `/guilds/${input.id}`, fetcher);
  if (guild.status !== 200 || !guild.data) {
    return {
      sent: "none",
      why: guild.status === 403 || guild.status === 404
        ? "The bot is not in that server."
        : "Discord did not answer.",
    };
  }
  const name = typeof guild.data.name === "string" ? guild.data.name : undefined;
  const owner = id(guild.data.owner_id);
  if (owner && await direct(token, owner, blockCard({ ...input, name }), fetcher)) {
    return { sent: "dm" };
  }
  const channel = id(guild.data.public_updates_channel_id);
  if (channel) {
    const sent = await call(
      token,
      `/channels/${channel}/messages`,
      fetcher,
      message(blockCard({ ...input, name, inChannel: true })),
    );
    if (sent.status === 200) return { sent: "channel" };
  }
  return {
    sent: "none",
    why: "The server's owner takes no direct messages from the bot, and it has no moderator channel the bot can write in.",
  };
}

/** What became of the notice, as a sentence for the admin. */
export function noticeOutcome(scope: "user" | "guild", result: BlockNoticeResult | undefined): string {
  if (!result) return "No notice was sent.";
  if (result.sent === "dm") {
    return scope === "user" ? "It was told by direct message." : "Its owner was told by direct message.";
  }
  if (result.sent === "channel") {
    return "Its owner could not be reached, so the notice went to the server's moderator channel.";
  }
  return `No notice was delivered. ${result.why ?? ""}`.trim();
}
