import { readBoundedBody, withUserJob } from "../../utils/files";
import { discordIdentity } from "../../utils/discord";
import {
  blockCheck,
  describeFile,
  postFile,
  type PostedFile,
  postingTarget,
} from "../../utils/channelPost";
import { uniqueNames } from "../../../utils/core/tools";
import { recordAction } from "../../utils/usage";
import { fileFormat } from "../../../utils/core/metrics";

/** How many files one message carries at most: a picture and what it was made from. */
const MOST_FILES = 4;
const unsendable = () =>
  createError({
    statusCode: 415,
    statusMessage: "This kind of file cannot be sent to chat. Download it instead.",
  });

/**
 * Posts a result file into the channel the person's Activity is running in,
 * as a message from the bot. The body is the file itself, named by `name`, or
 * a form with a few `file` fields that all go into the one message. Answers
 * 409 with `data.reason` when that cannot work here and the browser should
 * open Discord's share dialog instead.
 */
export default defineEventHandler(async (event) => {
  const user = await discordIdentity(event);
  return withUserJob(user.id, async () => {
    const config = useRuntimeConfig(event);
    const query = getQuery(event);
    // Checked before the file is read, so a refusal costs no upload to Discord.
    const target = await postingTarget(query.instanceId, user.id, {
      botToken: config.discordBotToken,
      applicationId: config.public.discordClientId,
      blocked: blockCheck(config.preferencesUrl, config.preferencesToken),
    });
    const type = getHeader(event, "content-type") ?? "";
    const form = /^multipart\/form-data\b/i.test(type);
    // A form adds a little around its files; they are weighed again below.
    const bytes = await readBoundedBody(event, target.uploadBytes + (form ? 64 * 1024 : 0));
    let parts: { bytes: Uint8Array; name: unknown }[] = [{ bytes, name: query.name }];
    if (form) {
      const fields = await new Response(new Uint8Array(bytes), { headers: { "content-type": type } })
        .formData().catch(() => null);
      const sent = (fields?.getAll("file") ?? []).filter((value): value is File =>
        typeof value !== "string"
      );
      if (!sent.length || sent.length > MOST_FILES) {
        throw createError({ statusCode: 400, statusMessage: "Choose a file first." });
      }
      parts = await Promise.all(sent.map(async (file) => ({
        bytes: new Uint8Array(await file.arrayBuffer()),
        name: file.name,
      })));
    }
    if (parts.reduce((sum, part) => sum + part.bytes.length, 0) > target.uploadBytes) {
      throw createError({ statusCode: 413, statusMessage: "This file is too large." });
    }
    // The names and types sent by the browser are only a suggestion.
    const files: PostedFile[] = [];
    for (const part of parts) {
      const file = part.bytes.length ? describeFile(part.bytes, part.name) : undefined;
      if (!file) throw unsendable();
      files.push({ ...file, bytes: part.bytes });
    }
    const names = uniqueNames(files.map((file) => file.name));
    files.forEach((file, index) => (file.name = names[index]!));
    const started = Date.now();
    const posted = await postFile(config.discordBotToken, target, user.id, files);
    // Counted like a job the bot ran: the kind of file and the size, no name.
    const size = files.reduce((sum, file) => sum + file.bytes.length, 0);
    void recordAction(config, {
      tool: "send",
      userId: user.id,
      guildId: target.guildId,
      channelId: target.channelId,
      // Only an Activity has a channel to post into.
      origin: "activity",
      format: fileFormat(files[0]!.name),
      milliseconds: Date.now() - started,
      inputSize: size,
      outputSize: size,
    });
    return posted;
  });
});
