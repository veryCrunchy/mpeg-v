import { strict as assert } from "node:assert";
import { pageFinder, pagesFromEnv } from "./songPages.ts";
import { songLinks } from "../web/utils/core/song.ts";

const never = new AbortController().signal;
interface Call {
  url: URL;
  init: RequestInit;
}
type Answer = (call: Call) => Response | Error | undefined;
/** A fetch that answers by host, and records what each service was asked. */
function services(answers: Record<string, Answer>) {
  const calls: Call[] = [];
  const fetcher = ((input: string | URL | Request, init: RequestInit = {}) => {
    const call = { url: new URL(String(input)), init };
    calls.push(call);
    const answer = answers[call.url.host]?.(call);
    assert.ok(answer, `an unexpected request was made to ${call.url.host}`);
    return answer instanceof Error
      ? Promise.reject(answer)
      : Promise.resolve(answer);
  }) as typeof fetch;
  const to = (host: string) => calls.filter((call) => call.url.host === host);
  return { fetcher, calls, to };
}
const header = (call: Call, name: string) =>
  new Headers(call.init.headers).get(name);
const track = {
  id: 2124184357,
  title: "Synthetic Song",
  isrc: "usuan1400011",
  duration: 125.4,
  release_date: "2019-10-10",
  link: "https://www.deezer.com/track/2124184357?utm_source=x",
  artist: { name: "The Testers" },
};
const deezer: Answer = ({ url }) =>
  url.pathname.startsWith("/track/")
    ? Response.json(track)
    : Response.json({ data: [{ ...track, title: "Another Song" }, track] });
const spotify: Answer = ({ url }) =>
  url.host === "accounts.spotify.com"
    ? Response.json({
      access_token: "synthetic-access-token",
      token_type: "Bearer",
      expires_in: 3600,
    })
    : Response.json({
      tracks: {
        items: [
          {
            id: "0000000000000000000000",
            name: "Synthetic Song (Karaoke)",
            artists: [{ name: "Somebody Else" }],
          },
          {
            id: "4cOdK2wGLETKBW3PvgPWqT",
            name: "Synthetic Song - Remastered",
            artists: [{ name: "The Testers" }],
          },
        ],
      },
    });
const youtube: Answer = () =>
  Response.json({
    items: [
      {
        id: { videoId: "aaaaaaaaaaa" },
        snippet: { title: "Top 10 songs of 2019", channelTitle: "Charts" },
      },
      {
        id: { videoId: "dQw4w9WgXcQ" },
        snippet: {
          title: "Synthetic Song (Official Video)",
          channelTitle: "The Testers &amp; Co",
        },
      },
    ],
  });
const keys = {
  spotify: { id: "synthetic-id", secret: "synthetic-secret" },
  youtubeKey: "synthetic-youtube-key",
};
const song = { title: "Synthetic Song", artists: ["The Testers"] };

Deno.test("a recording's code finds its own page on every service, and only the code is sent", async () => {
  const { fetcher, calls, to } = services({
    "api.deezer.com": deezer,
    "accounts.spotify.com": spotify,
    "api.spotify.com": ({ url }) =>
      // A code names one recording, so the first answer is taken as it is.
      Response.json({
        tracks: { items: [{ id: "4cOdK2wGLETKBW3PvgPWqT", name: "Any name" }] },
      }),
    "www.googleapis.com": youtube,
  });
  const finder = pageFinder({ fetcher, ...keys });
  const found = await finder.find({ ...song, isrc: "USUAN1400011" }, never);
  assert.deepEqual(found, {
    pages: {
      deezer: 2124184357,
      spotify: "4cOdK2wGLETKBW3PvgPWqT",
      youtube: "dQw4w9WgXcQ",
    },
    isrc: "USUAN1400011",
    durationSeconds: 125,
    released: "2019-10-10",
  });
  // The pages become links to the song itself.
  assert.deepEqual(songLinks(found.pages).map((link) => link.url), [
    "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.deezer.com/track/2124184357",
  ]);
  assert.equal(
    to("api.deezer.com")[0]!.url.href,
    "https://api.deezer.com/track/isrc:USUAN1400011",
  );
  const [search] = to("api.spotify.com");
  assert.deepEqual(Object.fromEntries(search!.url.searchParams), {
    type: "track",
    limit: "5",
    q: "isrc:USUAN1400011",
  });
  assert.equal(header(search!, "Authorization"), "Bearer synthetic-access-token");
  const [login] = to("accounts.spotify.com");
  assert.equal(login!.init.method, "POST");
  assert.equal(login!.init.body, "grant_type=client_credentials");
  assert.equal(
    header(login!, "Authorization"),
    `Basic ${btoa("synthetic-id:synthetic-secret")}`,
  );
  const [videos] = to("www.googleapis.com");
  assert.equal(videos!.url.searchParams.get("q"), "The Testers Synthetic Song");
  // Keys travel in headers, never in the address.
  assert.equal(header(videos!, "X-Goog-Api-Key"), "synthetic-youtube-key");
  assert.ok(!videos!.url.href.includes("synthetic-youtube-key"));
  // No request follows a redirect anywhere.
  for (const call of calls) assert.equal(call.init.redirect, "error");
  assert.equal(calls.length, 4);

  // Asked again soon after, nothing is sent: the answer is remembered, and
  // so is the Spotify token.
  assert.deepEqual(
    await finder.find({ ...song, isrc: "USUAN1400011" }, never),
    found,
  );
  assert.equal(calls.length, 4);
  await finder.find({ title: "Other", artists: ["X"], isrc: "ZZZZZ0000001" }, never);
  assert.equal(to("accounts.spotify.com").length, 1);
});

Deno.test("without a code the song is searched by name, and only a result that is the same song counts", async () => {
  const { fetcher, to } = services({
    "api.deezer.com": deezer,
    "accounts.spotify.com": spotify,
    "api.spotify.com": spotify,
    "www.googleapis.com": youtube,
  });
  const found = await pageFinder({ fetcher, ...keys }).find(
    { title: 'Synthetic "Song"', artists: ["The Testers", "A Guest"] },
    never,
  );
  const [search, byId] = to("api.deezer.com");
  assert.equal(search!.url.pathname, "/search");
  // Quotes in a name cannot end the search field early.
  assert.equal(
    search!.url.searchParams.get("q"),
    'artist:"The Testers" track:"Synthetic  Song"',
  );
  // The second result was the song. Its full record gives the code.
  assert.equal(byId!.url.pathname, "/track/2124184357");
  // With the code from Deezer, Spotify is asked for that exact recording.
  assert.equal(
    to("api.spotify.com")[0]!.url.searchParams.get("q"),
    "isrc:USUAN1400011",
  );
  assert.equal(found.isrc, "USUAN1400011");
  assert.equal(found.pages.deezer, 2124184357);

  // No code anywhere: Spotify is searched by name, and a karaoke version by
  // somebody else is passed over for the song itself.
  const named = services({
    "api.deezer.com": () => Response.json({ data: [] }),
    "accounts.spotify.com": spotify,
    "api.spotify.com": spotify,
  });
  const byName = await pageFinder({
    fetcher: named.fetcher,
    spotify: keys.spotify,
  }).find(song, never);
  assert.equal(
    named.to("api.spotify.com")[0]!.url.searchParams.get("q"),
    'track:"Synthetic Song" artist:"The Testers"',
  );
  assert.deepEqual(byName, { pages: { spotify: "4cOdK2wGLETKBW3PvgPWqT" } });
  // A video has to carry the song's title, and its artist in the title or
  // the channel. A chart video does not.
  const charts = services({
    "api.deezer.com": () => Response.json({ data: [] }),
    "www.googleapis.com": () =>
      Response.json({
        items: [{
          id: { videoId: "aaaaaaaaaaa" },
          snippet: { title: "Synthetic Song", channelTitle: "A Cover Band" },
        }],
      }),
  });
  assert.deepEqual(
    await pageFinder({ fetcher: charts.fetcher, youtubeKey: "k" }).find(song, never),
    { pages: {} },
  );
});

Deno.test("Deezer needs no key, and the others are not asked without theirs", async () => {
  const { fetcher, calls } = services({ "api.deezer.com": deezer });
  assert.deepEqual(
    await pageFinder({ fetcher }).find({ ...song, isrc: "USUAN1400011" }, never),
    {
      pages: { deezer: 2124184357 },
      isrc: "USUAN1400011",
      durationSeconds: 125,
      released: "2019-10-10",
    },
  );
  assert.equal(calls.length, 1);
  // Nothing to search by: nothing is asked.
  const silent = services({});
  assert.deepEqual(
    await pageFinder({ fetcher: silent.fetcher }).find(
      { title: "Untitled", artists: [] },
      never,
    ),
    { pages: {} },
  );
  // The same settings give the same lookups, so pauses and tokens carry over.
  const env = (values: Record<string, string>) => (name: string) =>
    values[name];
  const first = pagesFromEnv(env({ YOUTUBE_API_KEY: "synthetic" }));
  assert.equal(pagesFromEnv(env({ YOUTUBE_API_KEY: "synthetic" })), first);
  assert.notEqual(pagesFromEnv(env({})), first);
});

Deno.test("a service that fails or refuses costs its link and nothing else", async () => {
  let clock = 0;
  const down = services({
    // Deezer reports errors inside a 200 answer.
    "api.deezer.com": () =>
      Response.json({ error: { type: "DataException", code: 800 } }),
    "accounts.spotify.com": () => new Error("offline"),
    "www.googleapis.com": () =>
      Response.json({ error: { code: 403 } }, { status: 403 }),
  });
  const finder = pageFinder({ fetcher: down.fetcher, now: () => clock, ...keys });
  const wanted = { ...song, isrc: "USUAN1400011" };
  assert.deepEqual(await finder.find(wanted, never), { pages: {} });
  assert.equal(down.calls.length, 3);
  // An incomplete answer is not remembered, so the next lookup tries again.
  // YouTube said its allowance is used up: it is left alone for an hour.
  clock += 60_000;
  await finder.find(wanted, never);
  assert.equal(down.to("api.deezer.com").length, 2);
  assert.equal(down.to("accounts.spotify.com").length, 2);
  assert.equal(down.to("www.googleapis.com").length, 1);
  clock += 3_600_000;
  await finder.find(wanted, never);
  assert.equal(down.to("www.googleapis.com").length, 2);
  // Answers that are not what was expected give no link rather than a bad one.
  const odd = services({
    "api.deezer.com": () => Response.json({ id: "not a number", isrc: 7 }),
    "accounts.spotify.com": spotify,
    "api.spotify.com": () => Response.json({ tracks: "none" }),
    "www.googleapis.com": () => new Response("<html>"),
  });
  assert.deepEqual(
    await pageFinder({ fetcher: odd.fetcher, ...keys }).find(wanted, never),
    { pages: {} },
  );
  // Ids of the wrong shape never become links.
  assert.deepEqual(
    songLinks({
      spotify: "../../playlist/1",
      youtube: "x&list=1",
      deezer: "1/../album",
    }),
    [],
  );
});
