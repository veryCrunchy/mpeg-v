import { Authorization } from "@mpeg-v/utils";
import { readLimited } from "../../web/utils/core/streams.ts";

/** Calls a private JSON route on the worker with the shared service token. */
export async function workerJson<T>(
  path: string,
  method = "GET",
  body?: unknown,
  unavailable = "The service is unavailable. Try again later.",
  timeout = 25_000,
): Promise<T> {
  const base = Deno.env.get("STREAM");
  if (!base || !Authorization) throw new Error(unavailable);
  const response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    method,
    headers: { Authorization, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok || !response.body) {
    let detail = unavailable;
    // Client errors carry a message written for the person; server errors do not.
    if (response.body && response.status >= 400 && response.status < 500) {
      try {
        const data = JSON.parse(
          new TextDecoder().decode(await readLimited(response.body, 4096)),
        );
        if (typeof data.error === "string") detail = data.error.slice(0, 300);
      } catch { /* Keep the safe fallback. */ }
    } else await response.body?.cancel();
    throw new Error(detail);
  }
  return JSON.parse(
    new TextDecoder().decode(await readLimited(response.body, 256 * 1024)),
  );
}

/** Asks the worker for a rendered file. The answer is read up to `limit` bytes. */
export async function workerBytes(
  path: string,
  body: unknown,
  limit: number,
  timeout = 20_000,
): Promise<{ bytes: Uint8Array; headers: Headers }> {
  const unavailable = "The picture could not be made.";
  const base = Deno.env.get("STREAM");
  if (!base || !Authorization) throw new Error(unavailable);
  const response = await fetch(`${base.replace(/\/+$/, "")}${path}`, {
    method: "POST",
    headers: { Authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(unavailable);
  }
  return {
    bytes: await readLimited(response.body, limit),
    headers: response.headers,
  };
}
