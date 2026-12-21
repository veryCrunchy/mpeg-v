import {
  type GuildChannelChanges,
  type GuildChannelSettings,
  resolveChannelSettings,
} from "../../web/utils/core/channelSettings.ts";
import { validDiscordId } from "../../web/utils/core/audioVideo.ts";
import { workerJson } from "utils/worker.ts";

export function channelSettingsRequest(
  guildId: string,
  changes?: GuildChannelChanges,
): Promise<GuildChannelSettings> {
  if (!validDiscordId(guildId)) throw new Error("Invalid server.");
  return workerJson(
    `/channel-settings/${guildId}`,
    changes ? "PATCH" : "GET",
    changes && { changes },
    "Saved settings are unavailable. Try again later.",
  );
}

interface AutoMessage {
  guildId?: string;
  channelId: string;
  channel(): Promise<{ isThread(): boolean; parentId?: string | null }>;
}
/**
 * Whether audio posted in this message's channel is converted without a command.
 * Threads follow their parent channel. Any failure throws, so the caller stays
 * silent instead of converting where a server turned it off.
 */
export async function autoConvertEnabled(
  message: AutoMessage,
  load: typeof channelSettingsRequest = channelSettingsRequest,
): Promise<boolean> {
  if (!message.guildId) return true;
  const settings = await load(message.guildId);
  const ids = [message.channelId];
  if (
    Object.keys(settings.channels).length &&
    settings.channels[message.channelId]?.autoConvert === undefined
  ) {
    const channel = await message.channel();
    if (channel.isThread() && channel.parentId) ids.push(channel.parentId);
  }
  return resolveChannelSettings(settings, ids).autoConvert;
}
