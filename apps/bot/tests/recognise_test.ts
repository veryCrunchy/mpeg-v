import { strict as assert } from "node:assert";
import {
  COMPONENTS_V2,
  EPHEMERAL,
  fake,
  type Sent,
  withEnv,
  withWorker,
} from "./helpers.ts";
const { default: WhatSong } = await import("../commands/menu/whatSong.ts");
const { default: Recognise } = await import("../commands/slash/recognise.ts");
const {
  failureCard,
  noMatchCard,
  RecogniseFailed,
  recogniseReply,
  songCard,
  songFile,
} = await import("../utils/recognise.ts");
const { fileJobs } = await import("../utils/fileJobs.ts");
const { forgetServiceEmojis, prepareServiceEmojis, serviceEmoji } = await import(
  "../utils/serviceEmojis.ts"
);
const { ownId } = await import("../utils/customId.ts");
const { ACCENT, componentCount, customIds, plainText } = await import(
  "../utils/ui.ts"
);
const { songLinks, songText } = await import("../../web/utils/core/song.ts");

const RECORDING = "cd2e7c47-16f5-46c6-a37c-a1eb7bf599ff";
const match = (score?: number) => ({
  title: "Lower Your *Eyelids*",
  artists: ["M83", "Someone_Else"],
  album: "Before the Dawn Heals Us",
  kind: "album" as const,
  released: "2005",
  durationSeconds: 639,
  ...(score === undefined ? {} : { score }),
  sources: ["acoustid" as const],
  links: songLinks({ musicbrainz: RECORDING }),
});
const card = { filename: "my song.mp3", ownerId: "100", ephemeral: true };
const attachment = (filename: string, size = 1000) => ({
  id: "55",
  filename,
  size,
  url: `https://cdn.discordapp.com/attachments/300/55/${filename}?ex=1`,
});
const urls = (body: { components: unknown[] }) =>
  [...JSON.stringify(body.components).matchAll(/"url":"([^"]+)"/g)].map((
    found,
  ) => found[1]);
const accent = (body: { components: unknown[] }) =>
  (body.components[0] as { accent_color: number }).accent_color;
/** Limits Discord enforces on every message built from components. */
function assertSendable(body: { components: unknown[]; flags: number }) {
  assert.ok(body.flags & COMPONENTS_V2);
  assert.ok(componentCount(body.components) <= 40);
  assert.ok(plainText(body).length <= 4000);
  for (const id of customIds(body)) {
    assert.ok(id.length <= 100);
    assert.match(id, ownId);
  }
  assert.ok(!("content" in body) && !("embeds" in body));
  for (const url of urls(body)) assert.ok(url!.length <= 512);
}
/** A worker whose /recognise route answers with the given response. */
const answering = (
  response: () => Response,
  requests: Record<string, unknown>[] = [],
) =>
async (request: Request) => {
  requests.push({
    path: new URL(request.url).pathname,
    ...await request.json(),
  });
  return response();
};
// Recognitions share the file tools' allowance of six jobs a minute for each
// person, so every request here comes from an account of its own.
let accounts = 1000;
const account = () => String(accounts++);

Deno.test("both song commands are available wherever the app is installed", () => {
  const menu = new WhatSong().toJSON();
  assert.equal(menu.name, "What song is this?");
  assert.equal(menu.type, 3);
  assert.deepEqual(menu.integration_types, [0, 1]);
  assert.deepEqual(menu.contexts, [0, 1, 2]);
  const slash = new Recognise().toJSON();
  assert.equal(slash.name, "recognise");
  assert.ok(slash.description.length <= 100);
  assert.deepEqual(slash.integration_types, [0, 1]);
  assert.deepEqual(slash.contexts, [0, 1, 2]);
  assert.deepEqual(
    slash.options.map((option) => [option.name, option.required ?? false]),
    [["file", true], ["private", false]],
  );
});

Deno.test("the song card names the song, says how sure the match is and links to it", () => {
  const body = songCard({ asked: ["acoustid"], matches: [match(0.93)] }, card);
  assertSendable(body);
  assert.equal(body.flags, COMPONENTS_V2 | EPHEMERAL);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(accent(body), ACCENT.brand);
  assert.equal(
    plainText(body),
    [
      // Outside text cannot format the card or mention anyone.
      "## Lower Your \\*Eyelids\\*",
      "**M83, Someone\\_Else**",
      // Where it is from, in one small line. The year is not said twice.
      "-# Before the Dawn Heals Us  ·  Album  ·  2005",
      "**10:39**",
      "MusicBrainz",
      // How the answer was found is small print at the foot.
      "-# Strong match (93%) by AcoustID.",
      "-# Listened to **my song.mp3**",
      "Dismiss",
    ].join("\n"),
  );
  // The card shows the links it is given and adds none of its own.
  assert.deepEqual(urls(body), [
    `https://musicbrainz.org/recording/${RECORDING}`,
  ]);
  // A private answer can be posted for everyone afterwards.
  assert.deepEqual(customIds(body), ["mv:del:100"]);
  // Without cover art nothing is uploaded with the card.
  assert.equal(body.files, undefined);
});

Deno.test("the song card shows the cover and everything both services know", () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const body = songCard({
    asked: ["acoustid", "shazam"],
    matches: [{
      title: "Synthetic Song",
      artists: ["The Testers"],
      album: "Fixtures",
      kind: "single",
      released: "2019-03-08",
      durationSeconds: 125,
      genre: "Sound_track",
      label: "Test Records",
      isrc: "USUAN1400011",
      explicit: true,
      startsAt: 83,
      cover: { type: "image/jpeg", data: btoa(String.fromCharCode(...jpeg)) },
      score: 0.62,
      sources: ["acoustid", "shazam"],
      links: songLinks({
        musicbrainz: RECORDING,
        shazam: "https://www.shazam.com/track/1/synthetic-song",
        apple: "https://music.apple.com/us/album/synthetic-song/1?i=2&utm=x",
        spotify: "4cOdK2wGLETKBW3PvgPWqT",
        youtube: "dQw4w9WgXcQ",
        deezer: 2124184357,
      }),
    }],
  }, card);
  assertSendable(body);
  assert.equal(
    plainText(body),
    [
      "## Synthetic Song",
      "**The Testers**",
      "-# Fixtures  ·  Single  ·  2019",
      // What is known about the recording, then the small print.
      "**2:05**  ·  Sound\\_track  ·  Released 8 March 2019  ·  Explicit",
      "-# Label **Test Records**  ·  ISRC `USUAN1400011`  ·  This file starts 1:23 into the song",
      "Apple Music",
      "Spotify",
      "YouTube",
      "Deezer",
      "Shazam",
      "MusicBrainz",
      // Two services naming the same song counts for more than one score.
      "-# Strong match: AcoustID and Shazam agree.",
      "-# Listened to **my song.mp3**",
      "Dismiss",
    ].join("\n"),
  );
  // The cover is uploaded with the card and shown beside the title, so
  // Discord fetches nothing from anywhere else.
  assert.equal(body.files?.length, 1);
  const file = body.files![0]!;
  assert.equal(file.data.filename, "cover.jpg");
  assert.deepEqual(file.data.resolvable, jpeg);
  const head = (body.components[0] as {
    components: { accessory?: { media: { url: string }; description: string } }[];
  }).components[0]!;
  assert.deepEqual(head.accessory?.media, { url: "attachment://cover.jpg" });
  assert.equal(head.accessory?.description, "Cover of Fixtures");
  assert.equal(
    urls(body).find((url) => url!.includes("music.apple.com")),
    "https://music.apple.com/us/album/synthetic-song/1?i=2",
  );
  assert.deepEqual(urls(body).filter((url) => url!.startsWith("https://")), [
    "https://music.apple.com/us/album/synthetic-song/1?i=2",
    "https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.deezer.com/track/2124184357",
    "https://www.shazam.com/track/1/synthetic-song",
    `https://musicbrainz.org/recording/${RECORDING}`,
  ]);
  // Rows are kept even: six links make two rows of three, not five and one.
  const rows = (body.components[0] as {
    components: { type: number; components?: { url?: string }[] }[];
  }).components.filter((item) => item.components?.[0]?.url);
  assert.deepEqual(rows.map((item) => item.components!.length), [3, 3]);
});

Deno.test("link buttons carry each service's logo once the bot has its emojis", async () => {
  forgetServiceEmojis();
  const created: { name: string; bytes: number[] }[] = [];
  let listed = 0;
  const store = {
    list() {
      listed++;
      // Spotify's was uploaded on an earlier start. Others' emojis are ignored.
      return Promise.resolve([
        { id: "900", name: "mv_spotify" },
        { id: "901", name: "party" },
        ...created.map((item, index) => ({ id: String(910 + index), name: item.name })),
      ]);
    },
    create(body: { name: string; image: { type: "buffer"; data: Uint8Array } }) {
      // Another worker got there first with this one.
      if (body.name === "mv_deezer") {
        created.push({ name: body.name, bytes: [] });
        return Promise.reject(new Error("name already taken"));
      }
      created.push({ name: body.name, bytes: [...body.image.data] });
      return Promise.resolve({ id: String(909 + created.length), name: body.name });
    },
  };
  const logged: string[] = [];
  await prepareServiceEmojis(
    store,
    (service) => Promise.resolve(new TextEncoder().encode(service)),
    (message) => logged.push(message),
  );
  assert.deepEqual(created.map((item) => item.name), [
    "mv_apple",
    "mv_youtube",
    "mv_deezer",
    "mv_shazam",
    "mv_musicbrainz",
  ]);
  // Each upload is that service's own picture.
  assert.deepEqual(created[0]!.bytes, [...new TextEncoder().encode("apple")]);
  assert.deepEqual(serviceEmoji("spotify"), { id: "900", name: "mv_spotify" });
  assert.equal(serviceEmoji("deezer")?.name, "mv_deezer");
  assert.equal(logged.length, 0);
  // A second start finds everything in place and uploads nothing.
  const before = created.length;
  await prepareServiceEmojis(store, () => Promise.reject(new Error("unused")));
  assert.equal(created.length, before);

  const body = songCard({
    asked: ["shazam"],
    matches: [{
      title: "Warriors",
      artists: [],
      sources: ["shazam"],
      links: songLinks({ spotify: "4cOdK2wGLETKBW3PvgPWqT", deezer: 7 }),
    }],
  }, card);
  assertSendable(body);
  const buttons = JSON.stringify(body.components);
  assert.ok(buttons.includes('"emoji":{"id":"900","name":"mv_spotify"}'));
  assert.ok(buttons.includes('"name":"mv_deezer"'));

  // Without emojis the card is the same card, with plain buttons.
  forgetServiceEmojis();
  await prepareServiceEmojis(
    {
      list: () => Promise.reject(new Error("offline")),
      create: () => Promise.reject(new Error("offline")),
    },
    undefined,
    (message) => logged.push(message),
  );
  assert.deepEqual(logged, ["The link button logos could not be prepared."]);
  assert.equal(serviceEmoji("spotify"), undefined);
  assert.ok(!JSON.stringify(songCard({
    asked: ["shazam"],
    matches: [{
      title: "Warriors",
      artists: [],
      sources: ["shazam"],
      links: songLinks({ spotify: "4cOdK2wGLETKBW3PvgPWqT" }),
    }],
  }, card).components).includes("emoji"));
});

Deno.test("the song card is plain about unsure matches, missing scores and missing facts", () => {
  const unsure = songCard({
    asked: ["acoustid"],
    matches: [match(0.61), {
      title: "Another [Song]",
      artists: ["Other"],
      score: 0.55,
      sources: ["acoustid"],
      links: [],
    }, { title: "Third", artists: [], score: 0.5, sources: ["acoustid"], links: [] }],
  }, { ...card, ephemeral: false });
  assertSendable(unsure);
  assert.equal(unsure.flags, COMPONENTS_V2);
  const text = plainText(unsure);
  // A doubtful match says so in full type, above the links.
  assert.ok(
    text.includes(
      "**Possible match (61%) by AcoustID. Check it before you rely on it.**\nMusicBrainz",
    ),
  );
  assert.ok(text.includes("-# Could also be: Another \\[Song\\] by Other; Third"));
  // A public card can be removed by the person who asked for it.
  assert.ok(text.endsWith("Delete"));

  // Shazam gives no score, and none is invented.
  const bare = songCard({
    asked: ["shazam"],
    matches: [{
      title: "Warriors",
      artists: [],
      sources: ["shazam"],
      links: songLinks({}),
    }],
  }, card);
  assertSendable(bare);
  assert.equal(
    plainText(bare),
    [
      "## Warriors",
      "-# Matched by Shazam.",
      "-# Listened to **my song.mp3**",
      // No page of the song is known, so there is no row of links at all.
      "Dismiss",
    ].join("\n"),
  );
  // A cover that cannot be read is left out; the card is still sent.
  const broken = songCard({
    asked: ["shazam"],
    matches: [{
      title: "Warriors",
      artists: [],
      cover: { type: "image/jpeg", data: "not base64!" },
      sources: ["shazam"],
      links: [],
    }],
  }, card);
  assertSendable(broken);
  assert.equal(broken.files, undefined);
  // Nothing to show is the no-match card, never an empty one.
  assert.deepEqual(
    songCard({ asked: ["shazam"], matches: [] }, card),
    noMatchCard({ asked: ["shazam"] }, card),
  );
});

Deno.test("no match and not set up each get a clear card of their own", () => {
  const none = noMatchCard({ asked: ["acoustid", "shazam"] }, {
    ...card,
    filename: "voice @everyone.ogg",
  });
  assertSendable(none);
  assert.equal(none.flags, COMPONENTS_V2 | EPHEMERAL);
  assert.equal(accent(none), ACCENT.brand);
  assert.equal(
    plainText(none),
    `### No match\nNothing matched **voice \\@everyone.ogg**.\n-# AcoustID and Shazam did not know it. ${songText.noMatchHint}\nDismiss`,
  );
  const unset = failureCard(
    new RecogniseFailed("not_set_up", songText.notSetUp),
    card,
  );
  assertSendable(unset);
  assert.equal(
    plainText(unset),
    "### Song recognition\nSong recognition is not set up here.",
  );
  // Not the person's mistake, so not shown as an error.
  assert.equal(accent(unset), ACCENT.brand);
  const down = failureCard(new TypeError("fetch failed: http://10.0.0.1"), {
    ...card,
    ephemeral: false,
  });
  // Addresses and other internals never reach chat.
  assert.equal(plainText(down), `${songText.unavailable}\nDelete`);
  assert.equal(accent(down), ACCENT.error);
  assert.equal(down.flags, COMPONENTS_V2);
});

Deno.test("only files with sound in them are listened to", () => {
  assert.equal(songFile([]), undefined);
  assert.equal(songFile([attachment("notes.pdf"), attachment("a.png")]), undefined);
  assert.equal(
    songFile([attachment("a.png"), attachment("clip.MP4"), attachment("b.mp3")])
      ?.filename,
    "clip.MP4",
  );
});

Deno.test("the menu command answers with the song in the message's attachment", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = answering(
      () =>
        Response.json({ asked: ["acoustid"], matches: [match(0.93)] }),
      requests,
    );
    const empty = fake({
      userId: account(),
      extra: { target: { attachments: [] } },
    });
    await new WhatSong().run(empty.ctx as never);
    assert.equal(empty.log.deferred.length, 0);
    assert.equal(
      plainText(empty.log.last),
      "This message has no audio or video to listen to.",
    );
    assert.equal(empty.log.last.flags, COMPONENTS_V2 | EPHEMERAL);
    assert.equal(requests.length, 0);

    // The bot's own result messages work the same way: the video is attached.
    const userId = account();
    const { ctx, log } = fake({
      userId,
      extra: {
        target: { attachments: [attachment("notes.txt"), attachment("55.mp4")] },
      },
    });
    await new WhatSong().run(ctx as never);
    assert.deepEqual(log.deferred, [false]);
    assert.equal(log.last.flags, COMPONENTS_V2);
    assert.ok(plainText(log.last).startsWith("## Lower Your \\*Eyelids\\*"));
    assert.ok(plainText(log.last).includes("Listened to **55.mp4**"));
    assert.ok(plainText(log.last).endsWith("Delete"));
    // The worker is told where the file is and who is asking, nothing more.
    assert.deepEqual(requests, [{
      path: "/recognise",
      url: attachment("55.mp4").url,
      name: "55.mp4",
      source: "menu",
      actor: { userId, guildId: "200", channelId: "300" },
    }]);

    // Where the bot is a member and may write, the answer is a reply under
    // the message with the song, and the asker's "working" note goes.
    const song = { id: "400", channelId: "300", url: "https://discord.com/channels/200/300/400", attachments: [attachment("55.mp4")] };
    const member = fake({
      userId: account(),
      installed: true,
      appPermissions: (1n << 10n) | (1n << 11n) | (1n << 15n) | (1n << 16n),
      extra: { target: song },
    });
    await new WhatSong().run(member.ctx as never);
    assert.deepEqual([member.log.deferred, member.log.deleted], [[true], 1]);
    assert.equal(member.log.edits.length, 0);
    const posted = member.log.posted[0]!;
    assert.deepEqual([posted.channelId, posted.message_reference], [
      "300",
      { message_id: "400", fail_if_not_exists: false },
    ]);
    assert.equal(posted.flags, COMPONENTS_V2);
    assert.ok(plainText(posted).includes("-# Listened to **55.mp4**\n"));
    assert.ok(plainText(posted).endsWith("Delete"));

    // Where it can only answer the command, the card links to the message.
    const guest = fake({ userId: account(), extra: { target: song } });
    await new WhatSong().run(guest.ctx as never);
    assert.equal(guest.log.posted.length, 0);
    assert.ok(
      plainText(guest.log.last).includes(
        "Listened to **55.mp4** in [this message](https://discord.com/channels/200/300/400)",
      ),
    );

    // Kept out of the channel by the server: the answer is private.
    const shut = fake({
      userId: account(),
      installed: true,
      appPermissions: 0n,
      extra: { target: song },
    });
    await new WhatSong().run(shut.ctx as never);
    assert.deepEqual([shut.log.deferred, shut.log.posted.length], [[true], 0]);
    assert.ok(plainText(shut.log.last).endsWith("Dismiss"));
  });
});

Deno.test("the slash command answers for everyone unless kept private, and refuses other kinds of file", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = answering(
      () => Response.json({ asked: ["shazam"], matches: [] }),
      requests,
    );
    const wrong = fake({ options: { file: attachment("notes.pdf") } });
    await new Recognise().run(wrong.ctx as never);
    assert.equal(plainText(wrong.log.last), "Choose an audio or video file.");
    assert.equal(requests.length, 0);

    const quiet = fake({
      userId: account(),
      options: { file: attachment("take.flac"), private: true },
    });
    await new Recognise().run(quiet.ctx as never);
    assert.deepEqual([quiet.log.deferred, quiet.log.deleted], [[true], 0]);
    assert.ok(plainText(quiet.log.last).startsWith("### No match"));
    assert.ok(plainText(quiet.log.last).endsWith("Dismiss"));

    // Nothing found is no news for the channel: the public "working" note
    // goes, and only the person who asked is told.
    const open = fake({
      userId: "101",
      options: { file: attachment("take.flac") },
    });
    await new Recognise().run(open.ctx as never);
    assert.deepEqual([open.log.deferred, open.log.deleted], [[false], 1]);
    assert.equal(open.log.edits.length, 0);
    assert.equal(open.log.replies[0]!.flags, COMPONENTS_V2 | EPHEMERAL);
    assert.ok(plainText(open.log.replies[0]).startsWith("### No match"));
    assert.equal(requests.at(-1)!.source, "slash");

    // A song that was found is shown where the command was used.
    worker.other = answering(
      () => Response.json({ asked: ["acoustid"], matches: [match(0.93)] }),
      requests,
    );
    const found = fake({
      userId: "101",
      options: { file: attachment("take.flac") },
    });
    await new Recognise().run(found.ctx as never);
    assert.deepEqual([found.log.deferred, found.log.deleted], [[false], 0]);
    assert.equal(found.log.last.flags, COMPONENTS_V2);
    assert.ok(plainText(found.log.last).endsWith("Delete"));
    assert.ok(customIds(found.log.last).includes("mv:del:101"));
  });
});

Deno.test("worker refusals become the right card: not set up, limits, blocked and outages", async () => {
  await withEnv({ WEB_PUBLIC_URL: "https://mpeg-v.example" }, () =>
    withWorker(async (worker) => {
      const said = async (response: () => Response): Promise<Sent> => {
        worker.other = answering(response);
        const { ctx } = fake({ userId: account() });
        return await recogniseReply(
          ctx,
          attachment("take.mp3"),
          "slash",
          true,
        ) as Sent;
      };
      const refusal = (status: number, error: string, code: string) => () =>
        Response.json({ error, code }, { status });

      const unset = await said(refusal(503, songText.notSetUp, "not_set_up"));
      assert.equal(
        plainText(unset),
        "### Song recognition\nSong recognition is not set up here.",
      );
      assert.equal(
        plainText(await said(refusal(429, songText.limit, "limit"))),
        songText.limit,
      );
      assert.equal(
        plainText(await said(refusal(422, songText.noAudio, "invalid"))),
        songText.noAudio,
      );
      // Messages on 5xx answers are not written for people.
      assert.equal(
        plainText(await said(refusal(500, "stack trace at 10.0.0.1", "x"))),
        songText.unavailable,
      );
      assert.equal(
        plainText(await said(() => new Response("<html>", { status: 502 }))),
        songText.unavailable,
      );
      // An answer that does not look like a recognition is not shown.
      assert.equal(
        plainText(await said(() => Response.json({ matches: "many" }))),
        songText.unavailable,
      );
      const blocked = await said(
        refusal(403, "Your account can no longer use MPEG-V.", "blocked"),
      );
      assert.match(plainText(blocked), /not available to this account/);
      assert.ok(urls(blocked).includes("https://mpeg-v.example/terms"));
    }));
  await withEnv({ STREAM: undefined }, async () => {
    const { ctx } = fake({ userId: account() });
    assert.equal(
      plainText(await recogniseReply(ctx, attachment("take.mp3"), "menu", true)),
      songText.unavailable,
    );
  });
});

Deno.test("one recognition at a time for each person, and large files are refused before asking", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = answering(
      () => Response.json({ asked: ["shazam"], matches: [] }),
      requests,
    );
    const { ctx } = fake({ userId: "150" });
    const large = await recogniseReply(
      ctx,
      attachment("long.wav", 100 * 1024 * 1024 + 1),
      "slash",
      true,
    );
    assert.equal(plainText(large), "Choose a file up to 100 MiB.");
    const running = fileJobs.start("150");
    const second = await recogniseReply(ctx, attachment("b.mp3"), "slash", true);
    assert.match(plainText(second), /already have a file job running/);
    fileJobs.finish("150", running);
    assert.equal(requests.length, 0);
    // Nothing is left running afterwards: the next job can start.
    fileJobs.finish("150", fileJobs.start("150"));
  });
});
