import { readBoundedBody, withUserJob, mediaType } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import { recordAction } from "../../utils/usage";

export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  return withUserJob(user.id, async () => {
    const config = useRuntimeConfig(event);
    const bytes = await readBoundedBody(event, 10 * 1024 * 1024);
    const type = mediaType(bytes);
    if (!type)
      throw createError({
        statusCode: 415,
        statusMessage: "Choose a converted image or MP4 to share.",
      });
    const extension = type === "image/jpeg" ? "jpg" : type.split("/")[1];
    const started = Date.now();
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(bytes)], { type }),
      `mpeg-v.${extension}`,
    );
    const response = await fetch(
      `https://discord.com/api/v10/applications/${config.public.discordClientId}/attachment`,
      {
        method: "POST",
        headers: { Authorization: user.authorization },
        body: form,
        signal: AbortSignal.timeout(30_000),
      },
    );
    // Failures answer 503, not 502: the proxies in front of this site replace
    // a 502 with their own page, and the message below would never arrive.
    if (!response.ok) {
      console.warn(`Discord refused a shared file with status ${response.status}.`);
      throw createError({
        statusCode: response.status === 413 ? 413 : 503,
        statusMessage:
          "Discord could not accept this file. Try a smaller file or download it.",
      });
    }
    // Discord answers { attachment: { url } }.
    const answer = await response.json().catch(() => null);
    const url = answer?.attachment?.url ?? answer?.url;
    if (typeof url !== "string" || !url.startsWith("https://cdn.discordapp.com/")) {
      console.warn("Discord accepted a shared file but sent no usable address.");
      throw createError({
        statusCode: 503,
        statusMessage: "Discord did not return a shareable file.",
      });
    }
    // Counted like a job the bot ran: the kind of file and its size, no name.
    void recordAction(config, {
      tool: "send",
      userId: user.id,
      // Discord's share dialog only exists inside an Activity.
      origin: "activity",
      format: extension,
      milliseconds: Date.now() - started,
      inputSize: bytes.length,
      outputSize: bytes.length,
    });
    return { url };
  });
});
