/**
 * What the bot asks Discord's gateway for. Reading what people post (their
 * attachments included) is a privilege Discord grants per application, and a
 * bot that asks for it without having it is refused the connection outright.
 * So the bot looks up what its application has been granted and asks for no
 * more than that.
 */

import { flagValue } from "./flags.ts";

// Application flags: full access once verified, and the limited form small bots get.
const MESSAGE_CONTENT = 1 << 18, MESSAGE_CONTENT_LIMITED = 1 << 19;

/**
 * Whether this application may read message content. DISCORD_MESSAGE_CONTENT
 * settles it when set to true or false; otherwise Discord is asked. No
 * clear answer counts as no: the bot starts either way.
 */
export async function messageContentGranted(
  token: string,
  fetcher: typeof fetch = fetch,
  choice = Deno.env.get("DISCORD_MESSAGE_CONTENT"),
): Promise<boolean> {
  const chosen = flagValue(choice);
  if (chosen === true) return true;
  if (chosen === false || !token) return false;
  try {
    const response = await fetcher("https://discord.com/api/v10/applications/@me", {
      headers: { Authorization: `Bot ${token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return false;
    }
    const flags = Number((await response.json())?.flags);
    return Number.isSafeInteger(flags) &&
      (flags & (MESSAGE_CONTENT | MESSAGE_CONTENT_LIMITED)) !== 0;
  } catch {
    return false;
  }
}

export type Intent = "Guilds" | "GuildVoiceStates" | "GuildMessages" | "MessageContent";
export const intentsFor = (messageContent: boolean): Intent[] => [
  "Guilds",
  "GuildVoiceStates",
  "GuildMessages",
  ...(messageContent ? ["MessageContent" as const] : []),
];

let reading = true;
/** Set once at start, from what the application was granted. */
export function setMessageContent(granted: boolean) {
  reading = granted;
}
/**
 * Whether posted files are visible to the bot. Without it, Discord only shows
 * the bot a message's attachments when the message mentions the bot.
 */
export const readsMessages = () => reading;
