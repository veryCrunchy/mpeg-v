import { isAuthorized } from "@mpeg-v/utils";
import { MAX_INPUT_BYTES, runMedia } from "./converter.ts";
import { validateAttachmentUrl } from "./generate.ts";
import { HttpError, readJson } from "./http.ts";
import { inputFormat, type JobRecord, recordJob, recording } from "./metrics.ts";
import { settingsStore } from "./settings.ts";
import { assertAllowed, type SettingsStore } from "./settingsStore.ts";
import {
  fetchCover,
  type FoundSong,
  ProviderError,
  providersFromEnv,
  sameSong,
  type SongProviderClient,
  type SongSource,
} from "./songProviders.ts";
import { type FoundPages, pagesFromEnv } from "./songPages.ts";
import { validDiscordId } from "../web/utils/core/audioVideo.ts";
import { mediaProtocols } from "../web/utils/core/mediaPlan.ts";
import { metricSources, metricTools } from "../web/utils/core/metrics.ts";
import {
  MAX_MATCHES,
  MINIMUM_SCORE,
  type Recognition,
  type RecogniseFailure,
  mergeLinks,
  searchLinks,
  type SongCover,
  songLinks,
  type SongMatch,
  type SongProvider,
  songText,
} from "../web/utils/core/song.ts";

/** AcoustID fingerprints cover the first two minutes of a track. */
export const FINGERPRINT_SECONDS = 120;
/** How much sound Shazam signatures are made from: three of twelve seconds each. */
export const SIGNATURE_SECONDS = 36;
/** The length of sound one Shazam signature covers. */
const SIGNATURE_STEP_SECONDS = 12;
const FFMPEG_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 90_000;

/** An error whose `code` tells the bot and the website which card to show. */
export class RecogniseError extends HttpError {
  constructor(status: number, message: string, public code: RecogniseFailure) {
    super(status, message);
  }
}

/**
 * How many recognitions one account may ask for. The services are free and
 * shared with everyone else who uses them, so this is counted here, whichever
 * way the request arrived. Kept in memory: a restart starts the count again.
 */
export class RecognitionBudget {
  private used = new Map<string, number[]>();
  constructor(private perMinute = 5, private perDay = 30) {}
  private recent(userId: string, now: number) {
    return (this.used.get(userId) ?? []).filter((time) =>
      now - time < 86_400_000
    );
  }
  /** Refuses an account that has used its allowance. */
  check(userId: string, now = Date.now()) {
    const times = this.recent(userId, now);
    if (times.length >= this.perDay) {
      throw new RecogniseError(429, songText.limit, "limit");
    }
    if (
      times.filter((time) => now - time < 60_000).length >= this.perMinute ||
      this.used.size >= 50_000
    ) throw new RecogniseError(429, songText.busy, "busy");
  }
  /** Counts one recognition that is about to be asked for. */
  count(userId: string, now = Date.now()) {
    if (this.used.size > 5_000) {
      for (const [id, times] of this.used) {
        if (times.every((time) => now - time >= 86_400_000)) {
          this.used.delete(id);
        }
      }
    }
    this.used.set(userId, [...this.recent(userId, now), now]);
  }
}
const budget = new RecognitionBudget();

let active = 0;
/** Recognitions are short, so they have their own few places beside the converters. */
async function withSlot<T>(work: () => Promise<T>): Promise<T> {
  if (active >= 3) throw new RecogniseError(429, songText.busy, "busy");
  active++;
  try {
    return await work();
  } finally {
    active--;
  }
}

let chromaprint: Promise<boolean> | undefined;
/** Whether this FFmpeg can make Chromaprint fingerprints. Asked once. */
export function hasChromaprint(): Promise<boolean> {
  chromaprint ??= runMedia(
    "ffmpeg",
    ["-hide_banner", "-muxers"],
    256 * 1024,
    AbortSignal.timeout(10_000),
  ).then(
    (bytes) => /^\s*E\s+chromaprint\b/m.test(new TextDecoder().decode(bytes)),
    () => false,
  );
  return chromaprint;
}

const once = <T>(make: () => Promise<T>) => {
  let value: Promise<T> | undefined;
  return () => value ??= make();
};
const common = ["-hide_banner", "-loglevel", "error", "-nostdin", "-threads", "1"];
// One audio track, and nothing else the file may carry.
const audioOnly = ["-map", "0:a:0", "-vn", "-sn", "-dn", "-map_metadata", "-1"];

/**
 * Reads a local audio or video file for the recognition services. Nothing is
 * decoded until a service asks, and each part is made at most once.
 */
export async function songSource(
  path: string,
  signal: AbortSignal,
): Promise<SongSource> {
  const input = [...mediaProtocols, "-i", path];
  const media = (executable: string, args: string[], limit: number) =>
    runMedia(
      executable,
      args,
      limit,
      AbortSignal.any([signal, AbortSignal.timeout(FFMPEG_TIMEOUT_MS)]),
    );
  let duration = NaN, streams = 0;
  try {
    const probe = JSON.parse(new TextDecoder().decode(
      await media("ffprobe", [
        "-v",
        "error",
        ...input,
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=codec_type:format=duration",
        "-of",
        "json",
      ], 64 * 1024),
    ));
    duration = Number(probe.format?.duration);
    streams = probe.streams?.length ?? 0;
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof HttpError) || error.status !== 422) throw error;
  }
  if (!streams || !Number.isFinite(duration) || duration <= 0) {
    throw new RecogniseError(422, songText.noAudio, "invalid");
  }
  // A file FFmpeg can probe but not decode is a problem with this request,
  // not with a service, so the next service is still tried.
  const decoded = (work: Promise<Uint8Array>) =>
    work.catch((error) => {
      signal.throwIfAborted();
      throw error instanceof HttpError
        ? new ProviderError("unavailable", "FFmpeg could not read the audio.")
        : error;
    });
  return {
    duration,
    fingerprint: once(async () => {
      if (!await hasChromaprint()) {
        throw new ProviderError(
          "setup",
          "This FFmpeg has no chromaprint muxer, so AcoustID cannot be used.",
        );
      }
      // The same input fpcalc gives the library: mono at 11025 Hz.
      const bytes = await decoded(media("ffmpeg", [
        ...common,
        ...input,
        ...audioOnly,
        "-t",
        String(FINGERPRINT_SECONDS),
        "-ac",
        "1",
        "-ar",
        "11025",
        "-f",
        "chromaprint",
        "-fp_format",
        "base64",
        "pipe:1",
      ], 64 * 1024));
      return new TextDecoder().decode(bytes).trim();
    }),
    signatures: once(async () => {
      // The middle of a song says more than an intro or a fade.
      const from = Math.max(0, (duration - SIGNATURE_SECONDS) / 2);
      const wave = await decoded(media("ffmpeg", [
        ...common,
        ...mediaProtocols,
        "-ss",
        from.toFixed(2),
        "-i",
        path,
        ...audioOnly,
        "-t",
        String(SIGNATURE_SECONDS),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "pipe:1",
      ], 2 * 1024 * 1024));
      // Loaded on first use: it is only needed where Shazam is asked.
      const { recognizeBytes } = await import("shazamio-core");
      const made = recognizeBytes(wave, 0, SIGNATURE_SECONDS);
      try {
        return made.map((one, index) => ({
          uri: one.uri,
          milliseconds: one.samplems,
          at: from + index * SIGNATURE_STEP_SECONDS,
        }));
      } finally {
        for (const one of made) one.free();
      }
    }),
  };
}

type Named = FoundSong & { sources: SongProvider[] };
/** Adds what a second service knows about a song to what the first one said. */
function joined(first: Named, next: FoundSong, provider: SongProvider): Named {
  const links = mergeLinks(first.links, next.links);
  // The same year said more exactly, or an earlier year, wins.
  const released = [first.released, next.released].filter(Boolean).sort((a, b) =>
    a!.slice(0, 4) === b!.slice(0, 4) ? b!.length - a!.length : a! < b! ? -1 : 1
  )[0];
  // An album and what kind of release it is belong together.
  const release = first.album ? first : next;
  return {
    ...next,
    ...first,
    album: release.album,
    kind: release.kind,
    released,
    links,
    covers: [...(first.covers ?? []), ...(next.covers ?? [])],
    sources: [...first.sources, provider],
  };
}
/** How matches are ordered: agreement first, then how sure the service is. */
const weight = (song: Named) =>
  (song.sources.length > 1 ? 2 : 0) + (song.score ?? 0.9);

export interface IdentifyOptions {
  log?: (message: string) => void;
  /** Fetches cover art for the match that is shown. */
  cover?: (address: string, signal: AbortSignal) => Promise<SongCover | undefined>;
  /** Finds that match's own page on the streaming services. */
  pages?: (
    song: Pick<FoundSong, "title" | "artists" | "isrc">,
    signal: AbortSignal,
  ) => Promise<FoundPages>;
}
/**
 * Asks every service at once and puts their answers together: a song two
 * services agree on comes first and carries what both know about it. The
 * song that is shown first also gets its cover and links to its own page on
 * the streaming services. "No match" is an answer too. A failure is only
 * reported when no service could answer at all.
 */
export async function identify(
  source: SongSource,
  providers: SongProviderClient[],
  signal: AbortSignal,
  options: IdentifyOptions = {},
): Promise<Recognition> {
  const {
    log = (message) => console.warn(message),
    cover = fetchCover,
    pages = (song, signal) => pagesFromEnv().find(song, signal),
  } = options;
  if (!providers.length) {
    throw new RecogniseError(503, songText.notSetUp, "not_set_up");
  }
  const answers = await Promise.allSettled(
    providers.map((provider) => provider.recognise(source, signal)),
  );
  signal.throwIfAborted();
  const asked: SongProvider[] = [], failures: ProviderError[] = [];
  const songs: Named[] = [];
  for (const [index, answer] of answers.entries()) {
    const provider = providers[index]!.name;
    if (answer.status === "rejected") {
      if (!(answer.reason instanceof ProviderError)) throw answer.reason;
      // Says which service and why, never the key or the file.
      log(`Song recognition: ${answer.reason.message}`);
      failures.push(answer.reason);
      continue;
    }
    asked.push(provider);
    for (const found of answer.value) {
      if (found.score !== undefined && found.score < MINIMUM_SCORE) continue;
      const at = songs.findIndex((song) =>
        !song.sources.includes(provider) && sameSong(song, found)
      );
      if (at < 0) songs.push({ ...found, sources: [provider] });
      else songs[at] = joined(songs[at]!, found, provider);
    }
  }
  if (!asked.length) {
    if (failures.every((failure) => failure.kind === "setup")) {
      throw new RecogniseError(503, songText.notSetUp, "not_set_up");
    }
    if (failures.some((failure) => failure.kind === "limited")) {
      throw new RecogniseError(429, songText.busy, "busy");
    }
    throw new RecogniseError(503, songText.unavailable, "unavailable");
  }
  const best = songs
    .map((song, index) => ({ song, index }))
    .sort((a, b) => weight(b.song) - weight(a.song) || a.index - b.index)
    .slice(0, MAX_MATCHES).map(({ song }) => song);
  const matches: SongMatch[] = [];
  for (const [index, { covers, ...named }] of best.entries()) {
    let picture: SongCover | undefined;
    let song = named;
    if (index === 0) {
      const [found] = await Promise.all([
        pages(named, signal).catch(() => undefined),
        (async () => {
          // Shazam's art is asked first: the Cover Art Archive often has none.
          for (const address of [...covers ?? []].reverse()) {
            picture = await cover(address, signal).catch(() => undefined);
            if (picture || signal.aborted) break;
          }
        })(),
      ]);
      signal.throwIfAborted();
      if (found) {
        song = {
          ...named,
          isrc: named.isrc ?? found.isrc,
          durationSeconds: named.durationSeconds ?? found.durationSeconds,
          // A full date for the same year says more than the year alone.
          released: found.released && (!named.released ||
              named.released.length < found.released.length &&
                found.released.startsWith(named.released))
            ? found.released
            : named.released,
          links: mergeLinks(named.links, songLinks(found.pages)),
        };
      }
    }
    // Where a big service's page for the song is not known, a search stands in.
    song = {
      ...song,
      links: mergeLinks(song.links, searchLinks(song.title, song.artists)),
    };
    // Left-out fields stay out of the answer rather than travel as nothing.
    matches.push(
      Object.fromEntries(
        Object.entries({ ...song, ...(picture ? { cover: picture } : {}) })
          .filter(([, value]) => value !== undefined),
      ) as unknown as SongMatch,
    );
  }
  return { asked, matches };
}

type Source = "slash" | "menu" | "web" | "activity";
interface RecogniseRequest {
  actor: { userId: string; guildId?: string; channelId?: string };
  source: Source;
  /** Used for its extension only. */
  name: string;
  /** Where the bytes come from: a Discord attachment, or the request itself. */
  body: () => Promise<ReadableStream<Uint8Array>>;
}

async function readRequest(
  req: Request,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<RecogniseRequest> {
  const refuse = (message: string) =>
    new RecogniseError(400, message, "invalid");
  const actor = (value: {
    userId?: unknown;
    guildId?: unknown;
    channelId?: unknown;
  } | null | undefined) => {
    if (
      !value || !validDiscordId(value.userId as string) ||
      value.guildId !== undefined && !validDiscordId(value.guildId as string)
    ) throw refuse("Song recognition needs to know who is asking.");
    return {
      userId: value.userId as string,
      guildId: value.guildId as string | undefined,
      channelId: validDiscordId(value.channelId as string)
        ? value.channelId as string
        : undefined,
    };
  };
  // The bot sends where the attachment is; the website sends the file itself.
  if (req.headers.get("Content-Type")?.startsWith("application/json")) {
    const json = await readJson(req);
    if (!json || typeof json !== "object") throw refuse("Invalid request.");
    if (json.source !== undefined && !["slash", "menu"].includes(json.source)) {
      throw refuse("Invalid job source.");
    }
    const url = validateAttachmentUrl(json.url);
    return {
      actor: actor(json.actor),
      source: json.source ?? "slash",
      name: typeof json.name === "string" ? json.name : url.pathname,
      async body() {
        const file = await fetcher(url, { signal, redirect: "error" });
        if (!file.ok || !file.body) {
          await file.body?.cancel();
          throw new RecogniseError(
            422,
            "This attachment could not be downloaded. Attach the file again.",
            "invalid",
          );
        }
        if (Number(file.headers.get("content-length")) > MAX_INPUT_BYTES) {
          await file.body.cancel();
          throw new RecogniseError(413, "Input exceeds 100 MiB.", "invalid");
        }
        return file.body;
      },
    };
  }
  const query = new URL(req.url).searchParams;
  return {
    actor: actor({
      userId: query.get("userId"),
      guildId: query.get("guildId") ?? undefined,
    }),
    // The website's server says which of its two homes the upload came from.
    source: query.get("origin") === "activity" ? "activity" : "web",
    name: query.get("name") ?? "",
    body() {
      if (!req.body) throw refuse("Choose an audio or video file.");
      if (Number(req.headers.get("content-length")) > MAX_INPUT_BYTES) {
        throw new RecogniseError(413, "Input exceeds 100 MiB.", "invalid");
      }
      return Promise.resolve(req.body);
    },
  };
}

/**
 * How a recognition is filed in the usage records. Until "recognise" and
 * "web" are in the shared lists it is filed under the nearest existing names,
 * so that it is still counted.
 */
export function usageKeys(
  source: Source,
): Pick<JobRecord, "tool" | "type"> {
  const tools = metricTools as readonly string[];
  const sources = metricSources as readonly string[];
  return {
    tool: (tools.includes("recognise") ? "recognise" : "info") as JobRecord[
      "tool"
    ],
    type: sources.includes(source) ? source : "button",
  };
}

function failure(error: unknown): Response {
  const known = error instanceof HttpError;
  if (!known) {
    console.error(
      "Song recognition failed:",
      error instanceof Error ? error.message : "unknown error",
    );
  }
  const status = known ? error.status : 500;
  const code: RecogniseFailure = error instanceof RecogniseError
    ? error.code
    : status === 403
    ? "blocked"
    : status === 429
    ? "busy"
    : status >= 500
    ? "unavailable"
    : "invalid";
  return Response.json(
    { error: known ? error.message : songText.unavailable, code },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(status === 429 ? { "Retry-After": "5" } : {}),
      },
    },
  );
}

export interface RecogniseOptions {
  authorized?: (req: Request) => boolean;
  providers?: () => SongProviderClient[];
  getStore?: () => SettingsStore;
  budget?: RecognitionBudget;
  /** Downloads the attachment the bot points at. */
  fetcher?: typeof fetch;
  /** Fetches cover art. */
  cover?: IdentifyOptions["cover"];
  /** Finds the song's pages on the streaming services. */
  pages?: IdentifyOptions["pages"];
  record?: (job: JobRecord) => unknown;
}
/**
 * POST /recognise: names the song in an audio or video file. Internal route:
 * the bot and the website decide who may ask, and say who is asking.
 */
export async function handleRecognise(
  req: Request,
  options: RecogniseOptions = {},
): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  if (!(options.authorized ?? isAuthorized)(req)) {
    return new Response(null, { status: 401, headers });
  }
  try {
    if (req.method !== "POST") {
      throw new RecogniseError(405, "Unsupported method.", "invalid");
    }
    const signal = AbortSignal.any([
      req.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]);
    const request = await readRequest(req, options.fetcher ?? fetch, signal);
    // Blocked accounts are refused before anything is downloaded or counted.
    await assertAllowed(request.actor, options.getStore ?? settingsStore);
    const providers = (options.providers ?? providersFromEnv)();
    if (!providers.length) {
      throw new RecogniseError(503, songText.notSetUp, "not_set_up");
    }
    const allowance = options.budget ?? budget;
    allowance.check(request.actor.userId);
    return await withSlot(async () => {
      const started = performance.now();
      const directory = await Deno.makeTempDir({ prefix: "mpeg-v-song-" });
      const path = `${directory}/input`;
      let inputSize = 0;
      try {
        const file = await Deno.open(path, { write: true, createNew: true });
        await (await request.body()).pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              inputSize += chunk.length;
              if (inputSize > MAX_INPUT_BYTES) {
                throw new RecogniseError(
                  413,
                  "Input exceeds 100 MiB.",
                  "invalid",
                );
              }
              controller.enqueue(chunk);
            },
          }),
        ).pipeTo(file.writable, { signal });
        if (!inputSize) {
          throw new RecogniseError(400, "The file is empty.", "invalid");
        }
        const source = await songSource(path, signal);
        allowance.count(request.actor.userId);
        const result = await identify(source, providers, signal, {
          cover: options.cover,
          pages: options.pages,
        });
        if (options.record || recording()) {
          void (options.record ?? recordJob)({
            ...usageKeys(request.source),
            format: inputFormat(request.name),
            userId: request.actor.userId,
            guildId: request.actor.guildId,
            channelId: request.actor.channelId,
            milliseconds: performance.now() - started,
            inputSize,
            outputSize: 0,
            duration: source.duration,
          });
        }
        return Response.json(result, { headers });
      } catch (error) {
        if (signal.aborted && !(error instanceof RecogniseError)) {
          throw new RecogniseError(
            signal.reason?.name === "TimeoutError" ? 504 : 499,
            "Song recognition was cancelled or timed out.",
            "unavailable",
          );
        }
        throw error;
      } finally {
        await Deno.remove(directory, { recursive: true }).catch(() => {});
      }
    });
  } catch (error) {
    return failure(error);
  }
}
