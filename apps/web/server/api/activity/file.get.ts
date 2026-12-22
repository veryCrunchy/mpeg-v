import { discordIdentity } from "../../utils/discord";
import { rateLimit } from "../../utils/files";
import { serviceJson } from "../../utils/service";

const MAX_BYTES = 100 * 1024 * 1024;
const gone =
  "These files are no longer waiting. Use Open in MPEG-V on the message again.";
const failed = "Discord could not provide this file. Try again.";

/** Discord's own attachment hosts and paths only, checked again right before fetching. */
function attachmentUrl(value: unknown): URL | undefined {
  if (typeof value !== "string" || value.length > 4096) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  return url.protocol === "https:" && !url.username && !url.password &&
      !url.port &&
      ["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname) &&
      /^\/(?:ephemeral-)?attachments\/\d+\/\d+\/[^/]+$/.test(url.pathname)
    ? url
    : undefined;
}

// Relays hold a connection open for as long as the download takes.
const relaying = new Map<string, number>();

/**
 * Sends one collected file to the workspace. The Activity cannot load Discord's
 * CDN itself, so the bytes pass through here. Only the account the files were
 * left for can read them, and only until the collection expires.
 */
export default defineEventHandler(async (event) => {
  const identity = await discordIdentity(event);
  rateLimit(`activity-file:${identity.id}`, 40);
  const query = getQuery(event), index = Number(query.index);
  if (
    typeof query.id !== "string" || !/^[a-f\d-]{36}$/i.test(query.id) ||
    !Number.isInteger(index) || index < 0 || index > 9
  ) {
    throw createError({ statusCode: 400, statusMessage: "Invalid request." });
  }
  const config = useRuntimeConfig(event);
  let file: { url?: unknown; size?: unknown } | undefined;
  try {
    // Looked up under the verified account, so another person's id finds nothing.
    file = (await serviceJson<{ files: { url: string; size: number }[] }>(
      config.preferencesUrl,
      config.preferencesToken,
      `/pending-open/${identity.id}/${query.id.toLowerCase()}`,
    )).files?.[index];
  } catch {
    throw createError({ statusCode: 410, statusMessage: gone });
  }
  const url = attachmentUrl(file?.url), size = Number(file?.size);
  if (!url || !Number.isSafeInteger(size) || size < 1 || size > MAX_BYTES) {
    throw createError({ statusCode: 404, statusMessage: gone });
  }
  const mine = relaying.get(identity.id) ?? 0;
  let total = 0;
  for (const count of relaying.values()) total += count;
  if (mine >= 2 || total >= 8) {
    throw createError({
      statusCode: 429,
      statusMessage: "The service is busy. Try again shortly.",
    });
  }
  relaying.set(identity.id, mine + 1);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const left = (relaying.get(identity.id) ?? 1) - 1;
    if (left > 0) relaying.set(identity.id, left);
    else relaying.delete(identity.id);
  };
  try {
    // Stop downloading when the workspace goes away mid-transfer.
    const stop = new AbortController();
    event.node.res.once("close", () => stop.abort());
    const response = await fetch(url, {
      redirect: "error",
      // Unpacked bytes would no longer match the length Discord reports.
      headers: { "Accept-Encoding": "identity" },
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(120_000)]),
    });
    const length = response.headers.get("content-encoding")
      ? 0
      : Number(response.headers.get("content-length") ?? 0);
    if (!response.ok || !response.body || length > size) {
      await response.body?.cancel();
      throw createError({ statusCode: 503, statusMessage: failed });
    }
    // Never more than the size Discord reported when the files were handed over.
    let sent = 0;
    const limited = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          sent += chunk.byteLength;
          if (sent > size) controller.error(new Error("File is too large."));
          else controller.enqueue(chunk);
        },
        flush: release,
      }),
    );
    // Always a plain download: a relayed file must never render as a page from this site.
    setHeader(event, "Content-Type", "application/octet-stream");
    setHeader(event, "Content-Disposition", "attachment");
    setHeader(event, "X-Content-Type-Options", "nosniff");
    if (length) setHeader(event, "Content-Length", length);
    return await sendStream(event, limited).finally(release);
  } catch (error) {
    release();
    if (isError(error)) throw error;
    throw createError({ statusCode: 503, statusMessage: failed });
  }
});
