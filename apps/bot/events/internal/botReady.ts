import { createEvent } from "seyfert";
import { prepareServiceEmojis } from "utils/serviceEmojis.ts";
import { resumeVoiceTranslationSessions } from "utils/voiceTranslation.ts";

export default createEvent({
  data: { name: "botReady" },
  run(user, client) {
    client.logger.info(
      `All workers and shards of ${user.username} are ready`,
    );
    // The logos on the song card's buttons. Cards work without them.
    void prepareServiceEmojis(
      client.emojis.application,
      undefined,
      (message) => client.logger.warn(message),
    );
    setTimeout(() => {
      void resumeVoiceTranslationSessions(client);
    }, 3_000);
  },
});
