import { createEvent } from "seyfert";
import { channelSettingsRequest } from "utils/channelSettings.ts";

export default createEvent({
  data: { name: "channelDelete" },
  async run(channel) {
    // Drop the deleted channel's override so stale rows do not accumulate.
    const guildId = "guildId" in channel ? channel.guildId : undefined;
    if (!guildId) return;
    try {
      const settings = await channelSettingsRequest(guildId);
      if (settings.channels[channel.id]) {
        await channelSettingsRequest(guildId, {
          channels: { [channel.id]: { autoConvert: null } },
        });
      }
    } catch { /* The web settings page removes leftovers too. */ }
  },
});
