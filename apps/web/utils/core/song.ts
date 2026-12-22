/**
 * Song recognition answers, shared by the worker that asks the recognition
 * services and by the bot and the website, which show the answer.
 */
export const songProviders = ["acoustid", "shazam"] as const;
export type SongProvider = typeof songProviders[number];
export const providerNames: Record<SongProvider, string> = {
  acoustid: "AcoustID",
  shazam: "Shazam",
};

/**
 * Where a match can be opened. Only these hosts are ever linked. `icon` names
 * the logo in Simple Icons and `color` is the brand's own colour from there.
 */
export const songServices = {
  apple: {
    label: "Apple Music",
    host: "music.apple.com",
    icon: "applemusic",
    color: "#FA243C",
  },
  spotify: {
    label: "Spotify",
    host: "open.spotify.com",
    icon: "spotify",
    color: "#1ED760",
  },
  youtube: {
    label: "YouTube",
    host: "www.youtube.com",
    icon: "youtube",
    color: "#FF0000",
  },
  deezer: {
    label: "Deezer",
    host: "www.deezer.com",
    icon: "deezer",
    color: "#A238FF",
  },
  shazam: {
    label: "Shazam",
    host: "www.shazam.com",
    icon: "shazam",
    color: "#0088FF",
  },
  musicbrainz: {
    label: "MusicBrainz",
    host: "musicbrainz.org",
    icon: "musicbrainz",
    color: "#BA478F",
  },
} as const;
const services = songServices;
export type SongService = keyof typeof songServices;
/** The order links are shown in. */
export const serviceOrder = Object.keys(songServices) as SongService[];
export interface SongLink {
  service: SongService;
  label: string;
  url: string;
}

/** What a song was released on, as far as a service says. */
export const releaseKinds = [
  "album",
  "single",
  "ep",
  "compilation",
  "soundtrack",
  "live",
  "remix",
  "mixtape",
  "broadcast",
  "other",
] as const;
export type ReleaseKind = typeof releaseKinds[number];
export const releaseKindNames: Record<ReleaseKind, string> = {
  album: "Album",
  single: "Single",
  ep: "EP",
  compilation: "Compilation",
  soundtrack: "Soundtrack",
  live: "Live recording",
  remix: "Remix",
  mixtape: "Mixtape",
  broadcast: "Broadcast",
  other: "Other release",
};

/** Cover art, carried inside the answer so nobody has to fetch it elsewhere. */
export const coverTypes = ["image/jpeg", "image/png", "image/webp"] as const;
export interface SongCover {
  type: typeof coverTypes[number];
  /** The picture, in Base64. */
  data: string;
}
/** The largest cover an answer carries. */
export const COVER_BYTES = 384 * 1024;

export interface SongMatch {
  title: string;
  artists: string[];
  album?: string;
  kind?: ReleaseKind;
  /** First release as far as it is known: 2019, 2019-03 or 2019-03-08. */
  released?: string;
  durationSeconds?: number;
  genre?: string;
  label?: string;
  /** The recording's international code. */
  isrc?: string;
  explicit?: boolean;
  /** How far into the song the file begins, when it is a part of one. */
  startsAt?: number;
  cover?: SongCover;
  /** How sure the service is, from 0 to 1. Absent when it gives no score. */
  score?: number;
  /** The services that named this song. */
  sources: SongProvider[];
  links: SongLink[];
}
export interface Recognition {
  /** The services that answered, whether or not they knew the song. */
  asked: SongProvider[];
  /** Best first. Empty when nothing matched. */
  matches: SongMatch[];
}

/** A score from here on counts as a sure match; nothing else is asked. */
export const CONFIDENT_SCORE = 0.8;
/** Matches below this are not shown at all. */
export const MINIMUM_SCORE = 0.5;
export const MAX_MATCHES = 3;

/** Why a recognition could not be answered, as the worker reports it. */
export const recogniseFailures = [
  "not_set_up",
  "busy",
  "limit",
  "unavailable",
  "blocked",
  "invalid",
] as const;
export type RecogniseFailure = typeof recogniseFailures[number];
export const songText = {
  notSetUp: "Song recognition is not set up here.",
  noMatch: "No match found.",
  noMatchHint:
    "Short clips, live recordings, remixes and speech over music are harder to match.",
  busy: "Song recognition is busy. Try again shortly.",
  limit: "You have reached today's limit for song recognition. Try again tomorrow.",
  unavailable: "Song recognition is unavailable right now. Try again later.",
  noAudio: "This file has no audio to listen to.",
} as const;


/**
 * The song's own page on each service, as far as it is known. Ids are checked
 * and addresses are cut down to the page itself before anything is linked.
 */
export interface KnownPages {
  /** Address of the song's page on Apple Music. */
  apple?: string;
  /** Spotify's id of the track. */
  spotify?: string;
  /** YouTube's id of a video of the song. */
  youtube?: string;
  /** Deezer's id of the track. */
  deezer?: string | number;
  /** Address of the song's page on Shazam. */
  shazam?: string;
  /** MusicBrainz id of the recording. */
  musicbrainz?: string;
}
/**
 * A search for the song on the services most people listen with, for when
 * the song's own page there is not known. `mergeLinks` puts these behind the
 * direct links, so a search is only ever the fallback.
 */
export function searchLinks(title: string, artists: readonly string[]): SongLink[] {
  const words = [...artists, title].join(" ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!words) return [];
  const query = encodeURIComponent(words);
  const link = (service: SongService, path: string): SongLink => ({
    service,
    label: services[service].label,
    url: `https://${services[service].host}${path}`,
  });
  return [
    link("apple", `/search?term=${query}`),
    link("spotify", `/search/${query}`),
    link("youtube", `/results?search_query=${query}`),
  ];
}

/**
 * Links to the song itself, one for each service that has a page for it.
 * A service where the song's page is not known gets no link here; see
 * `searchLinks` for the fallback.
 */
export function songLinks(known: KnownPages): SongLink[] {
  const link = (service: SongService, path: string): SongLink => ({
    service,
    label: services[service].label,
    url: `https://${services[service].host}${path}`,
  });
  /** The path of a page on the service's own host, without anything that tracks. */
  const page = (
    service: SongService,
    address: string | undefined,
    hosts: string[],
    shape: RegExp,
    keep: string[] = [],
  ) => {
    let url: URL;
    try {
      url = new URL(address ?? "");
    } catch {
      return undefined;
    }
    if (
      url.protocol !== "https:" || !hosts.includes(url.host) ||
      url.username || url.password || !shape.test(url.pathname)
    ) return undefined;
    const query = new URLSearchParams();
    for (const name of keep) {
      const value = url.searchParams.get(name);
      if (value) query.set(name, value);
    }
    const path = `${url.pathname}${query.size ? `?${query}` : ""}`;
    return path.length <= 400 ? link(service, path) : undefined;
  };
  const id = (service: SongService, value: unknown, shape: RegExp, path: string) =>
    shape.test(String(value ?? "")) ? link(service, `${path}${value}`) : undefined;
  return [
    // Songs Apple does not carry come with a link to its sign-up page instead.
    page(
      "apple",
      known.apple,
      ["music.apple.com", "geo.music.apple.com"],
      /^\/[a-z]{2}\/(?:album|song)\/./,
      ["i"],
    ),
    id("spotify", known.spotify, /^[A-Za-z\d]{22}$/, "/track/"),
    id("youtube", known.youtube, /^[\w-]{11}$/, "/watch?v="),
    id("deezer", known.deezer, /^\d{1,15}$/, "/track/"),
    page(
      "shazam",
      known.shazam,
      ["www.shazam.com"],
      /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:track|song)\/./i,
    ),
    id(
      "musicbrainz",
      known.musicbrainz?.toLowerCase(),
      /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/,
      "/recording/",
    ),
  ].filter((item) => item !== undefined);
}
/** Puts links from two sources together: one for each service, in the shown order. */
export function mergeLinks(first: SongLink[], next: SongLink[]): SongLink[] {
  return [
    ...first,
    ...next.filter((link) =>
      !first.some((earlier) => earlier.service === link.service)
    ),
  ].sort((a, b) =>
    serviceOrder.indexOf(a.service) - serviceOrder.indexOf(b.service)
  );
}

/** A list of names in a sentence: "Shazam", "Shazam and AcoustID". */
export function sourcesText(sources: readonly SongProvider[]): string {
  const names = sources.map((source) => providerNames[source]);
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
    : names[0] ?? "";
}
/** A plain statement of how sure a match is. */
export function confidenceText(
  match: Pick<SongMatch, "score" | "sources">,
): string {
  if (match.sources.length > 1) {
    return `Strong match: ${sourcesText(match.sources)} agree.`;
  }
  const by = sourcesText(match.sources);
  if (match.score === undefined) return by ? `Matched by ${by}.` : "Match found.";
  const percent = `${Math.round(match.score * 100)}%`;
  return match.score >= CONFIDENT_SCORE
    ? `Strong match (${percent})${by ? ` by ${by}` : ""}.`
    : `Possible match (${percent})${
      by ? ` by ${by}` : ""
    }. Check it before you rely on it.`;
}
/** Whether a match should be shown as one to double-check. */
export const unsure = (match: Pick<SongMatch, "score" | "sources">) =>
  match.sources.length < 2 && match.score !== undefined &&
  match.score < CONFIDENT_SCORE;
/** Length as minutes and seconds, such as 3:07. */
export function songLength(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(whole / 60), rest = whole % 60;
  return minutes >= 60
    ? `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${
      String(rest).padStart(2, "0")
    }`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}
const months = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const date = /^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?)?$/;
/** A release date in words, as exact as it is known: 8 March 2019, March 2019, 2019. */
export function releasedText(released: string): string {
  const [, year, month, day] = released.match(date) ?? [];
  if (!year) return "";
  return [day ? String(Number(day)) : "", month ? months[Number(month) - 1] : "", year]
    .filter(Boolean).join(" ");
}
/**
 * Where the song comes from, short enough for one line under its name: the
 * album, what kind of release that is, and the year. A single named like its
 * song does not repeat the name.
 */
export function releaseSummary(
  match: Pick<SongMatch, "title" | "album" | "kind" | "released">,
): string[] {
  const same = (a: string, b: string) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }) === 0;
  return [
    match.album && !(match.kind === "single" && same(match.album, match.title))
      ? match.album
      : "",
    match.kind ? releaseKindNames[match.kind] : "",
    match.released?.slice(0, 4) ?? "",
  ].filter(Boolean);
}
export interface SongFact {
  label: string;
  value: string;
  /** A code to copy, shown in fixed-width type. */
  code?: boolean;
}
/** Everything known about a match beyond its title and artists, in reading order. */
export function songFacts(match: SongMatch): SongFact[] {
  const fact = (label: string, value: string | undefined | false, code = false) =>
    value ? [{ label, value, ...(code ? { code } : {}) }] : [];
  return [
    ...fact("Album", match.album),
    ...fact("Release", match.kind && releaseKindNames[match.kind]),
    ...fact("Released", match.released && releasedText(match.released)),
    ...fact(
      "Length",
      match.durationSeconds !== undefined && songLength(match.durationSeconds),
    ),
    ...fact("Genre", match.genre),
    ...fact("Label", match.label),
    ...fact("Lyrics", match.explicit && "Explicit"),
    ...fact("ISRC", match.isrc, true),
    ...fact(
      "This file",
      match.startsAt !== undefined &&
        `starts ${songLength(match.startsAt)} into the song`,
    ),
  ];
}
/** A cover as an address a page can show without asking anyone for it. */
export const coverAddress = (cover: SongCover) =>
  `data:${cover.type};base64,${cover.data}`;

const clip = (value: unknown, limit: number) =>
  typeof value === "string"
    // Control characters and marks that reorder text have no place in a title.
    ? value.replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
      .replace(/\s+/g, " ").trim().slice(0, limit)
    : "";
const invalid = () => new Error("Invalid recognition result.");

/**
 * Checks an answer from the worker before any of it is shown. Text is cut to
 * size, numbers must be in range, links must point at the known services and
 * a cover must be a picture of a kind and size that is expected.
 */
export function parseRecognition(value: unknown): Recognition {
  const input = value as { asked?: unknown; matches?: unknown } | null;
  if (
    !input || typeof input !== "object" || !Array.isArray(input.matches) ||
    !Array.isArray(input.asked)
  ) throw invalid();
  const providers = (list: unknown) =>
    songProviders.filter((name) =>
      Array.isArray(list) && list.includes(name)
    );
  const matches: SongMatch[] = [];
  for (const item of input.matches.slice(0, MAX_MATCHES)) {
    if (!item || typeof item !== "object") throw invalid();
    const title = clip(item.title, 300);
    if (!title) throw invalid();
    const artists = (Array.isArray(item.artists) ? item.artists : [])
      .slice(0, 10).map((name: unknown) => clip(name, 200)).filter(Boolean);
    const album = clip(item.album, 300), genre = clip(item.genre, 80);
    const label = clip(item.label, 200);
    const links: SongLink[] = [];
    for (const link of Array.isArray(item.links) ? item.links.slice(0, 8) : []) {
      const service = link?.service as SongService;
      if (!Object.hasOwn(services, service) || typeof link.url !== "string") {
        continue;
      }
      let url: URL;
      try {
        url = new URL(link.url);
      } catch {
        continue;
      }
      if (
        url.protocol === "https:" && url.host === services[service].host &&
        !url.username && !url.password && link.url.length <= 512 &&
        !links.some((earlier) => earlier.service === service)
      ) {
        links.push({ service, label: services[service].label, url: url.href });
      }
    }
    const cover = item.cover;
    const picture = cover && typeof cover === "object" &&
        (coverTypes as readonly unknown[]).includes(cover.type) &&
        typeof cover.data === "string" && cover.data.length > 0 &&
        // Four characters of Base64 hold three bytes.
        cover.data.length <= Math.ceil(COVER_BYTES / 3) * 4 &&
        /^[A-Za-z\d+/]+={0,2}$/.test(cover.data)
      ? { type: cover.type, data: cover.data } as SongCover
      : undefined;
    const between = (number: unknown, least: number, most: number) =>
      typeof number === "number" && Number.isFinite(number) &&
      number >= least && number <= most;
    matches.push({
      title,
      artists,
      ...(album ? { album } : {}),
      ...((releaseKinds as readonly unknown[]).includes(item.kind)
        ? { kind: item.kind as ReleaseKind }
        : {}),
      ...(typeof item.released === "string" && releasedText(item.released)
        ? { released: item.released }
        : {}),
      ...(between(item.durationSeconds, 1, 86_400)
        ? { durationSeconds: item.durationSeconds }
        : {}),
      ...(genre ? { genre } : {}),
      ...(label ? { label } : {}),
      ...(typeof item.isrc === "string" && /^[A-Z]{2}[A-Z\d]{3}\d{7}$/.test(item.isrc)
        ? { isrc: item.isrc }
        : {}),
      ...(item.explicit === true ? { explicit: true } : {}),
      ...(between(item.startsAt, 1, 86_400) ? { startsAt: item.startsAt } : {}),
      ...(picture ? { cover: picture } : {}),
      ...(between(item.score, 0, 1) ? { score: item.score } : {}),
      sources: providers(item.sources),
      links,
    });
  }
  return { asked: providers(input.asked), matches };
}

/** The largest file the website sends for recognition. */
export const SONG_UPLOAD_BYTES = 25 * 1024 * 1024;
/**
 * The name an upload travels under: its extension only, which is all the
 * usage count needs. What the person called the file stays in the browser.
 */
export function uploadLabel(name: unknown): string {
  const extension = typeof name === "string"
    ? name.match(/\.([a-z\d]{1,8})$/i)?.[1]?.toLowerCase()
    : undefined;
  return extension ? `upload.${extension}` : "upload";
}
