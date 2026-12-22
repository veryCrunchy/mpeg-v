import { discordIdentity } from "../utils/discord";
import { rateLimit, readBoundedBody } from "../utils/files";
import { serviceJson } from "../utils/service";
import { reportDeviceRun } from "../utils/usage";
import {
  type DeviceRun,
  type MetricOptions,
  validateDeviceRun,
} from "../../utils/core/metrics";

/**
 * Recording of tools that run on the person's own device. Only for people
 * signed in with Discord, and not for accounts that switched it off.
 *
 * GET   whether this account has it on: `{ deviceTools }`. The page asks this
 *       before it reports anything, so nothing about a run leaves the device
 *       of someone who has it off.
 * POST  one finished run: which tool, the kind of file, sizes and timings.
 *       Never a file name and never content. The worker reads the account's
 *       choice itself and takes no page's word for it. Answers
 *       `{ recorded, deviceTools }`.
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  if (event.method !== "GET" && event.method !== "POST") {
    throw createError({ statusCode: 405, statusMessage: "Unsupported method." });
  }
  // Answers 401 without a valid sign-in for this Discord app.
  const user = await discordIdentity(event);
  rateLimit(`usage:${user.id}`, 60);
  const config = useRuntimeConfig(event);
  if (event.method === "GET") {
    const { options } = await serviceJson<{ options: MetricOptions }>(
      config.preferencesUrl,
      config.preferencesToken,
      `/metrics/user/${user.id}?options=1`,
    );
    return { deviceTools: options.deviceTools === true };
  }
  let run: DeviceRun;
  try {
    run = validateDeviceRun(
      JSON.parse((await readBoundedBody(event, 1024)).toString("utf8")),
    );
  } catch (error) {
    if (isError(error)) throw error;
    throw createError({ statusCode: 400, statusMessage: "Invalid usage report." });
  }
  const answer = await reportDeviceRun(config, user.id, run);
  return {
    recorded: answer.recorded === true,
    deviceTools: answer.deviceTools === true,
  };
});
