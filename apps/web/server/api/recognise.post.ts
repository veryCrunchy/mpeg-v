import { discordIdentity } from "../utils/discord";
import { readBoundedBody, withUserJob } from "../utils/files";
import { recogniseUpload, songAllowance } from "../utils/recognise";
import { requestOrigin } from "../utils/usage";
import { SONG_UPLOAD_BYTES } from "../../utils/core/song";

/**
 * Names the song in one uploaded audio or video file. The services behind it
 * are shared and ask callers to go easy, so it is only for people signed in
 * with Discord: on the website or in the Activity, both of which send the same
 * kind of access token. Each account has a small allowance, and one file is
 * listened to at a time.
 */
export default defineEventHandler(async (event) => {
  // Answers 401 without a valid sign-in for this Discord app.
  const user = await discordIdentity(event);
  // Checked before the file is read, so a refusal costs no upload.
  songAllowance.check(user.id);
  return withUserJob(user.id, async () => {
    const config = useRuntimeConfig(event);
    const bytes = await readBoundedBody(event, SONG_UPLOAD_BYTES);
    const controller = new AbortController();
    const cancel = () => {
      if (!event.node.res.writableFinished) controller.abort();
    };
    event.node.res.once("close", cancel);
    try {
      songAllowance.count(user.id);
      // The worker checks the block list and records the job for this account.
      return await recogniseUpload({
        base: config.conversionUrl || config.preferencesUrl,
        token: config.conversionUrl
          ? config.conversionToken
          : config.preferencesToken,
        userId: user.id,
        origin: requestOrigin(event),
        name: getQuery(event).name,
        bytes,
        signal: controller.signal,
      });
    } finally {
      event.node.res.off("close", cancel);
    }
  });
});
