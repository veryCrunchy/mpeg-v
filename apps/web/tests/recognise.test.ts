import { strict as assert } from "node:assert";
import { test } from "node:test";
import { recogniseUpload, SongAllowance } from "../server/utils/recognise";
import { verifyDiscordToken } from "../server/utils/discord";
import {
  confidenceText,
  coverAddress,
  parseRecognition,
  releasedText,
  songFacts,
  type SongMatch,
  sourcesText,
  unsure,
  SONG_UPLOAD_BYTES,
  songLength,
  mergeLinks,
  releaseSummary,
  searchLinks,
  songLinks,
  songText,
  uploadLabel,
} from "../utils/core/song";
import { findSong, songOutcome, type SongUpload } from "../utils/songMatch";

const RECORDING = "cd2e7c47-16f5-46c6-a37c-a1eb7bf599ff";
const match: SongMatch = {
  title: "Warriors",
  artists: ["Imagine Dragons"],
  album: "Warriors",
  kind: "single",
  released: "2014-09-18",
  durationSeconds: 170,
  score: 0.93,
  sources: ["acoustid"],
  links: songLinks({
    apple: "https://music.apple.com/us/album/warriors/1440831203?i=1440831624",
    spotify: "1lgN0A2Vki2FTON5PYq42m",
    youtube: "fmI_Ndrxy14",
    deezer: "86229431",
    musicbrainz: RECORDING,
  }),
};
const refused = (statusCode: number, code: string, statusMessage?: string) =>
(error: any) =>
  error.statusCode === statusCode && error.data?.code === code &&
  (statusMessage === undefined || error.statusMessage === statusMessage);
interface Call {
  url: URL;
  init: RequestInit;
}
function worker(answer: Response | Error) {
  const calls: Call[] = [];
  const fetcher = ((url: URL, init: RequestInit = {}) => {
    calls.push({ url: new URL(url), init });
    return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
  }) as typeof fetch;
  return { fetcher, calls };
}
const request = {
  base: "http://worker.example:3000",
  token: "synthetic-service-token",
  userId: "100",
  name: "My Private Mix (final).MP3",
  bytes: new Uint8Array([1, 2, 3]),
};

test("only a Discord sign-in for this app may ask for a recognition", async () => {
  // No token, or something that is not one: refused before Discord is asked.
  const unasked = (() => assert.fail("Discord was asked")) as typeof fetch;
  for (const header of [undefined, "", "Bearer short", "Basic abcdefghijkl", "abcdefghijklmnop"]) {
    await assert.rejects(
      () => verifyDiscordToken(header, "100", unasked),
      { statusCode: 401 },
    );
  }
  const discord = (body: unknown, status = 200) =>
    (async () => Response.json(body, { status })) as typeof fetch;
  // A token Discord no longer accepts.
  await assert.rejects(
    () => verifyDiscordToken("Bearer synthetic-token", "100", discord({}, 401)),
    { statusCode: 401 },
  );
  const grant = (application: string) => ({
    application: { id: application },
    scopes: ["identify"],
    user: { id: "55" },
    expires: new Date(Date.now() + 60_000).toISOString(),
  });
  // A token made for some other app is not a sign-in here.
  await assert.rejects(
    () => verifyDiscordToken("Bearer synthetic-token", "100", discord(grant("999"))),
    { statusCode: 403 },
  );
  // The website's sign-in and the Activity's both arrive as this kind of token.
  assert.equal(
    (await verifyDiscordToken("Bearer synthetic-token", "100", discord(grant("100")))).id,
    "55",
  );
});

test("each account has a small recognition allowance, checked before its file is read", () => {
  const allowance = new SongAllowance(2, 3);
  const start = 1_000_000;
  allowance.check("100", start);
  allowance.count("100", start);
  allowance.count("100", start + 1_000);
  assert.throws(
    () => allowance.check("100", start + 2_000),
    refused(429, "busy", songText.busy),
  );
  // One account's use does not count against another's.
  allowance.check("200", start + 2_000);
  allowance.check("100", start + 61_000);
  allowance.count("100", start + 61_000);
  assert.throws(
    () => allowance.check("100", start + 200_000),
    refused(429, "limit", songText.limit),
  );
  // Checking alone never uses anything up.
  for (let index = 0; index < 10; index++) allowance.check("200", start);
  allowance.check("100", start + 86_400_000);
  // The defaults: five a minute and thirty a day.
  const usual = new SongAllowance();
  for (let index = 0; index < 5; index++) usual.count("100", start);
  assert.throws(() => usual.check("100", start), refused(429, "busy"));
  for (let index = 0; index < 25; index++) usual.count("100", start + 120_000 + index * 60_000);
  assert.throws(() => usual.check("100", start + 3_600_000), refused(429, "limit"));
});

test("uploads have a size limit and only their extension is passed on", () => {
  assert.equal(SONG_UPLOAD_BYTES, 25 * 1024 * 1024);
  assert.equal(uploadLabel("My Private Mix (final).MP3"), "upload.mp3");
  assert.equal(uploadLabel("clip.webm"), "upload.webm");
  assert.equal(uploadLabel("no extension"), "upload");
  assert.equal(uploadLabel("../../etc/passwd"), "upload");
  assert.equal(uploadLabel(["a.mp3"]), "upload");
  assert.equal(uploadLabel(undefined), "upload");
});

test("the file goes to the worker for the verified account and the answer is checked", async () => {
  const { fetcher, calls } = worker(
    Response.json({
      asked: ["acoustid", "someone"],
      matches: [{
        ...match,
        links: [...match.links, {
          service: "shazam",
          label: "Shazam",
          url: "https://evil.example/phish",
        }],
      }],
      extra: "ignored",
    }),
  );
  const result = await recogniseUpload(request, fetcher);
  assert.equal(calls.length, 1);
  const { url, init } = calls[0]!;
  assert.equal(url.origin + url.pathname, "http://worker.example:3000/recognise");
  // The account comes from the verified sign-in. The file's name stays behind.
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    userId: "100",
    name: "upload.mp3",
  });
  // The Activity is named, so its lookups are not counted as the website's.
  const inDiscord = worker(Response.json({ asked: [], matches: [] }));
  await recogniseUpload({ ...request, origin: "activity" }, inDiscord.fetcher);
  assert.equal(inDiscord.calls[0]!.url.searchParams.get("origin"), "activity");
  assert.equal(init.method, "POST");
  const headers = new Headers(init.headers);
  assert.equal(headers.get("Authorization"), "Bearer synthetic-service-token");
  assert.equal(headers.get("Content-Type"), "application/octet-stream");
  assert.deepEqual(new Uint8Array(init.body as Uint8Array), request.bytes);
  // Links to anywhere but the known services are dropped, and so are
  // services nobody has heard of.
  assert.deepEqual(result, { asked: ["acoustid"], matches: [match] });
  const none = await recogniseUpload(
    request,
    worker(Response.json({ asked: ["shazam"], matches: [] })).fetcher,
  );
  assert.deepEqual(none, { asked: ["shazam"], matches: [] });
  // An answer with cover art in it is larger than one without, and still fits.
  const cover = { type: "image/jpeg", data: "A".repeat(400_000) };
  const pictured = await recogniseUpload(
    request,
    worker(Response.json({
      asked: ["shazam"],
      matches: [{ ...match, cover }],
    })).fetcher,
  );
  assert.deepEqual(pictured.matches[0]!.cover, cover);
});

test("refusals reach the page with a plain message and a code it can act on", async () => {
  const answer = (status: number, error: string, code?: string) =>
    worker(Response.json({ error, code }, { status })).fetcher;
  // No worker configured, or no keys on the worker: not set up, said plainly.
  const unasked = (() => assert.fail("the worker was asked")) as typeof fetch;
  await assert.rejects(
    () => recogniseUpload({ ...request, base: "" }, unasked),
    refused(503, "not_set_up", songText.notSetUp),
  );
  await assert.rejects(
    () => recogniseUpload({ ...request, token: "" }, unasked),
    refused(503, "not_set_up"),
  );
  await assert.rejects(
    () => recogniseUpload(request, answer(503, songText.notSetUp, "not_set_up")),
    refused(503, "not_set_up", songText.notSetUp),
  );
  // An account that is not a Discord ID is never sent anywhere.
  await assert.rejects(
    () => recogniseUpload({ ...request, userId: "100&guildId=1" }, unasked),
    refused(503, "unavailable"),
  );
  const blocked = "Your account can no longer use MPEG-V because of a terms of service violation.";
  await assert.rejects(
    () => recogniseUpload(request, answer(403, blocked, "blocked")),
    refused(403, "blocked", blocked),
  );
  await assert.rejects(
    () => recogniseUpload(request, answer(429, songText.limit, "limit")),
    refused(429, "limit", songText.limit),
  );
  await assert.rejects(
    () => recogniseUpload(request, answer(422, songText.noAudio, "invalid")),
    refused(422, "invalid", songText.noAudio),
  );
  // Outages, time-outs and a refused service token all read the same, and
  // never as 502 or 504, which the proxies in front replace with their own page.
  for (
    const fetcher of [
      answer(500, "stack trace at 10.0.0.1", "unavailable"),
      answer(504, "Song recognition was cancelled or timed out.", "unavailable"),
      answer(400, "Song recognition needs to know who is asking.", "invalid"),
      worker(new Response(null, { status: 401 })).fetcher,
      worker(new Response("<html>bad gateway</html>", { status: 502 })).fetcher,
      worker(Response.json({ asked: "everyone", matches: [] })).fetcher,
      worker(Response.json({ matches: "many" })).fetcher,
      worker(new TypeError("fetch failed: http://worker.example:3000")).fetcher,
    ]
  ) {
    await assert.rejects(
      () => recogniseUpload(request, fetcher),
      refused(503, "unavailable", songText.unavailable),
    );
  }
});

test("an answer is cut to size and checked before it is shown", () => {
  const parsed = parseRecognition({
    asked: ["shazam", "acoustid", "shazam", 4],
    matches: [{
      title: `  Long\n\u202eTitle ${"x".repeat(400)}`,
      artists: ["A", 7, "", "B"],
      album: 12,
      kind: "hologram",
      released: "2019-13-40",
      durationSeconds: -4,
      genre: 5,
      label: ["x"],
      isrc: "us-uan-14-00011",
      explicit: "yes",
      startsAt: -3,
      cover: { type: "image/svg+xml", data: "PHN2Zz4=" },
      score: 4,
      sources: ["shazam", "radio"],
      links: [
        { service: "musicbrainz", url: `http://musicbrainz.org/recording/${RECORDING}` },
        { service: "youtube", url: "https://www.youtube.com.evil.example/results" },
        { service: "apple", url: "https://user@music.apple.com/search?term=a" },
        { service: "other", url: "https://open.spotify.com/search/a" },
        { service: "spotify", url: "https://open.spotify.com/search/a" },
        // One link for each service is enough.
        { service: "spotify", url: "https://open.spotify.com/search/b" },
        "nonsense",
      ],
    }, ...Array.from({ length: 6 }, () => match)],
  });
  // Always in the same order, each service once.
  assert.deepEqual(parsed.asked, ["acoustid", "shazam"]);
  assert.equal(parsed.matches.length, 3);
  const first = parsed.matches[0]!;
  assert.equal(first.title.length, 300);
  assert.ok(first.title.startsWith("Long Title x"));
  assert.deepEqual(first.artists, ["A", "B"]);
  assert.deepEqual(Object.keys(first).sort(), [
    "artists",
    "links",
    "sources",
    "title",
  ]);
  assert.deepEqual(first.sources, ["shazam"]);
  assert.deepEqual(first.links, [{
    service: "spotify",
    label: "Spotify",
    url: "https://open.spotify.com/search/a",
  }]);
  for (const bad of [null, [], { asked: [] }, { asked: [], matches: [{}] }, { matches: [] }]) {
    assert.throws(() => parseRecognition(bad));
  }
  // A cover has to be a picture of a known kind, in Base64, of a sane size.
  const covered = (cover: unknown) =>
    parseRecognition({ asked: [], matches: [{ ...match, cover }] }).matches[0]!
      .cover;
  assert.deepEqual(covered({ type: "image/png", data: "iVBORw0KGgo=", more: 1 }), {
    type: "image/png",
    data: "iVBORw0KGgo=",
  });
  for (
    const cover of [
      { type: "image/png", data: "" },
      { type: "image/png", data: "data:image/png;base64,AAAA" },
      { type: "image/png", data: 'AAAA" onerror="x' },
      { type: "image/jpeg", data: "A".repeat(600_000) },
      { type: "text/html", data: "AAAA" },
      "https://example.com/cover.jpg",
    ]
  ) assert.equal(covered(cover), undefined);
  assert.equal(
    coverAddress({ type: "image/webp", data: "AAAA" }),
    "data:image/webp;base64,AAAA",
  );
});

test("a match links to the song's own page on each service, never to a search", () => {
  assert.deepEqual(match.links.map((link) => link.url), [
    "https://music.apple.com/us/album/warriors/1440831203?i=1440831624",
    "https://open.spotify.com/track/1lgN0A2Vki2FTON5PYq42m",
    "https://www.youtube.com/watch?v=fmI_Ndrxy14",
    "https://www.deezer.com/track/86229431",
    `https://musicbrainz.org/recording/${RECORDING}`,
  ]);
  // A service whose page for the song is not known gets no link at all.
  assert.deepEqual(songLinks({}), []);
  assert.deepEqual(
    songLinks({ deezer: "86229431" }).map((link) => link.service),
    ["deezer"],
  );
  // A page is only linked when it is on the service's own host, and an
  // identifier only when it has the shape that service uses.
  assert.deepEqual(
    songLinks({
      musicbrainz: "not-an-id",
      shazam: "https://www.shazam.com.evil.example/track/1",
      apple: "http://music.apple.com/us/album/x/1?i=2",
      spotify: "../search/a",
      youtube: "a&list=b",
      deezer: "12/../album",
    }),
    [],
  );
  // The parts of an address that track where a visit came from are dropped.
  assert.deepEqual(
    songLinks({
      shazam: "https://www.shazam.com/track/1/a?utm_source=x#top",
      apple: "https://music.apple.com/us/album/a/1?i=2&mttnsiteid=3&itscg=4",
    }).map((link) => link.url),
    [
      "https://music.apple.com/us/album/a/1?i=2",
      "https://www.shazam.com/track/1/a",
    ],
  );
  // A page that is not the song's is not linked as if it were.
  assert.deepEqual(
    songLinks({
      shazam: "https://www.shazam.com/charts/top-200",
      apple: "https://music.apple.com/subscribe",
    }),
    [],
  );
  // Where the song's own page is not known, a search on the big services
  // stands in, and never takes the place of a page that is known.
  assert.deepEqual(searchLinks("A & B?", ["C/D", "E"]).map((link) => link.url), [
    "https://music.apple.com/search?term=C%2FD%20E%20A%20%26%20B%3F",
    "https://open.spotify.com/search/C%2FD%20E%20A%20%26%20B%3F",
    "https://www.youtube.com/results?search_query=C%2FD%20E%20A%20%26%20B%3F",
  ]);
  assert.deepEqual(searchLinks(" ", []), []);
  assert.deepEqual(
    mergeLinks(songLinks({ spotify: "1lgN0A2Vki2FTON5PYq42m", deezer: "86229431" }), searchLinks("A", ["B"]))
      .map((link) => link.url),
    [
      "https://music.apple.com/search?term=B%20A",
      "https://open.spotify.com/track/1lgN0A2Vki2FTON5PYq42m",
      "https://www.youtube.com/results?search_query=B%20A",
      "https://www.deezer.com/track/86229431",
    ],
  );
  // The line under a song's name: album, kind of release, year.
  assert.deepEqual(releaseSummary(match), ["Single", "2014"]);
  assert.deepEqual(
    releaseSummary({ title: "A", album: "B", kind: "album", released: "1980-07-01" }),
    ["B", "Album", "1980"],
  );
  assert.deepEqual(releaseSummary({ title: "A" }), []);
  assert.equal(songLength(59.6), "1:00");
  assert.equal(songLength(3725), "1:02:05");
  assert.equal(releasedText("2014-09-18"), "18 September 2014");
  assert.equal(releasedText("2014-09"), "September 2014");
  assert.equal(releasedText("2014"), "2014");
  assert.equal(releasedText("2014-00-18"), "");
  assert.equal(releasedText("last year"), "");
});

test("everything known about a match is listed, and nothing that is not", () => {
  assert.deepEqual(songFacts(match), [
    { label: "Album", value: "Warriors" },
    { label: "Release", value: "Single" },
    { label: "Released", value: "18 September 2014" },
    { label: "Length", value: "2:50" },
  ]);
  assert.deepEqual(
    songFacts({
      ...match,
      genre: "Alternative",
      label: "KIDinaKORNER",
      isrc: "USUM71414155",
      explicit: true,
      startsAt: 62,
    }).slice(4),
    [
      { label: "Genre", value: "Alternative" },
      { label: "Label", value: "KIDinaKORNER" },
      { label: "Lyrics", value: "Explicit" },
      { label: "ISRC", value: "USUM71414155", code: true },
      { label: "This file", value: "starts 1:02 into the song" },
    ],
  );
  assert.deepEqual(
    songFacts({ title: "x", artists: [], sources: [], links: [] }),
    [],
  );
});

test("how sure a match is, is said in words that name who found it", () => {
  const by = (score: number | undefined, ...sources: SongMatch["sources"]) =>
    confidenceText({ score, sources });
  assert.equal(by(0.934, "acoustid"), "Strong match (93%) by AcoustID.");
  assert.equal(by(0.8, "acoustid"), "Strong match (80%) by AcoustID.");
  assert.equal(
    by(0.61, "acoustid"),
    "Possible match (61%) by AcoustID. Check it before you rely on it.",
  );
  // Shazam gives no score, and none is invented.
  assert.equal(by(undefined, "shazam"), "Matched by Shazam.");
  // Two services naming the same song counts for more than one low score.
  assert.equal(
    by(0.61, "acoustid", "shazam"),
    "Strong match: AcoustID and Shazam agree.",
  );
  assert.equal(by(undefined), "Match found.");
  assert.equal(unsure({ score: 0.61, sources: ["acoustid"] }), true);
  assert.equal(unsure({ score: 0.61, sources: ["acoustid", "shazam"] }), false);
  assert.equal(unsure({ score: 0.9, sources: ["acoustid"] }), false);
  assert.equal(unsure({ sources: ["shazam"] }), false);
  assert.equal(sourcesText([]), "");
});

test("the page tells a match, no match, not set up, sign-in needed and failures apart", async () => {
  const error = (statusCode: number, statusMessage: string, code?: string) =>
    Response.json({ statusCode, statusMessage, data: code ? { code } : undefined }, {
      status: statusCode,
    });
  assert.deepEqual(
    await songOutcome(Response.json({ asked: ["acoustid"], matches: [match] })),
    { state: "matched", result: { asked: ["acoustid"], matches: [match] } },
  );
  assert.deepEqual(
    await songOutcome(Response.json({ asked: ["acoustid", "shazam"], matches: [] })),
    { state: "none", asked: ["acoustid", "shazam"] },
  );
  assert.deepEqual(
    await songOutcome(error(503, songText.notSetUp, "not_set_up")),
    { state: "not_set_up" },
  );
  assert.deepEqual(
    await songOutcome(error(401, "Connect to Discord first.")),
    { state: "sign_in" },
  );
  assert.deepEqual(
    await songOutcome(error(429, songText.limit, "limit")),
    { state: "failed", message: songText.limit },
  );
  assert.deepEqual(
    await songOutcome(new Response("<html>", { status: 502 })),
    { state: "failed", message: songText.unavailable },
  );
  assert.deepEqual(
    await songOutcome(Response.json({ surprising: true })),
    { state: "failed", message: songText.unavailable },
  );

  const never = new AbortController().signal;
  const sent: { path: string; size: number }[] = [];
  const upload: SongUpload = (path, body) => {
    sent.push({ path, size: body.size });
    return Promise.resolve(Response.json({ asked: ["shazam"], matches: [] }));
  };
  const file = (size: number, name = "take one.mp3") =>
    ({ name, size }) as File;
  assert.deepEqual(await findSong(file(10), upload, never), {
    state: "none",
    asked: ["shazam"],
  });
  // The browser sends the extension, not what the person called the file.
  assert.deepEqual(sent, [{ path: "/api/recognise?name=upload.mp3", size: 10 }]);
  // Too large or empty: said at once, nothing is uploaded.
  assert.deepEqual(await findSong(file(SONG_UPLOAD_BYTES + 1), upload, never), {
    state: "failed",
    message: "Choose a file up to 25 MiB.",
  });
  assert.deepEqual(await findSong(file(0), upload, never), {
    state: "failed",
    message: "This file is empty.",
  });
  assert.equal(sent.length, 1);
  // The Activity's own upload refuses in words when it is not connected.
  assert.deepEqual(
    await findSong(file(10), () => Promise.reject(new Error("Connect to Discord first.")), never),
    { state: "sign_in" },
  );
  assert.deepEqual(
    await findSong(file(10), () => Promise.reject(new TypeError("Failed to fetch")), never),
    { state: "failed", message: songText.unavailable },
  );
});
