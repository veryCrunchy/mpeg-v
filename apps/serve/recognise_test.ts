import { strict as assert } from "node:assert";
import {
  handleRecognise,
  hasChromaprint,
  identify,
  RecogniseError,
  RecognitionBudget,
  songSource,
  usageKeys,
} from "./recognise.ts";
import {
  acoustid,
  type AcoustidAnswer,
  acoustidMatches,
  fetchCover,
  type FoundSong,
  ProviderError,
  providersFromEnv,
  sameSong,
  shazam,
  type ShazamAnswer,
  shazamMatches,
  type SongProviderClient,
  type SongSource,
} from "./songProviders.ts";
import type { JobRecord } from "./metrics.ts";
import type { SettingsStore } from "./settingsStore.ts";
import {
  parseRecognition,
  searchLinks,
  songLinks,
  songText,
} from "../web/utils/core/song.ts";

const never = new AbortController().signal;
const source = (duration = 201.4): SongSource => ({
  duration,
  fingerprint: () => Promise.resolve("AQAAsynthetic"),
  signatures: () =>
    Promise.resolve([
      {
        uri: "data:audio/vnd.shazam.sig;base64,first",
        milliseconds: 11991,
        at: 44.5,
      },
      {
        uri: "data:audio/vnd.shazam.sig;base64,second",
        milliseconds: 11991,
        at: 56.5,
      },
    ]),
});
interface Call {
  url: string;
  init: RequestInit;
}
/** A fetch that records what was asked and answers from a list, in order. */
function fakeFetch(...answers: (Response | Error)[]) {
  const calls: Call[] = [];
  const fetcher = ((input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const next = answers.shift();
    assert.ok(next, "an unexpected request was made");
    return next instanceof Error
      ? Promise.reject(next)
      : Promise.resolve(next);
  }) as typeof fetch;
  return { fetcher, calls };
}
const gunzip = (body: unknown) =>
  new Response(
    new Blob([body as Uint8Array<ArrayBuffer>]).stream().pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).text();
const header = (call: Call, name: string) =>
  new Headers(call.init.headers).get(name);

const RECORDING = "cd2e7c47-16f5-46c6-a37c-a1eb7bf599ff";
const GROUP = "11111111-1111-4111-8111-111111111111";
const lookup = (score: number, extra: unknown[] = []) =>
  Response.json({
    status: "ok",
    results: [{
      id: "9ff43b6a-4f16-427c-93c2-92307ca505e0",
      score,
      recordings: [
        {
          id: RECORDING,
          title: "Lower Your Eyelids to Die With the Sun",
          duration: 639.2,
          artists: [{ id: "6d7b7cd4", name: "M83" }],
          releasegroups: [
            {
              id: "1",
              title: "Indie Hits",
              type: "Album",
              secondarytypes: ["Compilation"],
              releases: [{ id: "a", date: { year: 2001 } }],
            },
            {
              id: GROUP,
              title: "Before the Dawn Heals Us",
              type: "Album",
              releases: [
                { id: "b", date: { year: 2006, month: 3 } },
                { id: "c", date: { year: 2005 } },
                { id: "d" },
              ],
            },
          ],
        },
        // The same song on another release is not listed twice.
        {
          id: "00000000-0000-4000-8000-000000000001",
          title: "lower your eyelids to die with the sun",
          artists: [{ name: "M83" }],
        },
        // An id MusicBrainz no longer describes.
        { id: "00000000-0000-4000-8000-000000000002" },
        ...extra,
      ],
    }],
  });
const refusal = (code: number, status = 400) =>
  Response.json({ status: "error", error: { code, message: "refused" } }, {
    status,
  });

Deno.test("AcoustID is sent only the fingerprint and length, and its answer is read", async () => {
  const { fetcher, calls } = fakeFetch(lookup(0.97));
  const provider = acoustid({
    key: "synthetic-app-key",
    userKey: "synthetic-user-key",
    fetcher,
  });
  const matches = await provider.recognise(source(), never);
  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.equal(call.url, "https://api.acoustid.org/v2/lookup");
  assert.equal(call.init.method, "POST");
  // Keys travel in headers, never in the address.
  assert.equal(header(call, "Acoustid-App-Key"), "synthetic-app-key");
  assert.equal(header(call, "Acoustid-User-Key"), "synthetic-user-key");
  assert.equal(header(call, "Content-Encoding"), "gzip");
  const sent = new URLSearchParams(await gunzip(call.init.body));
  assert.deepEqual(Object.fromEntries(sent), {
    format: "json",
    meta: "recordings releasegroups releases compress",
    duration: "201",
    fingerprint: "AQAAsynthetic",
  });
  assert.deepEqual(matches, [{
    title: "Lower Your Eyelids to Die With the Sun",
    artists: ["M83"],
    // A plain album is preferred to a compilation, with its earliest date.
    album: "Before the Dawn Heals Us",
    kind: "album",
    released: "2005",
    durationSeconds: 639,
    score: 0.97,
    // The recording's own page. Nothing links to a search.
    links: [
      {
        service: "musicbrainz",
        label: "MusicBrainz",
        url: `https://musicbrainz.org/recording/${RECORDING}`,
      },
    ],
    // Cover art is filed under the album the song is shown with.
    covers: [`https://coverartarchive.org/release-group/${GROUP}/front-250`],
  }]);
  // What leaves the worker passes the check the bot and the website apply.
  const shown = matches.map(({ covers: _covers, ...match }) => ({
    ...match,
    sources: ["acoustid"],
  }));
  assert.deepEqual(
    parseRecognition({ asked: ["acoustid"], matches: shown }).matches,
    shown,
  );
  // Without a user key that header is not sent at all.
  const plain = fakeFetch(lookup(0.9));
  await acoustid({ key: "synthetic-app-key", fetcher: plain.fetcher })
    .recognise(source(), never);
  assert.equal(header(plain.calls[0]!, "Acoustid-User-Key"), null);
});

Deno.test("AcoustID answers with no match for unknown or unusable fingerprints", async () => {
  const { fetcher, calls } = fakeFetch(
    Response.json({ status: "ok", results: [] }),
    Response.json({
      status: "ok",
      results: [{ id: "x", score: 0.9 }],
    }),
    refusal(3),
  );
  const provider = acoustid({ key: "synthetic-app-key", fetcher });
  assert.deepEqual(await provider.recognise(source(), never), []);
  // A track id nobody has linked to a recording names no song.
  assert.deepEqual(await provider.recognise(source(), never), []);
  // Error 3: the fingerprint was too short to look up.
  assert.deepEqual(await provider.recognise(source(), never), []);
  // An empty fingerprint is not sent anywhere.
  assert.deepEqual(
    await provider.recognise({
      ...source(),
      fingerprint: () => Promise.resolve(""),
    }, never),
    [],
  );
  assert.equal(calls.length, 3);
});

Deno.test("AcoustID failures are told apart: keys, outages and slow-down requests", async () => {
  const kind = async (answer: Response | Error) => {
    const { fetcher } = fakeFetch(answer);
    try {
      await acoustid({ key: "synthetic-app-key", fetcher }).recognise(
        source(),
        never,
      );
    } catch (error) {
      assert.ok(error instanceof ProviderError);
      // Messages are logged, so they must never carry the key.
      assert.ok(!error.message.includes("synthetic-app-key"));
      return error.kind;
    }
    assert.fail("the lookup should have failed");
  };
  assert.equal(await kind(refusal(4)), "setup");
  assert.equal(await kind(refusal(6)), "setup");
  // From 1 January 2027 lookups without a user key are refused with code 21.
  assert.equal(await kind(refusal(21)), "setup");
  assert.equal(await kind(refusal(5, 500)), "unavailable");
  assert.equal(
    await kind(new Response("<html>bad gateway</html>", { status: 502 })),
    "unavailable",
  );
  assert.equal(await kind(new TypeError("network down")), "unavailable");
  assert.equal(await kind(refusal(14, 429)), "limited");
  assert.equal(await kind(new Response("slow down", { status: 429 })), "limited");
});

Deno.test("AcoustID lookups are spaced out and pause after a refusal, longer each time", async () => {
  let time = 1_000_000;
  const waits: number[] = [];
  const paced = fakeFetch(lookup(0.9), lookup(0.9), lookup(0.9), lookup(0.9));
  const provider = acoustid({
    key: "synthetic-app-key",
    fetcher: paced.fetcher,
    now: () => time,
    wait: (milliseconds) => {
      waits.push(milliseconds);
      time += milliseconds;
      return Promise.resolve();
    },
  });
  for (let index = 0; index < 3; index++) {
    await provider.recognise(source(), never);
    time += 100;
  }
  assert.deepEqual(waits, []);
  // The fourth lookup inside one second waits for the first to be a second old.
  await provider.recognise(source(), never);
  assert.deepEqual(waits, [700]);
  assert.equal(paced.calls.length, 4);

  time = 2_000_000;
  const refused = fakeFetch(refusal(14, 429), refusal(14, 429), lookup(0.9));
  const limited = acoustid({
    key: "synthetic-app-key",
    fetcher: refused.fetcher,
    now: () => time,
  });
  const fails = () =>
    assert.rejects(
      () => limited.recognise(source(), never),
      (error) => error instanceof ProviderError && error.kind === "limited",
    );
  await fails();
  // Nothing is sent while the pause lasts.
  time += 4_999;
  await fails();
  assert.equal(refused.calls.length, 1);
  time += 1;
  await fails();
  assert.equal(refused.calls.length, 2);
  // The second refusal in a row doubles the pause.
  time += 9_999;
  await fails();
  assert.equal(refused.calls.length, 2);
  time += 1;
  assert.equal((await limited.recognise(source(), never)).length, 1);
  assert.equal(refused.calls.length, 3);
});

Deno.test("AcoustID says what a song was released on, and when", () => {
  const recording = (group: Record<string, unknown>) => ({
    status: "ok",
    results: [{
      score: 0.9,
      recordings: [{
        title: "Synthetic Song",
        artists: [{ name: "The Testers" }],
        releasegroups: [{ title: "Fixtures", ...group }],
      }],
    }],
  });
  const read = (group: Record<string, unknown>) => {
    const [match] = acoustidMatches(recording(group));
    return [match!.kind, match!.released];
  };
  assert.deepEqual(read({ type: "Single" }), ["single", undefined]);
  assert.deepEqual(read({ type: "EP" }), ["ep", undefined]);
  // What a release group also is says more than "album".
  assert.deepEqual(
    read({ type: "Album", secondarytypes: ["Live"] }),
    ["live", undefined],
  );
  assert.deepEqual(
    read({ type: "Album", secondarytypes: ["Soundtrack", "Compilation"] }),
    ["soundtrack", undefined],
  );
  assert.deepEqual(
    read({ type: "Album", secondarytypes: ["DJ-mix"] }),
    ["mixtape", undefined],
  );
  // A kind nobody has heard of is left out, not guessed.
  assert.deepEqual(read({ type: "Hologram" }), [undefined, undefined]);
  // The earliest release, as exactly as that release is dated.
  assert.deepEqual(
    read({
      type: "Album",
      releases: [
        { date: { year: 2001, month: 5, day: 7 } },
        { date: { year: 1999, month: 12, day: 31 } },
        { date: { year: 2000 } },
        { date: { year: 1999, month: 13 } },
        { date: { year: 12 } },
      ],
    }),
    ["album", "1999"],
  );
  assert.deepEqual(
    read({ releases: [{ date: { year: 1999, month: 12, day: 31 } }] }),
    [undefined, "1999-12-31"],
  );
  // Answers that are not what was expected give nothing rather than throw.
  assert.deepEqual(acoustidMatches(null), []);
  assert.deepEqual(
    acoustidMatches({ results: "none" } as unknown as AcoustidAnswer),
    [],
  );
});

/** Shazam's answer for a known song, cut down from a real one. */
const tagged = {
  matches: [{
    id: "499373138",
    offset: 44.541015625,
    timeskew: 5.00679e-06,
    frequencyskew: 0.00024163723,
  }],
  location: { accuracy: 0.01 },
  timestamp: 1_700_000_000_000,
  timezone: "UTC",
  tagid: "78456764-1524-4385-9B4F-D3720298143F",
  track: {
    layout: "5",
    type: "MUSIC",
    key: "218585963",
    title: " Synthetic Song ",
    subtitle: "The Testers & Friends",
    images: {
      background: "https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/800x800cc.jpg",
      coverart: "https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/400x400cc.jpg",
      coverarthq: "https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/400x400cc.jpg",
    },
    share: {
      href: "https://www.shazam.com/track/218585963/synthetic-song",
    },
    hub: {
      type: "APPLEMUSIC",
      actions: [
        { name: "apple", type: "applemusicplay", id: "1667934060" },
        {
          name: "apple",
          type: "uri",
          uri: "https://audio-ssl.itunes.apple.com/preview.m4a",
        },
      ],
      providers: [{
        type: "SPOTIFY",
        actions: [{ type: "uri", uri: "spotify:search:Synthetic%20Song" }],
      }],
      explicit: true,
      options: [{
        caption: "OPEN IN",
        actions: [{
          name: "hub:applemusic:deeplink",
          type: "applemusicopen",
          uri:
            "https://music.apple.com/us/album/synthetic-song/1667933650?i=1667934060&mttnagencyid=s2n&mttnsiteid=125115&itscg=30201",
        }],
      }],
    },
    sections: [
      { type: "LYRICS", text: ["la"] },
      {
        type: "SONG",
        metadata: [
          { title: "Album", text: "Fixtures - Single" },
          { title: "Label", text: "Test Records" },
          { title: "Released", text: "2019" },
        ],
      },
      { type: "RELATED", url: "https://cdn.shazam.com/related" },
    ],
    url: "https://www.shazam.com/track/218585963/synthetic-song",
    genres: { primary: "Soundtrack" },
    isrc: "usuan1400011",
  },
};
const named: FoundSong = {
  title: "Synthetic Song",
  artists: ["The Testers & Friends"],
  // Apple marks singles and EPs in the album's name.
  album: "Fixtures",
  kind: "single",
  released: "2019",
  genre: "Soundtrack",
  label: "Test Records",
  isrc: "USUAN1400011",
  explicit: true,
  links: [
    {
      service: "apple",
      label: "Apple Music",
      // The song's own page, without the parts that track where a visit came from.
      url: "https://music.apple.com/us/album/synthetic-song/1667933650?i=1667934060",
    },
    {
      service: "shazam",
      label: "Shazam",
      url: "https://www.shazam.com/track/218585963/synthetic-song",
    },
  ],
  // A size that suits a card.
  covers: ["https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/300x300cc.jpg"],
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

Deno.test("Shazam is sent signatures only, a few at most, and its answer is read", async () => {
  const { fetcher, calls } = fakeFetch(
    json({ matches: [], tagid: "synthetic" }),
    json(tagged),
  );
  const provider = shazam({ fetcher, gapMs: 0, now: () => 1_700_000_000_000 });
  const matches = await provider.recognise(source(), never);
  // The second stretch began 56.5 seconds into the file and 44.5 into the
  // song: the song was already playing, so no start is claimed.
  assert.deepEqual(matches, [named]);
  // The first stretch was not known, so the second was asked. Then it stopped.
  assert.equal(calls.length, 2);
  const [first, second] = calls;
  const address = new URL(first!.url);
  assert.equal(address.host, "amp.shazam.com");
  assert.match(
    address.pathname,
    /^\/discovery\/v5\/en\/US\/iphone\/-\/tag\/[\dA-F-]{36}\/[\dA-F-]{36}$/,
  );
  assert.equal(first!.init.method, "POST");
  assert.equal(first!.init.redirect, "error");
  assert.deepEqual(JSON.parse(first!.init.body as string), {
    timezone: "UTC",
    signature: {
      uri: "data:audio/vnd.shazam.sig;base64,first",
      samplems: 11991,
    },
    timestamp: 1_700_000_000_000,
    context: {},
    geolocation: {},
  });
  assert.equal(
    JSON.parse(second!.init.body as string).signature.uri,
    "data:audio/vnd.shazam.sig;base64,second",
  );
  // Each request has its own ids: nothing ties two lookups together.
  assert.notEqual(first!.url, second!.url);
  // What leaves the worker passes the check the bot and the website apply.
  const { covers: _covers, ...shown } = named;
  assert.deepEqual(
    parseRecognition({
      asked: ["shazam"],
      matches: [{ ...shown, sources: ["shazam"] }],
    }).matches,
    [{ ...shown, sources: ["shazam"] }],
  );
});

Deno.test("Shazam says how far into the song a clip begins", () => {
  // The signature began 44.5 seconds into the song and 4 into the file.
  assert.equal(shazamMatches(tagged, 4)[0]!.startsAt, 41);
  // A file that begins with the song, give or take, is not a clip.
  assert.equal(shazamMatches(tagged, 43)[0]!.startsAt, undefined);
  assert.equal(shazamMatches(tagged, 60)[0]!.startsAt, undefined);
  assert.equal(
    shazamMatches({ ...tagged, matches: [] }, 4)[0]!.startsAt,
    undefined,
  );
});

Deno.test("Shazam answers that are short of detail, or not what was expected, are read as far as they go", () => {
  assert.deepEqual(shazamMatches(null), []);
  assert.deepEqual(shazamMatches({ matches: [] }), []);
  assert.deepEqual(shazamMatches({ track: "text" } as unknown as ShazamAnswer), []);
  assert.deepEqual(shazamMatches({ track: { subtitle: "No title" } }), []);
  const bare = shazamMatches({
    track: {
      title: "Song",
      images: { coverart: "https://example.com/400x400cc.jpg" },
      url: "https://example.com/track/1",
      hub: {
        explicit: "yes" as unknown as boolean,
        options: [{ actions: [{ uri: "https://music.apple.com.example/x" }] }],
      },
      sections: [{
        type: "SONG",
        metadata: [
          { title: "Album", text: "Long Player" },
          { title: "Released", text: "soon" },
        ],
      }],
      isrc: "not a code",
    },
  });
  assert.deepEqual(bare, [{
    title: "Song",
    artists: [],
    album: "Long Player",
    kind: "album",
    // Pictures and pages anywhere but the expected hosts are left out.
    links: [],
  }]);
});

Deno.test("Shazam finds no match for an unknown song or a silent file", async () => {
  const { fetcher, calls } = fakeFetch(
    json({ matches: [] }),
    json({ matches: [], track: { subtitle: "No title" } }),
  );
  const provider = shazam({ fetcher, gapMs: 0 });
  assert.deepEqual(await provider.recognise(source(), never), []);
  assert.equal(calls.length, 2);
  // No signature could be made: nothing is sent.
  assert.deepEqual(
    await provider.recognise({
      ...source(),
      signatures: () => Promise.resolve([]),
    }, never),
    [],
  );
  assert.equal(calls.length, 2);
  // However long the file, three stretches are the most that are sent.
  const many = fakeFetch(...Array.from({ length: 3 }, () => json({})));
  await shazam({ fetcher: many.fetcher, gapMs: 0 }).recognise({
    ...source(),
    signatures: () =>
      Promise.resolve(
        Array.from({ length: 9 }, (_, index) => ({
          uri: `data:audio/vnd.shazam.sig;base64,${index}`,
          milliseconds: 11991,
          at: index * 12,
        })),
      ),
  }, never);
  assert.equal(many.calls.length, 3);
});

Deno.test("Shazam requests are spaced out, and it is left alone after a refusal, longer each time", async () => {
  let clock = 0;
  const waits: number[] = [];
  const { fetcher, calls } = fakeFetch(
    json({ matches: [] }),
    json({ matches: [] }),
    new Response("slow down", { status: 429 }),
    json({}, 429),
    json(tagged),
    json({}, 503),
    new Error("offline"),
  );
  const provider = shazam({
    fetcher,
    now: () => clock,
    wait: (milliseconds) => {
      waits.push(milliseconds);
      clock += milliseconds;
      return Promise.resolve();
    },
    gapMs: 1500,
  });
  const limited = (error: unknown) =>
    error instanceof ProviderError && error.kind === "limited";
  const unavailable = (error: unknown) =>
    error instanceof ProviderError && error.kind === "unavailable";
  // Two stretches, one and a half seconds apart.
  assert.deepEqual(await provider.recognise(source(), never), []);
  assert.deepEqual(waits, [1500]);
  // Told to slow down: the lookup ends there.
  await assert.rejects(() => provider.recognise(source(), never), limited);
  assert.equal(calls.length, 3);
  // For the next minute nothing is sent at all.
  clock += 59_000;
  await assert.rejects(() => provider.recognise(source(), never), limited);
  assert.equal(calls.length, 3);
  // Refused again after the minute: the next pause is two minutes.
  clock += 2_000;
  await assert.rejects(() => provider.recognise(source(), never), limited);
  assert.equal(calls.length, 4);
  clock += 119_000;
  await assert.rejects(() => provider.recognise(source(), never), limited);
  assert.equal(calls.length, 4);
  clock += 2_000;
  assert.equal((await provider.recognise(source(), never)).length, 1);
  assert.equal(calls.length, 5);
  // Outages are not mistaken for a request to slow down.
  clock += 5_000;
  await assert.rejects(() => provider.recognise(source(), never), unavailable);
  clock += 5_000;
  await assert.rejects(() => provider.recognise(source(), never), unavailable);
  assert.equal(calls.length, 7);
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0]);
Deno.test("cover art is fetched only from the hosts the services point at, and only as a small picture", async () => {
  const direct = fakeFetch(new Response(JPEG));
  assert.deepEqual(
    await fetchCover(
      "https://is1-ssl.mzstatic.com/image/thumb/a/300x300cc.jpg",
      never,
      direct.fetcher,
    ),
    { type: "image/jpeg", data: btoa(String.fromCharCode(...JPEG)) },
  );
  assert.equal(direct.calls[0]!.init.redirect, "manual");
  // The Cover Art Archive sends callers on to the Internet Archive.
  const moved = fakeFetch(
    new Response(null, {
      status: 307,
      headers: { location: "https://archive.org/download/mbid-1/front.jpg" },
    }),
    new Response(null, {
      status: 302,
      headers: { location: "https://ia800.us.archive.org/1/items/front.jpg" },
    }),
    new Response(JPEG),
  );
  const archived = await fetchCover(
    "https://coverartarchive.org/release-group/11111111-1111-4111-8111-111111111111/front-250",
    never,
    moved.fetcher,
  );
  assert.equal(archived?.type, "image/jpeg");
  assert.equal(moved.calls.length, 3);
  // Anywhere else is not asked at all, whether named first or by a redirect.
  const none = fakeFetch();
  for (
    const address of [
      "https://example.com/cover.jpg",
      "http://is1-ssl.mzstatic.com/cover.jpg",
      "https://user:secret@coverartarchive.org/cover.jpg",
      "https://archive.org.example.com/cover.jpg",
      "not an address",
    ]
  ) assert.equal(await fetchCover(address, never, none.fetcher), undefined);
  assert.equal(none.calls.length, 0);
  const astray = fakeFetch(
    new Response(null, {
      status: 302,
      headers: { location: "http://127.0.0.1/latest/meta-data" },
    }),
  );
  assert.equal(
    await fetchCover("https://coverartarchive.org/x", never, astray.fetcher),
    undefined,
  );
  assert.equal(astray.calls.length, 1);
  // A missing picture, something that is not a picture, and one that is too
  // large all mean no cover.
  for (
    const answer of [
      new Response("not found", { status: 404 }),
      new Response("<html>"),
      new Response(new Uint8Array(400 * 1024).fill(0xff)),
      new Error("offline"),
    ]
  ) {
    assert.equal(
      await fetchCover(
        "https://coverartarchive.org/x",
        never,
        fakeFetch(answer).fetcher,
      ),
      undefined,
    );
  }
});

const provider = (
  name: SongProviderClient["name"],
  answer: (() => FoundSong[]) | ProviderError,
  asked: string[] = [],
): SongProviderClient => ({
  name,
  recognise() {
    asked.push(name);
    return answer instanceof ProviderError
      ? Promise.reject(answer)
      : Promise.resolve(answer());
  },
});
const song = (title: string, score?: number): FoundSong => ({
  title,
  artists: ["Synthetic Artist"],
  ...(score === undefined ? {} : { score }),
  links: [],
});
const quiet = {
  log: () => {},
  cover: () => Promise.resolve(undefined),
  pages: () => Promise.resolve({ pages: {} }),
};
const refused = (code: string, status: number) => (error: unknown) =>
  error instanceof RecogniseError && error.code === code &&
  error.status === status;

Deno.test("two services can mean the same song while writing it differently", () => {
  const one = (title: string, ...artists: string[]): FoundSong => ({
    title,
    artists,
    links: [],
  });
  assert.ok(sameSong(
    one("Monkeys Spinning Monkeys", "Kevin MacLeod"),
    one("Monkeys Spinning Monkeys", "Kevin MacLeod & Kevin"),
  ));
  assert.ok(sameSong(
    one("Déjà Vu (Remastered 2011)", "Beyoncé", "Jay-Z"),
    one("deja vu", "Beyonce feat. JAY Z"),
  ));
  // Without artists on one side the title has to do.
  assert.ok(sameSong(one("Intro"), one("Intro", "Somebody")));
  assert.ok(!sameSong(one("Intro", "Somebody"), one("Intro", "Another Band")));
  assert.ok(!sameSong(one("Intro", "Somebody"), one("Outro", "Somebody")));
  // A title that is all brackets is still a title.
  assert.ok(sameSong(one("(Untitled)", "Band"), one("untitled", "Band")));
});

Deno.test("every service is asked, and a song they agree on carries what both know", async () => {
  const asked: string[] = [], fetched: string[] = [];
  const looked: unknown[] = [];
  const picture = { type: "image/jpeg" as const, data: "AAAA" };
  const result = await identify(
    source(),
    [
      provider("acoustid", () => [{
        title: "Synthetic Song",
        artists: ["The Testers"],
        album: "Fixtures (Deluxe)",
        kind: "album",
        released: "2019-03-08",
        durationSeconds: 125,
        score: 0.62,
        links: songLinks({ musicbrainz: RECORDING }),
        covers: ["https://coverartarchive.org/release-group/1/front-250"],
      }], asked),
      provider("shazam", () => [named], asked),
    ],
    never,
    {
      log: () => {},
      pages: (song) => {
        looked.push(song);
        return Promise.resolve({
          pages: {
            spotify: "4cOdK2wGLETKBW3PvgPWqT",
            youtube: "dQw4w9WgXcQ",
            deezer: 2124184357,
          },
          // Already known, so these are not taken from the lookup.
          isrc: "ZZZZZ0000000",
          durationSeconds: 999,
          released: "2019-10-10",
        });
      },
      cover: (address) => {
        fetched.push(address);
        // Apple has none this time, so the archive is asked next.
        return Promise.resolve(
          address.includes("mzstatic") ? undefined : picture,
        );
      },
    },
  );
  assert.deepEqual(asked, ["acoustid", "shazam"]);
  assert.deepEqual(result, {
    asked: ["acoustid", "shazam"],
    matches: [{
      // Names as the first service wrote them.
      title: "Synthetic Song",
      artists: ["The Testers"],
      // The album and what kind of release it is come from the same service.
      album: "Fixtures (Deluxe)",
      kind: "album",
      // The same year, said more exactly.
      released: "2019-03-08",
      durationSeconds: 125,
      genre: "Soundtrack",
      label: "Test Records",
      isrc: "USUAN1400011",
      explicit: true,
      cover: picture,
      score: 0.62,
      sources: ["acoustid", "shazam"],
      // One link for each service that has the song's own page, in a fixed order.
      links: [
        named.links[0],
        {
          service: "spotify",
          label: "Spotify",
          url: "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
        },
        {
          service: "youtube",
          label: "YouTube",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        },
        {
          service: "deezer",
          label: "Deezer",
          url: "https://www.deezer.com/track/2124184357",
        },
        named.links[1],
        {
          service: "musicbrainz",
          label: "MusicBrainz",
          url: `https://musicbrainz.org/recording/${RECORDING}`,
        },
      ],
    }],
  });
  assert.deepEqual(fetched, [
    "https://is1-ssl.mzstatic.com/image/thumb/a/b/c.jpg/300x300cc.jpg",
    "https://coverartarchive.org/release-group/1/front-250",
  ]);
  // The lookups are told the song and its code, and nothing else.
  assert.deepEqual(
    looked.map((song) => {
      const { title, artists, isrc } = song as FoundSong;
      return { title, artists, isrc };
    }),
    [{ title: "Synthetic Song", artists: ["The Testers"], isrc: "USUAN1400011" }],
  );
  // The answer is what the bot and the website accept, unchanged.
  assert.deepEqual(parseRecognition(JSON.parse(JSON.stringify(result))), result);
});

Deno.test("services that name different songs are both shown, the surer one first", async () => {
  const order = async (score: number) =>
    (await identify(
      source(),
      [
        provider("acoustid", () => [song("By fingerprint", score)]),
        provider("shazam", () => [{ ...song("By signature"), covers: ["x"] }]),
      ],
      never,
      quiet,
    )).matches.map((match) => [match.title, match.sources]);
  // Shazam gives no score: its answers rank just under a very sure one.
  assert.deepEqual(await order(0.97), [
    ["By fingerprint", ["acoustid"]],
    ["By signature", ["shazam"]],
  ]);
  assert.deepEqual(await order(0.6), [
    ["By signature", ["shazam"]],
    ["By fingerprint", ["acoustid"]],
  ]);
  // A very low score is not shown at all.
  assert.deepEqual(await order(0.3), [["By signature", ["shazam"]]]);
  // Agreement outranks any single answer, however sure.
  const agreed = await identify(
    source(),
    [
      provider("acoustid", () => [song("Other", 0.99), song("Agreed", 0.55)]),
      provider("shazam", () => [song("Agreed")]),
    ],
    never,
    quiet,
  );
  assert.deepEqual(
    agreed.matches.map((match) => [match.title, match.sources.length]),
    [["Agreed", 2], ["Other", 1]],
  );
  // Only the song that is shown first gets its cover fetched.
  const fetched: string[] = [];
  await identify(
    source(),
    [
      provider("acoustid", () => [{ ...song("First", 0.99), covers: ["one"] }]),
      provider("shazam", () => [{ ...song("Second"), covers: ["two"] }]),
    ],
    never,
    {
      ...quiet,
      cover: (address) => {
        fetched.push(address);
        return Promise.reject(new Error("offline"));
      },
    },
  );
  assert.deepEqual(fetched, ["one"]);
});

Deno.test("no match is an answer, and one service failing does not hide the other's", async () => {
  const logged: string[] = [];
  assert.deepEqual(
    await identify(
      source(),
      [provider("acoustid", () => []), provider("shazam", () => [])],
      never,
      quiet,
    ),
    { asked: ["acoustid", "shazam"], matches: [] },
  );
  const partial = await identify(
    source(),
    [
      provider("acoustid", new ProviderError("limited", "AcoustID is busy.")),
      provider("shazam", () => [song("Found anyway")]),
    ],
    never,
    { ...quiet, log: (message) => logged.push(message) },
  );
  assert.deepEqual(partial.asked, ["shazam"]);
  assert.deepEqual(partial.matches, [{
    ...song("Found anyway"),
    sources: ["shazam"],
    // No page of its own is known, so the big services get a search.
    links: searchLinks("Found anyway", ["Synthetic Artist"]),
  }]);
  // The log says which service and why, and nothing about the file.
  assert.deepEqual(logged, ["Song recognition: AcoustID is busy."]);
  // One service down and the other with no match is still "no match".
  assert.deepEqual(
    await identify(
      source(),
      [
        provider("acoustid", () => []),
        provider("shazam", new ProviderError("unavailable", "Down.")),
      ],
      never,
      quiet,
    ),
    { asked: ["acoustid"], matches: [] },
  );
  // Anything that is not a service's failure is not swallowed.
  await assert.rejects(
    () =>
      identify(
        source(),
        [{
          name: "shazam",
          recognise: () => Promise.reject(new TypeError("a bug")),
        }],
        never,
        quiet,
      ),
    TypeError,
  );
});

Deno.test("when no service can answer, the reason is named: not set up, busy or unavailable", async () => {
  const fails = (providers: SongProviderClient[]) =>
    identify(source(), providers, never, quiet);
  await assert.rejects(() => fails([]), refused("not_set_up", 503));
  await assert.rejects(
    () =>
      fails([
        provider("acoustid", new ProviderError("setup", "Key refused.")),
      ]),
    refused("not_set_up", 503),
  );
  await assert.rejects(
    () =>
      fails([
        provider("acoustid", new ProviderError("setup", "Key refused.")),
        provider("shazam", new ProviderError("limited", "Slow down.")),
      ]),
    refused("busy", 429),
  );
  await assert.rejects(
    () =>
      fails([
        provider("acoustid", new ProviderError("unavailable", "Down.")),
        provider("shazam", new ProviderError("unavailable", "Down.")),
      ]),
    refused("unavailable", 503),
  );
});

Deno.test("both services are free and on: Shazam unless switched off, AcoustID once it has its key", () => {
  const env = (values: Record<string, string>) => (name: string) =>
    values[name];
  const names = (values: Record<string, string>) =>
    providersFromEnv(env(values)).map((item) => item.name);
  assert.deepEqual(names({}), ["shazam"]);
  assert.deepEqual(names({ ACOUSTID_KEY: "  " }), ["shazam"]);
  assert.deepEqual(names({ ACOUSTID_KEY: "synthetic" }), ["acoustid", "shazam"]);
  for (const off of ["false", "0", "off", "No"]) {
    assert.deepEqual(names({ SHAZAM: off }), []);
    assert.deepEqual(
      names({ SHAZAM: off, ACOUSTID_KEY: "synthetic" }),
      ["acoustid"],
    );
  }
  assert.deepEqual(names({ SHAZAM: "true" }), ["shazam"]);
  // The same settings give the same clients, so pacing carries over.
  const first = providersFromEnv(env({ ACOUSTID_KEY: "synthetic" }));
  assert.equal(providersFromEnv(env({ ACOUSTID_KEY: "synthetic" })), first);
});

Deno.test("each account has a recognition allowance per minute and per day", () => {
  const budget = new RecognitionBudget(2, 3);
  const start = 1_000_000;
  const refusedWith = (code: string, now: number) =>
    assert.throws(
      () => budget.check("100", now),
      (error) => error instanceof RecogniseError && error.code === code,
    );
  budget.check("100", start);
  budget.count("100", start);
  budget.count("100", start + 1_000);
  refusedWith("busy", start + 2_000);
  // Another account is not affected.
  budget.check("200", start + 2_000);
  budget.check("100", start + 61_000);
  budget.count("100", start + 61_000);
  refusedWith("limit", start + 200_000);
  // A day after the first one, there is room again.
  budget.check("100", start + 86_400_000);
});

Deno.test("recognitions are filed in the usage records under a name the records accept", async () => {
  const { metricSources, metricTools } = await import(
    "../web/utils/core/metrics.ts"
  );
  for (const origin of ["slash", "menu", "web", "activity"] as const) {
    const keys = usageKeys(origin);
    assert.ok((metricTools as readonly string[]).includes(keys.tool));
    assert.ok((metricSources as readonly string[]).includes(keys.type));
  }
  assert.equal(usageKeys("menu").type, "menu");
  assert.equal(usageKeys("activity").type, "activity");
});

async function tone(seconds: number, video = false): Promise<Uint8Array> {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-song-test-" });
  const path = `${directory}/tone.${video ? "mp4" : "wav"}`;
  try {
    const { success } = await new Deno.Command("ffmpeg", {
      args: [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        video
          ? `color=c=black:s=64x64:d=${seconds}`
          // A wavering tone, so the fingerprint is more than one repeated value.
          : `sine=frequency=440:duration=${seconds},tremolo=f=3:d=0.8`,
        ...(video ? ["-an", "-pix_fmt", "yuv420p"] : ["-c:a", "pcm_s16le"]),
        path,
      ],
      stdout: "null",
      stderr: "null",
    }).output();
    assert.ok(success, "FFmpeg could not make the test tone");
    return await Deno.readFile(path);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
}
async function withFile<T>(
  bytes: Uint8Array,
  work: (path: string) => Promise<T>,
): Promise<T> {
  const directory = await Deno.makeTempDir({ prefix: "mpeg-v-song-test-" });
  try {
    await Deno.writeFile(`${directory}/input`, bytes);
    return await work(`${directory}/input`);
  } finally {
    await Deno.remove(directory, { recursive: true });
  }
}

Deno.test("FFmpeg makes a real Chromaprint fingerprint and real Shazam signatures from a tone", async () => {
  assert.equal(
    await hasChromaprint(),
    true,
    "this FFmpeg has no chromaprint muxer",
  );
  await withFile(await tone(40), async (path) => {
    const song = await songSource(path, never);
    assert.ok(Math.abs(song.duration - 40) < 0.5);
    const fingerprint = await song.fingerprint();
    // Chromaprint's compressed form in URL-safe Base64; "AQ" is algorithm 1.
    assert.match(fingerprint, /^AQ[A-Za-z\d_-]{20,}$/);
    // Made once, however many services ask.
    assert.equal(song.fingerprint(), song.fingerprint());
    // Three stretches of about twelve seconds from the middle of the file,
    // in the form Shazam reads.
    const signatures = await song.signatures();
    assert.equal(signatures.length, 3);
    assert.deepEqual(
      signatures.map((signature) => Math.round(signature.at)),
      [2, 14, 26],
    );
    for (const signature of signatures) {
      assert.match(
        signature.uri,
        /^data:audio\/vnd\.shazam\.sig;base64,[A-Za-z\d+/]+=*$/,
      );
      assert.ok(signature.milliseconds > 10_000);
      assert.ok(signature.milliseconds <= 12_000);
    }
  });
});

Deno.test("a file with no audio is refused before any service is asked", async () => {
  const refusedHere = refused("invalid", 422);
  await withFile(await tone(1, true), async (path) => {
    await assert.rejects(() => songSource(path, never), refusedHere);
  });
  await withFile(new TextEncoder().encode("not media"), async (path) => {
    await assert.rejects(() => songSource(path, never), refusedHere);
  });
});

const store = (blocked: string[] = []) =>
  ({
    getBlock: (_scope: string, id: string) =>
      Promise.resolve(blocked.includes(id) ? { id } : undefined),
  }) as unknown as SettingsStore;
const upload = (bytes: Uint8Array, query = "userId=100&name=song.wav") =>
  new Request(`http://localhost/recognise?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: new Uint8Array(bytes),
  });
const open = {
  authorized: () => true,
  getStore: () => store(),
  // Nothing in these tests may reach a real service.
  pages: () => Promise.resolve({ pages: {} }),
};

Deno.test("the route refuses callers without the service token, and says when nothing is set up", async () => {
  const closed = await handleRecognise(upload(new Uint8Array(4)), {
    authorized: () => false,
  });
  assert.equal(closed.status, 401);
  assert.equal(closed.headers.get("Cache-Control"), "no-store");
  const { handleRequest } = await import("./main.ts");
  assert.equal(
    (await handleRequest(
      new Request("http://localhost/recognise", {
        method: "POST",
        headers: { Authorization: "Bearer undefined" },
      }),
    )).status,
    401,
  );
  const unset = await handleRecognise(upload(new Uint8Array(4)), {
    ...open,
    // Shazam needs no key, so "nothing set up" means it was switched off too.
    providers: () =>
      providersFromEnv((name) => name === "SHAZAM" ? "off" : undefined),
  });
  assert.equal(unset.status, 503);
  assert.equal(unset.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await unset.json(), {
    error: songText.notSetUp,
    code: "not_set_up",
  });
  const wrong = await handleRecognise(
    new Request("http://localhost/recognise?userId=100"),
    open,
  );
  assert.equal(wrong.status, 405);
});

Deno.test("the route checks who is asking, the block list and the allowance before any work", async () => {
  const asked: string[] = [];
  const options = {
    ...open,
    providers: () => [provider("acoustid", () => [song("Sure", 0.9)], asked)],
  };
  const anonymous = await handleRecognise(
    upload(new Uint8Array(4), "name=song.wav"),
    options,
  );
  assert.equal(anonymous.status, 400);
  assert.equal((await anonymous.json()).code, "invalid");
  const blocked = await handleRecognise(upload(new Uint8Array(4)), {
    ...options,
    getStore: () => store(["100"]),
  });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, "blocked");
  const budget = new RecognitionBudget(5, 1);
  budget.count("100");
  const spent = await handleRecognise(upload(new Uint8Array(4)), {
    ...options,
    budget,
  });
  assert.equal(spent.status, 429);
  assert.deepEqual(await spent.json(), { error: songText.limit, code: "limit" });
  // Only Discord's own attachment addresses are downloaded.
  const elsewhere = await handleRecognise(
    new Request("http://localhost/recognise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://example.com/attachments/1/2/song.mp3",
        actor: { userId: "100" },
      }),
    }),
    options,
  );
  assert.equal(elsewhere.status, 400);
  const silent = await handleRecognise(
    upload(new TextEncoder().encode("not media")),
    options,
  );
  assert.equal(silent.status, 422);
  assert.deepEqual(await silent.json(), {
    error: songText.noAudio,
    code: "invalid",
  });
  assert.deepEqual(asked, []);
});

Deno.test("the route names the song in an uploaded file or a Discord attachment and records the job", async () => {
  const bytes = await tone(20);
  const records: JobRecord[] = [];
  const seen: { duration: number; fingerprint: string }[] = [];
  const budget = new RecognitionBudget(2, 30);
  const options = {
    ...open,
    budget,
    record: (job: JobRecord) => records.push(job),
    providers: (): SongProviderClient[] => [{
      name: "acoustid",
      async recognise(input) {
        seen.push({
          duration: input.duration,
          fingerprint: await input.fingerprint(),
        });
        return [song("Sure", 0.91)];
      },
    }],
  };
  const response = await handleRecognise(upload(bytes), options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), {
    asked: ["acoustid"],
    matches: [{
      ...song("Sure", 0.91),
      sources: ["acoustid"],
      links: searchLinks("Sure", ["Synthetic Artist"]),
    }],
  });
  assert.match(seen[0]!.fingerprint, /^AQ[A-Za-z\d_-]{20,}$/);
  assert.equal(Math.round(seen[0]!.duration), 20);

  const { fetcher, calls } = fakeFetch(new Response(new Uint8Array(bytes)));
  const fromDiscord = await handleRecognise(
    new Request("http://localhost/recognise", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: "https://cdn.discordapp.com/attachments/1/2/My%20Song.WAV?ex=1",
        name: "My Song.WAV",
        source: "menu",
        actor: { userId: "100", guildId: "200", channelId: "300" },
      }),
    }),
    { ...options, fetcher },
  );
  assert.equal(fromDiscord.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]!.url).hostname, "cdn.discordapp.com");
  assert.equal(calls[0]!.init.redirect, "error");

  assert.equal(records.length, 2);
  const [web, menu] = records as [JobRecord, JobRecord];
  assert.deepEqual(
    { ...web, milliseconds: 0, duration: Math.round(web.duration!) },
    {
      ...usageKeys("web"),
      // The extension only: file names are never recorded.
      format: "wav",
      userId: "100",
      guildId: undefined,
      channelId: undefined,
      milliseconds: 0,
      inputSize: bytes.length,
      outputSize: 0,
      duration: 20,
    },
  );
  assert.deepEqual(
    [menu.type, menu.format, menu.guildId, menu.channelId],
    ["menu", "wav", "200", "300"],
  );
  // Both recognitions count towards the account's allowance.
  assert.throws(() => budget.check("100"), refused("busy", 429));
});
