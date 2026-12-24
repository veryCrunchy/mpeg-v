import { readLimited } from "../web/utils/core/streams.ts";
import { settingValue } from "../web/utils/core/settingValue.ts";
import { fileKind } from "../web/utils/core/fileKinds.ts";
import {
  COVER_BYTES,
  coverTypes,
  MAX_MATCHES,
  type ReleaseKind,
  type SongCover,
  songLinks,
  type SongMatch,
  type SongProvider,
} from "../web/utils/core/song.ts";

/** What a recognition service may ask for. Each part is made once, on demand. */
export interface SongSource {
  /** Length of the whole file in seconds. */
  duration: number;
  /** Chromaprint fingerprint of the first two minutes. */
  fingerprint(): Promise<string>;
  /** Shazam signatures of a few stretches from the middle of the file. */
  signatures(): Promise<SongSignature[]>;
}
/** A fingerprint in Shazam's own form. */
export interface SongSignature {
  uri: string;
  /** How much sound it covers. */
  milliseconds: number;
  /** Where in the file that sound begins, in seconds. */
  at: number;
}
/**
 * A song as one service names it. `covers` are addresses its cover art may be
 * fetched from; the picture itself is only fetched for the match that is shown.
 */
export interface FoundSong extends Omit<SongMatch, "cover" | "sources"> {
  covers?: string[];
}
export interface SongProviderClient {
  name: SongProvider;
  /** Matches, best first. An empty list means the service knows no such song. */
  recognise(source: SongSource, signal: AbortSignal): Promise<FoundSong[]>;
}
/**
 * Why a service could not answer: `setup` for a missing or refused key,
 * `limited` when it asks callers to slow down, and `unavailable` for
 * everything else.
 */
export class ProviderError extends Error {
  constructor(
    public kind: "setup" | "limited" | "unavailable",
    message: string,
  ) {
    super(message);
  }
}

/** A name without case, accents, punctuation or version notes in brackets. */
function folded(value: string): string {
  const plain = (text: string) =>
    text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "");
  return plain(value.replace(/\s*[(\[][^)\]]*[)\]]/g, "")) || plain(value);
}
/**
 * Whether two services mean the same song. They write names differently
 * ("Kevin MacLeod" and "Kevin MacLeod & Kevin"), so titles are compared
 * without decoration and one artist has to turn up in the other's artists.
 */
export function sameSong(
  a: Pick<FoundSong, "title" | "artists">,
  b: Pick<FoundSong, "title" | "artists">,
): boolean {
  if (folded(a.title) !== folded(b.title)) return false;
  const names = (song: Pick<FoundSong, "artists">) => song.artists.map(folded).filter(Boolean);
  const one = names(a), two = names(b);
  if (!one.length || !two.length) return true;
  const within = (few: string[], all: string[]) =>
    few.some((name) => all.join(" ").includes(name));
  return within(one, two) || within(two, one);
}

const TIMEOUT_MS = 15_000;
/**
 * Answers from outside services are described by the types below, with every
 * field optional, and each field is still checked as it is read: the types say
 * what is expected, not what arrived.
 */
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const list = <T>(value: T[] | undefined): T[] =>
  Array.isArray(value) ? value : [];
const pause = (milliseconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", done);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", done, { once: true });
  });

async function answer<T>(
  provider: string,
  request: () => Promise<Response>,
  limit: number,
  signal: AbortSignal,
): Promise<{ status: number; body: T | null }> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]);
  let response: Response;
  try {
    response = await request();
  } catch {
    signal.throwIfAborted();
    throw new ProviderError("unavailable", `${provider} could not be reached.`);
  }
  try {
    const bytes = response.body
      ? await readLimited(response.body, limit, deadline)
      : new Uint8Array();
    const body = JSON.parse(new TextDecoder().decode(bytes));
    return {
      status: response.status,
      body: body && typeof body === "object" ? body as T : null,
    };
  } catch {
    signal.throwIfAborted();
    // A refusal without a readable body still says why by its status.
    if (response.status === 429) {
      throw new ProviderError("limited", `${provider} asked to slow down.`);
    }
    throw new ProviderError(
      "unavailable",
      `${provider} sent an answer that could not be read (${response.status}).`,
    );
  }
}

async function gzip(value: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([value]).stream().pipeThrough(
    new CompressionStream("gzip"),
  );
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** AcoustID's lookup answer, as far as it is read here. */
export interface AcoustidAnswer {
  status?: string;
  error?: { code?: number; message?: string };
  results?: {
    /** How well the fingerprint fits, from 0 to 1. */
    score?: number;
    recordings?: AcoustidRecording[];
  }[];
}
interface AcoustidRecording {
  /** MusicBrainz id of the recording. */
  id?: string;
  title?: string;
  /** Seconds. */
  duration?: number;
  artists?: { name?: string }[];
  releasegroups?: AcoustidGroup[];
}
interface AcoustidGroup {
  /** MusicBrainz id of the release group, which cover art is filed under. */
  id?: string;
  title?: string;
  /** Album, Single, EP, Broadcast or Other. */
  type?: string;
  /** Compilation, Soundtrack, Live, Remix and so on. */
  secondarytypes?: string[];
  releases?: { date?: { year?: number; month?: number; day?: number } }[];
}

const secondaryKinds: Record<string, ReleaseKind> = {
  compilation: "compilation",
  soundtrack: "soundtrack",
  live: "live",
  remix: "remix",
  "dj-mix": "mixtape",
  "mixtape/street": "mixtape",
};
const primaryKinds: Record<string, ReleaseKind> = {
  album: "album",
  single: "single",
  ep: "ep",
  broadcast: "broadcast",
  other: "other",
};
/** What a MusicBrainz release group is: its secondary type says more than its primary. */
function groupKind(group: AcoustidGroup): ReleaseKind | undefined {
  for (const type of list(group.secondarytypes)) {
    const kind = secondaryKinds[text(type).toLowerCase()];
    if (kind) return kind;
  }
  return primaryKinds[text(group.type).toLowerCase()];
}
/** Release groups in the order they are preferred when a recording has several. */
const groupRank = (group: AcoustidGroup) =>
  (list(group.secondarytypes).length ? 10 : 0) +
  (["album", "single", "ep"].indexOf(text(group.type).toLowerCase()) + 4) % 4;
/** The earliest date among a group's releases, as exact as that release gives it. */
function firstRelease(group: AcoustidGroup): string | undefined {
  const two = (value: number) => String(value).padStart(2, "0");
  const dates = list(group.releases).flatMap((release) => {
    const year = Number(release?.date?.year);
    if (!Number.isInteger(year) || year < 1000 || year > 2999) return [];
    const month = Number(release?.date?.month);
    const day = Number(release?.date?.day);
    const hasMonth = Number.isInteger(month) && month >= 1 && month <= 12;
    const hasDay = hasMonth && Number.isInteger(day) && day >= 1 && day <= 31;
    return [
      `${year}${hasMonth ? `-${two(month)}` : ""}${hasDay ? `-${two(day)}` : ""}`,
    ];
  });
  // "2019" sorts before "2019-03": a bare year counts as its first day.
  return dates.sort()[0];
}
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const sameTitle = (a: FoundSong, b: FoundSong) =>
  a.title.toLowerCase() === b.title.toLowerCase() &&
  (a.artists[0] ?? "").toLowerCase() === (b.artists[0] ?? "").toLowerCase();

/** Reads AcoustID's lookup answer into matches, best first, one per song. */
export function acoustidMatches(body: AcoustidAnswer | null): FoundSong[] {
  const found: FoundSong[] = [];
  for (const result of list(body?.results)) {
    const score = Number(result?.score);
    if (!(score >= 0 && score <= 1)) continue;
    for (const recording of list(result.recordings)) {
      const title = text(recording?.title);
      // Recordings without a title are ids MusicBrainz no longer describes.
      if (!title) continue;
      const artists = list(recording.artists)
        .map((artist) => text(artist?.name)).filter(Boolean);
      const group = list(recording.releasegroups)
        .filter((item) => text(item?.title))
        .sort((a, b) => groupRank(a) - groupRank(b))[0];
      const kind = group && groupKind(group);
      const released = group && firstRelease(group);
      const duration = Number(recording.duration);
      found.push({
        title,
        artists,
        ...(group ? { album: text(group.title) } : {}),
        ...(kind ? { kind } : {}),
        ...(released ? { released } : {}),
        ...(duration > 0 ? { durationSeconds: Math.round(duration) } : {}),
        score,
        links: songLinks({ musicbrainz: text(recording.id) }),
        ...(group && uuid.test(text(group.id))
          ? {
            covers: [
              `https://coverartarchive.org/release-group/${
                text(group.id).toLowerCase()
              }/front-250`,
            ],
          }
          : {}),
      });
    }
  }
  found.sort((a, b) => b.score! - a.score!);
  // The same song is often listed once per release; the first one is enough.
  return found.filter((match, index) =>
    !found.slice(0, index).some((earlier) => sameTitle(earlier, match))
  ).slice(0, MAX_MATCHES);
}

export interface AcoustidOptions {
  /** The application's key. */
  key: string;
  /** The operator's own user key. Lookups need one from 1 January 2027. */
  userKey?: string;
  fetcher?: typeof fetch;
  now?: () => number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}
/**
 * AcoustID: free and open, and best with whole tracks. Only the fingerprint
 * and the length of the file are sent. The service allows three requests a
 * second, so lookups are spaced out here, and after a refusal none is sent
 * for a while, longer each time it happens again.
 */
export function acoustid(options: AcoustidOptions): SongProviderClient {
  const { fetcher = fetch, now = Date.now, wait = pause } = options;
  const sent: number[] = [];
  let pausedUntil = 0, refusals = 0;
  return {
    name: "acoustid",
    async recognise(source, signal) {
      if (now() < pausedUntil) {
        throw new ProviderError("limited", "AcoustID lookups are paused.");
      }
      const fingerprint = await source.fingerprint();
      if (!fingerprint) return [];
      // The service prefers compressed POST bodies: fingerprints are long.
      const body = await gzip(
        new URLSearchParams({
          format: "json",
          meta: "recordings releasegroups releases compress",
          duration: String(Math.max(1, Math.round(source.duration))),
          fingerprint,
        }).toString(),
      );
      // Never more than three lookups in any one second.
      for (;;) {
        const time = now();
        while (sent.length && time - sent[0]! >= 1000) sent.shift();
        if (sent.length < 3) break;
        await wait(1000 - (time - sent[0]!), signal);
      }
      sent.push(now());
      const { status, body: data } = await answer<AcoustidAnswer>(
        "AcoustID",
        () =>
          fetcher("https://api.acoustid.org/v2/lookup", {
            method: "POST",
            // Keys travel in headers so they stay out of address logs.
            headers: {
              "Acoustid-App-Key": options.key,
              ...(options.userKey
                ? { "Acoustid-User-Key": options.userKey }
                : {}),
              "Content-Type": "application/x-www-form-urlencoded",
              "Content-Encoding": "gzip",
              Accept: "application/json",
            },
            body,
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
          }),
        4 * 1024 * 1024,
        signal,
      );
      const code = Number(data?.error?.code);
      if (status === 429 || code === 14) {
        refusals++;
        pausedUntil = now() + Math.min(300_000, 5_000 * 2 ** (refusals - 1));
        throw new ProviderError("limited", "AcoustID asked to slow down.");
      }
      refusals = 0;
      if (data?.status === "ok") return acoustidMatches(data);
      // 4: application key, 6: user key, 21: a user key is now required.
      if ([4, 6, 21].includes(code)) {
        throw new ProviderError(
          "setup",
          code === 4
            ? "AcoustID refused ACOUSTID_KEY."
            : code === 6
            ? "AcoustID refused ACOUSTID_USER_KEY."
            : "AcoustID lookups now need ACOUSTID_USER_KEY.",
        );
      }
      // 3: a fingerprint too short or too plain to look up is simply no match.
      if (code === 3) return [];
      throw new ProviderError(
        "unavailable",
        `AcoustID answered with an error (${code || status}).`,
      );
    },
  };
}

/** Shazam's answer to one signature, as far as it is read here. */
export interface ShazamAnswer {
  /** Empty when the sound is not known. */
  matches?: {
    /** How far into the song the signature's sound begins, in seconds. */
    offset?: number;
  }[];
  track?: ShazamTrack;
}
interface ShazamTrack {
  /** "MUSIC" for songs. */
  type?: string;
  title?: string;
  /** The artists, as one line. */
  subtitle?: string;
  images?: { coverart?: string; coverarthq?: string };
  /** The song's page on Shazam. */
  url?: string;
  share?: { href?: string };
  hub?: {
    explicit?: boolean;
    options?: { actions?: { type?: string; uri?: string }[] }[];
  };
  sections?: {
    /** SONG holds the album, label and year; others hold lyrics and videos. */
    type?: string;
    metadata?: { title?: string; text?: string }[];
  }[];
  genres?: { primary?: string };
  isrc?: string;
}

/** Apple's way of naming what a release is: "Name - Single", "Name - EP". */
function appleRelease(album: string): { album: string; kind: ReleaseKind } {
  const [, name, mark] = album.match(/^(.+?) - (Single|EP)$/) ?? [];
  return name
    ? { album: name, kind: mark === "EP" ? "ep" : "single" }
    : { album, kind: "album" };
}
/** Cover art in a size that suits a card, from the address Shazam gives. */
function appleCover(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !/^is\d-ssl\.mzstatic\.com$/.test(url.host)) {
    return undefined;
  }
  // The last part of the path names the size: 400x400cc.jpg.
  url.pathname = url.pathname.replace(
    /\/\d{2,4}x\d{2,4}([a-z]{0,2})\.(jpg|png|webp)$/,
    "/300x300$1.$2",
  );
  url.search = url.hash = "";
  return url.href;
}

/**
 * Reads Shazam's answer to one signature: the track it names, or nothing.
 * `at` is where in the file the signature's sound begins.
 */
export function shazamMatches(body: ShazamAnswer | null, at = 0): FoundSong[] {
  const track = body?.track;
  if (!track || typeof track !== "object") return [];
  const title = text(track.title), artist = text(track.subtitle);
  if (!title) return [];
  const song = list(track.sections).find((section) => section?.type === "SONG");
  const detail = (name: string) =>
    text(list(song?.metadata).find((item) => item?.title === name)?.text);
  const release = detail("Album") ? appleRelease(detail("Album")) : undefined;
  const released = detail("Released").match(/^\d{4}(-\d{2}(-\d{2})?)?$/)?.[0];
  const label = detail("Label"), genre = text(track.genres?.primary);
  const isrc = text(track.isrc).toUpperCase();
  const apple = list(track.hub?.options).flatMap((option) =>
    list(option?.actions)
  ).map((action) => text(action?.uri))
    // Songs Apple does not carry come with its sign-up page here instead,
    // which is not a page of the song and is left out when links are made.
    .find((uri) => uri.startsWith("https://music.apple.com/"));
  // The signature began `offset` seconds into the song and `at` seconds into
  // the file, so the file itself begins this far into the song.
  const offset = Number(list(body?.matches)[0]?.offset);
  const startsAt = Math.round(offset - at);
  const cover = appleCover(text(track.images?.coverart)) ??
    appleCover(text(track.images?.coverarthq));
  const artists = artist ? [artist] : [];
  return [{
    title,
    artists,
    ...release,
    ...(released ? { released } : {}),
    ...(genre ? { genre } : {}),
    ...(label ? { label } : {}),
    ...(/^[A-Z]{2}[A-Z\d]{3}\d{7}$/.test(isrc) ? { isrc } : {}),
    ...(track.hub?.explicit === true ? { explicit: true } : {}),
    // A second or two either way is the edge of what the numbers can say.
    ...(Number.isFinite(offset) && startsAt >= 3 ? { startsAt } : {}),
    links: songLinks({
      shazam: text(track.url) || text(track.share?.href),
      apple,
    }),
    ...(cover ? { covers: [cover] } : {}),
  }];
}

export interface ShazamOptions {
  fetcher?: typeof fetch;
  now?: () => number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  /** The least time between two requests. */
  gapMs?: number;
}
/**
 * Shazam, asked the way its phone app asks. It has no public interface for
 * servers and publishes no limits, so this sends little and slowly: at most
 * three signatures for a file, one request at a time for the whole worker, and
 * none at all for a while after it is told to slow down, longer each time.
 * Only signatures leave the server, never sound. It answers with one match or
 * none and gives no score.
 */
export function shazam(options: ShazamOptions = {}): SongProviderClient {
  const { fetcher = fetch, now = Date.now, wait = pause, gapMs = 1500 } = options;
  let nextAt = 0, quietUntil = 0, quiet = 60_000;
  let line = Promise.resolve();
  const slowDown = () => {
    quietUntil = now() + quiet;
    quiet = Math.min(quiet * 2, 30 * 60_000);
    return new ProviderError("limited", "Shazam asked to slow down.");
  };
  /** One request at a time, spaced out, across every lookup. */
  const turn = async (signal: AbortSignal) => {
    const before = line;
    let release!: () => void;
    line = new Promise<void>((resolve) => release = resolve);
    await before;
    try {
      if (now() < quietUntil) {
        throw new ProviderError("limited", "Shazam lookups are paused.");
      }
      const delay = nextAt - now();
      if (delay > 0) await wait(delay, signal);
      nextAt = now() + gapMs;
    } finally {
      release();
    }
  };
  return {
    name: "shazam",
    async recognise(source, signal) {
      for (const signature of (await source.signatures()).slice(0, 3)) {
        await turn(signal);
        const address = new URL(
          `https://amp.shazam.com/discovery/v5/en/US/iphone/-/tag/${crypto.randomUUID().toUpperCase()}/${crypto.randomUUID().toUpperCase()}`,
        );
        address.search = new URLSearchParams({
          sync: "true",
          webv3: "true",
          sampling: "true",
          connected: "",
          shazamapiversion: "v3",
          sharehub: "true",
          hubv5minorversion: "v5.1",
          hidelb: "true",
          video: "v3",
        }).toString();
        const { status, body } = await answer<ShazamAnswer>(
          "Shazam",
          () =>
            fetcher(address, {
              method: "POST",
              headers: {
                "Accept": "*/*",
                "Accept-Language": "en-US",
                "Content-Type": "application/json",
                "X-Shazam-Platform": "IPHONE",
                "X-Shazam-AppVersion": "14.1.0",
              },
              body: JSON.stringify({
                timezone: "UTC",
                signature: {
                  uri: signature.uri,
                  samplems: signature.milliseconds,
                },
                timestamp: now(),
                context: {},
                geolocation: {},
              }),
              redirect: "error",
              signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
            }),
          2 * 1024 * 1024,
          signal,
        ).catch((error) => {
          throw error instanceof ProviderError && error.kind === "limited"
            ? slowDown()
            : error;
        });
        if (status === 429) throw slowDown();
        if (status < 200 || status >= 300) {
          throw new ProviderError(
            "unavailable",
            `Shazam answered with an error (${status}).`,
          );
        }
        quiet = 60_000;
        const matches = shazamMatches(body, signature.at);
        if (matches.length) return matches;
      }
      return [];
    },
  };
}

const coverHosts = [
  /^is\d-ssl\.mzstatic\.com$/,
  /^coverartarchive\.org$/,
  // The Cover Art Archive keeps its pictures at the Internet Archive.
  /^(?:[a-z\d-]+\.)*archive\.org$/,
];
/**
 * Fetches a song's cover so it can travel inside the answer: neither the
 * person's browser nor Discord then has to ask anyone else for it. Only the
 * hosts the two services point at are asked, and only a small picture is
 * accepted. Any failure simply means no cover.
 */
export async function fetchCover(
  address: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
): Promise<SongCover | undefined> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
  try {
    let url = new URL(address);
    for (let hop = 0; hop < 4; hop++) {
      if (
        url.protocol !== "https:" || url.username || url.password ||
        !coverHosts.some((host) => host.test(url.hostname))
      ) return undefined;
      const response = await fetcher(url, {
        redirect: "manual",
        signal: deadline,
        headers: { Accept: "image/jpeg,image/png,image/webp" },
      });
      const next = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && next) {
        await response.body?.cancel();
        url = new URL(next, url);
        continue;
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return undefined;
      }
      const bytes = await readLimited(response.body, COVER_BYTES, deadline);
      // Told from the bytes, not from what the server calls them.
      const type = fileKind(bytes)?.type as SongCover["type"] | undefined;
      if (!type || !coverTypes.includes(type)) return undefined;
      let binary = "";
      for (let at = 0; at < bytes.length; at += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
      }
      return { type, data: btoa(binary) };
    }
  } catch {
    signal.throwIfAborted();
  }
  return undefined;
}

const configured: {
  /** The settings the providers were made from, to notice a change. */
  from?: string;
  providers?: SongProviderClient[];
} = {};
/**
 * The services to ask: AcoustID when ACOUSTID_KEY is set, and Shazam unless
 * SHAZAM switches it off. Both are free. Kept between requests so pacing
 * carries over.
 */
export function providersFromEnv(
  env: (name: string) => string | undefined = (name) => Deno.env.get(name),
): SongProviderClient[] {
  const key = env("ACOUSTID_KEY")?.trim() ?? "";
  const userKey = env("ACOUSTID_USER_KEY")?.trim() ?? "";
  const withShazam = !/^(0|false|off|no)$/i.test(settingValue(env("SHAZAM")));
  const from = JSON.stringify([key, userKey, withShazam]);
  if (configured.from !== from || !configured.providers) {
    configured.from = from;
    configured.providers = [
      ...(key ? [acoustid({ key, userKey: userKey || undefined })] : []),
      ...(withShazam ? [shazam()] : []),
    ];
  }
  return configured.providers;
}
