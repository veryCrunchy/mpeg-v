import {
  parseRecognition,
  type Recognition,
  type SongProvider,
  SONG_UPLOAD_BYTES,
  songText,
  uploadLabel,
} from "./core/song";

/** What the page shows after asking which song a file holds. */
export type SongOutcome =
  | { state: "matched"; result: Recognition }
  | { state: "none"; asked: SongProvider[] }
  | { state: "not_set_up" }
  | { state: "sign_in" }
  | { state: "failed"; message: string };

/** Posts the file to a signed-in route and hands back the response. */
export type SongUpload = (
  path: string,
  body: Blob,
  signal: AbortSignal,
) => Promise<Response>;

/** Turns the recognition route's answer into what the page shows. */
export async function songOutcome(response: Response): Promise<SongOutcome> {
  const body = await response.json().catch(() => null);
  if (response.ok) {
    try {
      const result = parseRecognition(body);
      return result.matches.length
        ? { state: "matched", result }
        : { state: "none", asked: result.asked };
    } catch {
      return { state: "failed", message: songText.unavailable };
    }
  }
  if (response.status === 401) return { state: "sign_in" };
  if (body?.data?.code === "not_set_up") return { state: "not_set_up" };
  return {
    state: "failed",
    message: typeof body?.statusMessage === "string" && body.statusMessage
      ? body.statusMessage
      : songText.unavailable,
  };
}

/**
 * The website's own way in: the sealed sign-in cookie only travels to the
 * session route, which hands back a short-lived access token. It is used for
 * this one request and never stored.
 */
export const siteUpload: SongUpload = async (path, body, signal) => {
  const session = await fetch("/api/discord/session", {
    method: "POST",
    signal,
  });
  const token = session.ok
    ? (await session.json().catch(() => null))?.access_token
    : undefined;
  // No stored sign-in: the same answer the route gives without a token.
  if (typeof token !== "string") return new Response(null, { status: 401 });
  return fetch(path, {
    method: "POST",
    body,
    signal,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
    },
  });
};

/** Asks which song is in a file. Never throws: every ending is an outcome. */
export async function findSong(
  file: File,
  upload: SongUpload,
  signal: AbortSignal,
): Promise<SongOutcome> {
  if (file.size > SONG_UPLOAD_BYTES) {
    return {
      state: "failed",
      message: `Choose a file up to ${SONG_UPLOAD_BYTES / 1024 / 1024} MiB.`,
    };
  }
  if (!file.size) return { state: "failed", message: "This file is empty." };
  try {
    return await songOutcome(
      await upload(
        // Only the extension is sent: the file's own name is nobody's business.
        `/api/recognise?name=${encodeURIComponent(uploadLabel(file.name))}`,
        file,
        AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      ),
    );
  } catch (error) {
    // The Activity's own upload says so in words when it is not connected.
    if (error instanceof Error && /connect to discord/i.test(error.message)) {
      return { state: "sign_in" };
    }
    return { state: "failed", message: songText.unavailable };
  }
}
