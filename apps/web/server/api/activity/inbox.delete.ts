import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import { serviceJson } from "../../utils/service";

/** Forgets collected files early, once the workspace has them or gave up. */
export default defineEventHandler(async (event) => {
  const identity = await discordIdentity(event);
  rateLimit(`activity-inbox:${identity.id}`, 20);
  const id = getQuery(event).id;
  if (typeof id !== "string" || !/^[a-f\d-]{36}$/i.test(id)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  const config = useRuntimeConfig(event);
  return serviceJson<{ removed: boolean }>(
    config.preferencesUrl,
    config.preferencesToken,
    `/pending-open/${identity.id}/${id.toLowerCase()}`,
    "DELETE",
  );
});
