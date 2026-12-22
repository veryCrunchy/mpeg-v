import { readLimited } from "../web/utils/core/streams.ts";
import type { KnownPages } from "../web/utils/core/song.ts";
import { type FoundSong, sameSong } from "./songProviders.ts";

/**
 * Finds a song's own page on the streaming services, so the answer can link
 * straight to it. Each service is told the recording's code (ISRC), or the
 * title and artist when no code is known, and nothing else: not the file, not
 * who asked. Deezer needs no key. Spotify and YouTube are asked only when
 * their free keys are set. A service that fails or knows no such song simply
 * gets no link.
 */
export interface FoundPages {
  pages: KnownPages;
  /** Facts the lookups turned up along the way, for a match that lacks them. */
  isrc?: string;
  durationSeconds?: number;
  released?: string;
}
export interface PageOptions {
  fetcher?: typeof fetch;
  now?: () => number;
  spotify?: { id: string; secret: string };
  youtubeKey?: string;
}
type Wanted = Pick<FoundSong, "title" | "artists" | "isrc">;

const TIMEOUT_MS = 4_000;
const isrcShape = /^[A-Z]{2}[A-Z\d]{3}\d{7}$/;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const list = <T>(value: T[] | undefined): T[] =>
  Array.isArray(value) ? value : [];
/** A phrase inside a quoted search field: quotes in it would end the field. */
const quoted = (value: string) => value.replace(/["\\]/g, " ").trim();

/** Deezer's track, as far as it is read here. Errors arrive with status 200. */
interface DeezerTrack {
  id?: number;
  title?: string;
  isrc?: string;
  /** Seconds. */
  duration?: number;
  release_date?: string;
  artist?: { name?: string };
  error?: { code?: number };
}
interface SpotifyTracks {
  tracks?: {
    items?: {
      id?: string;
      name?: string;
      artists?: { name?: string }[];
    }[];
  };
}
interface YoutubeResults {
  items?: {
    id?: { videoId?: string };
    snippet?: { title?: string; channelTitle?: string };
  }[];
}

/**
 * The lookups for one worker. Tokens, pauses after a refusal and recent
 * answers are kept between requests.
 */
export function pageFinder(options: PageOptions = {}) {
  const { fetcher = fetch, now = Date.now } = options;
  const paused = new Map<string, number>();
  const known = new Map<string, { at: number; found: FoundPages }>();
  let token: { value: string; until: number } | undefined;

  /** One JSON answer, or nothing: lookups never fail a recognition. */
  async function ask<T>(
    service: string,
    address: string | URL,
    init: RequestInit,
    signal: AbortSignal,
  ): Promise<T | undefined> {
    if (now() < (paused.get(service) ?? 0)) return undefined;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
    try {
      const response = await fetcher(address, {
        ...init,
        redirect: "error",
        signal: deadline,
      });
      // Told to slow down, or out of today's allowance: leave it for an hour.
      if (response.status === 429 || response.status === 403) {
        paused.set(service, now() + 3_600_000);
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return undefined;
      }
      const bytes = await readLimited(response.body, 512 * 1024, deadline);
      const body = JSON.parse(new TextDecoder().decode(bytes));
      return body && typeof body === "object" ? body as T : undefined;
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  }

  async function deezer(song: Wanted, signal: AbortSignal): Promise<
    { id?: number; isrc?: string; durationSeconds?: number; released?: string }
  > {
    const get = (path: string) =>
      ask<DeezerTrack & { data?: DeezerTrack[] }>(
        "deezer",
        `https://api.deezer.com${path}`,
        { headers: { Accept: "application/json" } },
        signal,
      );
    let track: DeezerTrack | undefined;
    if (song.isrc) track = await get(`/track/isrc:${song.isrc}`);
    else if (song.artists.length) {
      const query = `artist:"${quoted(song.artists[0]!)}" track:"${
        quoted(song.title)
      }"`;
      const hit = list(
        (await get(`/search?limit=5&q=${encodeURIComponent(query)}`))?.data,
      ).find((item) =>
        sameSong(song, {
          title: text(item?.title),
          artists: [text(item?.artist?.name)],
        })
      );
      // Search results leave out the code, which the other services want.
      if (Number.isSafeInteger(hit?.id)) track = await get(`/track/${hit!.id}`);
    }
    // 4 is Deezer's "too many requests".
    if (track?.error?.code === 4) paused.set("deezer", now() + 60_000);
    if (!track || track.error || !Number.isSafeInteger(track.id)) return {};
    const isrc = text(track.isrc).toUpperCase();
    const duration = Number(track.duration);
    const released = text(track.release_date).match(/^\d{4}-\d{2}-\d{2}$/)?.[0];
    return {
      id: track.id,
      ...(isrcShape.test(isrc) ? { isrc } : {}),
      ...(duration > 0 ? { durationSeconds: Math.round(duration) } : {}),
      // Deezer writes an unknown date as zeros.
      ...(released && !released.startsWith("0000") ? { released } : {}),
    };
  }

  async function spotifyToken(signal: AbortSignal) {
    const { spotify } = options;
    if (!spotify) return undefined;
    if (token && now() < token.until) return token.value;
    const body = await ask<{ access_token?: string; expires_in?: number }>(
      "spotify",
      "https://accounts.spotify.com/api/token",
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${spotify.id}:${spotify.secret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      },
      signal,
    );
    const value = text(body?.access_token);
    if (!value) return undefined;
    const seconds = Number(body?.expires_in);
    // Renewed a minute early, so a token never runs out mid-request.
    token = { value, until: now() + (seconds > 120 ? seconds - 60 : 60) * 1000 };
    return value;
  }
  async function spotify(song: Wanted, signal: AbortSignal) {
    const bearer = await spotifyToken(signal);
    if (!bearer) return undefined;
    const address = new URL("https://api.spotify.com/v1/search");
    address.searchParams.set("type", "track");
    address.searchParams.set("limit", "5");
    address.searchParams.set(
      "q",
      song.isrc ? `isrc:${song.isrc}` : `track:"${quoted(song.title)}"${
        song.artists.length ? ` artist:"${quoted(song.artists[0]!)}"` : ""
      }`,
    );
    const body = await ask<SpotifyTracks>(
      "spotify",
      address,
      { headers: { Authorization: `Bearer ${bearer}` } },
      signal,
    );
    const items = list(body?.tracks?.items);
    // A code names one recording. A search by name has to be checked.
    const hit = song.isrc ? items[0] : items.find((item) =>
      sameSong(song, {
        title: versionless(text(item?.name)),
        artists: list(item?.artists).map((artist) => text(artist?.name)),
      })
    );
    return text(hit?.id) || undefined;
  }

  async function youtube(song: Wanted, signal: AbortSignal) {
    if (!options.youtubeKey) return undefined;
    const address = new URL("https://www.googleapis.com/youtube/v3/search");
    for (
      const [name, value] of Object.entries({
        part: "snippet",
        type: "video",
        // Music.
        videoCategoryId: "10",
        maxResults: "5",
        q: [...song.artists.slice(0, 1), song.title].join(" ").slice(0, 200),
      })
    ) address.searchParams.set(name, value);
    const body = await ask<YoutubeResults>(
      "youtube",
      address,
      // The key travels in a header so it stays out of address logs.
      { headers: { "X-Goog-Api-Key": options.youtubeKey } },
      signal,
    );
    // Videos are named freely, so the song's title has to be in the name and
    // its artist in the name or the channel.
    const hit = list(body?.items).find((item) => {
      const title = decoded(text(item?.snippet?.title));
      const channel = decoded(text(item?.snippet?.channelTitle));
      return within(song.title, title) &&
        (!song.artists.length ||
          song.artists.some((artist) =>
            within(artist, title) || within(artist, channel)
          ));
    });
    return text(hit?.id?.videoId) || undefined;
  }

  return {
    /** The song's pages, from a recent answer when there is one. */
    async find(song: Wanted, signal: AbortSignal): Promise<FoundPages> {
      const isrc = isrcShape.test(song.isrc ?? "") ? song.isrc : undefined;
      const wanted = { title: song.title, artists: song.artists, isrc };
      const key = isrc ?? `${plain(song.title)}|${plain(song.artists[0] ?? "")}`;
      const earlier = known.get(key);
      if (earlier && now() - earlier.at < 86_400_000) return earlier.found;
      // Deezer first when there is no code yet: it usually knows it, and a
      // code finds the exact recording on Spotify.
      const fromDeezer = await deezer(wanted, signal);
      const coded = { ...wanted, isrc: isrc ?? fromDeezer.isrc };
      const [track, video] = await Promise.all([
        spotify(coded, signal),
        youtube(coded, signal),
      ]);
      const found: FoundPages = {
        pages: {
          ...(fromDeezer.id ? { deezer: fromDeezer.id } : {}),
          ...(track ? { spotify: track } : {}),
          ...(video ? { youtube: video } : {}),
        },
        ...(fromDeezer.isrc ? { isrc: fromDeezer.isrc } : {}),
        ...(fromDeezer.durationSeconds
          ? { durationSeconds: fromDeezer.durationSeconds }
          : {}),
        ...(fromDeezer.released ? { released: fromDeezer.released } : {}),
      };
      // Only complete answers are kept: a service that was down gets another go.
      const complete = fromDeezer.id && (!options.spotify || track) &&
        (!options.youtubeKey || video);
      if (complete) {
        if (known.size >= 500) known.delete(known.keys().next().value!);
        known.set(key, { at: now(), found });
      }
      return found;
    },
  };
}
export type PageFinder = ReturnType<typeof pageFinder>;

const plain = (value: string) =>
  value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
/** Spotify writes version notes after a dash: "Song - Remastered 2011". */
const versionless = (name: string) =>
  name.replace(
    /\s+-\s+[^-]*\b(?:remaster(?:ed)?|version|edit|mix|mono|stereo|live|single|bonus|deluxe)\b[^-]*$/i,
    "",
  ) || name;
/** Whether one name turns up inside a longer line of text. */
const within = (name: string, line: string) =>
  plain(name).length > 0 && plain(line).includes(plain(name));
/** YouTube escapes a few characters in titles. */
const decoded = (value: string) =>
  value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">");

const configured: { from?: string; finder?: PageFinder } = {};
/**
 * The lookups this worker is set up for: Deezer always, Spotify with
 * SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET, YouTube with YOUTUBE_API_KEY.
 */
export function pagesFromEnv(
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
): PageFinder {
  const id = env("SPOTIFY_CLIENT_ID")?.trim() ?? "";
  const secret = env("SPOTIFY_CLIENT_SECRET")?.trim() ?? "";
  const youtubeKey = env("YOUTUBE_API_KEY")?.trim() ?? "";
  const from = JSON.stringify([id, secret, youtubeKey]);
  if (configured.from !== from || !configured.finder) {
    configured.from = from;
    configured.finder = pageFinder({
      ...(id && secret ? { spotify: { id, secret } } : {}),
      ...(youtubeKey ? { youtubeKey } : {}),
    });
  }
  return configured.finder;
}
