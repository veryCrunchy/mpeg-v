import { createError } from "h3";
import { readLimited } from "../../utils/core/streams";

/** Calls a private JSON route on the worker. The token never reaches the browser. */
export async function serviceJson<T>(
  base: string,
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
  fetcher: typeof fetch = fetch,
): Promise<T> {
  const unavailable = createError({
    statusCode: 503,
    statusMessage: "This is unavailable right now. Please try again later.",
  });
  if (!base || !token) throw unavailable;
  const signal = AbortSignal.timeout(25_000);
  let response: Response;
  try {
    response = await fetcher(`${base.replace(/\/+$/, "")}${path}`, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw unavailable;
  }
  if (!response.ok || !response.body) {
    // The worker writes its 4xx messages for the person making the change.
    let message = "";
    if (response.body && response.status >= 400 && response.status < 500) {
      try {
        const data = JSON.parse(
          new TextDecoder().decode(
            await readLimited(response.body, 4096, signal),
          ),
        );
        if (typeof data.error === "string") message = data.error.slice(0, 300);
      } catch { /* Fall through to the generic message. */ }
    } else await response.body?.cancel();
    if (!message || [401, 404, 405].includes(response.status)) throw unavailable;
    throw createError({ statusCode: response.status, statusMessage: message });
  }
  return JSON.parse(
    new TextDecoder().decode(
      await readLimited(response.body, 256 * 1024, signal),
    ),
  );
}
