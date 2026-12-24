import { strict as assert } from "node:assert";
import {
  COMPONENTS_V2,
  EPHEMERAL,
  fake,
  type Sent,
  withEnv,
  withWorker,
} from "./helpers.ts";
const { AttachmentBuilder } = await import("seyfert");
const { default: OpenInActivity } = await import(
  "../commands/menu/openInActivity.ts"
);
const { default: GenerateVideoPublic } = await import(
  "../commands/menu/generateVideo/Public.ts"
);
const { default: UserStats } = await import("../commands/menu/userStats.ts");
const { runSettings } = await import("../commands/slash/settings.ts");
const { runStats } = await import("../commands/slash/stats.ts");
const { filesToOpen, openMessage } = await import("../utils/openFiles.ts");
const { pictureLimit, RateLimit } = await import("../utils/rateLimit.ts");
const {
  messageFiles,
  RecentResults,
  recentResults,
  rememberSent,
  resendable,
  sized,
} = await import("../utils/resultFiles.ts");
const { videoResult, workingCard } = await import("../utils/results.ts");
const { buttonRoutes, dispatch, modalRoutes, selectRoutes } = await import(
  "../utils/routes.ts"
);
const { recentSources } = await import("../utils/sources.ts");
const { keyNumbers, shownTitle } = await import("../utils/statsView.ts");
const { customIds, plainText } = await import("../utils/ui.ts");
const { defaultAudioVideo } = await import(
  "../../web/utils/core/audioVideo.ts"
);

const cdn = (id: string, name: string) =>
  `https://cdn.discordapp.com/attachments/300/${id}/${name}?ex=1&is=2&hm=3`;
/**
 * A body the bot sent, as Discord gives it back: uploads have addresses, and
 * a component card's attachment list is empty.
 */
function stored(body: Sent, id = "700", attachmentId = "900") {
  const resolve = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(resolve);
    if (!node || typeof node !== "object") return node;
    const item = { ...node as Record<string, unknown> };
    for (const key of ["media", "file"]) {
      const media = item[key] as { url?: string } | undefined;
      if (!media?.url?.startsWith("attachment://")) continue;
      const name = media.url.slice("attachment://".length);
      item[key] = {
        url: cdn(attachmentId, name),
        proxy_url: `https://media.discordapp.net/attachments/300/${attachmentId}/${name}`,
        content_type: name.endsWith(".mp4") ? "video/mp4" : "image/png",
        attachment_id: attachmentId,
      };
    }
    for (const key of ["components", "items"]) {
      if (key in item) item[key] = resolve(item[key]);
    }
    return item;
  };
  return {
    id,
    flags: body.flags,
    attachments: [],
    components: resolve(
      JSON.parse(JSON.stringify(body.components)),
    ) as unknown[],
  };
}
const upload = (filename: string) =>
  new AttachmentBuilder({ filename, resolvable: new Uint8Array(4), type: "buffer" });
/** The card "Generate Video" posts under an audio message, as stored by Discord. */
function videoCard(audioId: string, messageId = "700") {
  const filename = `${audioId}.mp4`;
  return stored(
    videoResult({
      name: "voice_note.mp3",
      filename,
      file: upload(filename),
      ownerId: "100",
      ephemeral: false,
      look: defaultAudioVideo,
      milliseconds: 500,
      source: { attachmentId: audioId, channelId: "300", messageId: "400" },
      jumpUrl: "https://discord.com/channels/200/300/400",
    }) as Sent,
    messageId,
  );
}
const active = { DISCORD_ACTIVITY_ENABLED: "true" };
const sizeOf = (bytes: number) => (() =>
  Promise.resolve(
    new Response(null, { headers: { "Content-Length": String(bytes) } }),
  )) as unknown as typeof fetch;
const unreachable = (() => Promise.reject(new Error("offline"))) as typeof fetch;

Deno.test("files inside a component card are found, with or without an attachment list", async () => {
  await withEnv(active, () => {
    const card = videoCard("81");
    assert.match(plainText(card.components), /voice\\_note\.mp3/);
    assert.match(
      plainText(card.components),
      /wave · #ff893a on #101313 · compact · 15 fps · 128 kbps · 0\.5 s/,
    );
    assert.ok(customIds(card.components).includes("mv:open"));
    assert.deepEqual(card.attachments, []);
    // The video sits in the media gallery only.
    assert.deepEqual(messageFiles(card), [{
      url: cdn("900", "81.mp4"),
      filename: "81.mp4",
      size: undefined,
      contentType: "video/mp4",
    }]);
    // Received messages wrap each component; the same card is read either way.
    assert.equal(
      messageFiles({
        ...card,
        components: card.components.map((data) => ({ data })),
      }).length,
      1,
    );
  });
  const listed = {
    url: cdn("910", "report.pdf"),
    filename: "report.pdf",
    size: 2048,
    contentType: "application/pdf",
  };
  const found = messageFiles({
    attachments: [listed],
    components: [{
      type: 17,
      components: [
        // Still a reference: resolved through the attachment list above.
        { type: 13, file: { url: "attachment://report.pdf" } },
        {
          type: 13,
          file: { url: cdn("911", "notes.txt"), content_type: "text/plain" },
          name: "notes.txt",
          size: 12,
        },
        {
          type: 12,
          items: [
            { media: { url: cdn("912", "a%20b.png"), content_type: "image/png" } },
            // The same upload shown twice is one file.
            { media: { url: cdn("912", "a%20b.png") + "&again=1" } },
            { media: { url: "https://example.com/elsewhere.png" } },
          ],
        },
        // Decoration, not a file of the message.
        { type: 11, media: { url: cdn("913", "thumb.png") } },
      ],
    }],
  });
  assert.deepEqual(found.map((file) => [file.filename, file.size]), [
    ["report.pdf", 2048],
    ["notes.txt", 12],
    ["a b.png", undefined],
  ]);
  assert.deepEqual(messageFiles(undefined), []);
  assert.deepEqual(messageFiles({ components: [{ type: 10, content: "hi" }] }), []);
});

Deno.test("Open in MPEG-V under a video carries the audio, then the video, then says it is too old", async () => {
  await withWorker(async ({ pending, calls }) => {
    await withEnv(active, async () => {
      // The audio is still known: it is what the workspace gets.
      recentSources.remember({
        id: "81",
        url: cdn("81", "voice_note.mp3"),
        filename: "voice_note.mp3",
        size: 1000,
      });
      const pressed = fake({ customId: "mv:open", message: videoCard("81") });
      await dispatch(buttonRoutes, pressed.ctx as never);
      assert.deepEqual(pressed.log.responses, [{ type: 12 }]);
      assert.equal(pressed.log.replies.length + pressed.log.deferred.length, 0);
      const audio = pending.claim("100")!;
      assert.deepEqual(audio.files.map((file) => [file.name, file.size]), [
        ["voice_note.mp3", 1000],
      ]);
      assert.equal(audio.source.messageId, "700");

      // Not remembered, but the message that holds the audio can be read again.
      const reread = fake({
        extra: {
          client: {
            interactions: { reply: () => Promise.resolve() },
            messages: {
              fetch: () =>
                Promise.resolve({
                  attachments: [{
                    id: "82",
                    url: cdn("82", "talk.ogg"),
                    filename: "talk.ogg",
                    size: 555,
                  }],
                }),
            },
          },
        },
      });
      assert.deepEqual(
        (await filesToOpen(reread.ctx as never, videoCard("82"), unreachable))
          .map((file) => file.filename),
        ["talk.ogg"],
      );

      // The audio is gone: the video itself is opened, sized by asking Discord.
      const video = fake();
      assert.equal(
        await openMessage(video.ctx as never, videoCard("83"), sizeOf(4096)),
        true,
      );
      assert.deepEqual(pending.claim("100")!.files, [{
        url: cdn("900", "83.mp4"),
        name: "83.mp4",
        size: 4096,
        contentType: "video/mp4",
      }]);

      // The message menu on a result finds the same file.
      const sent = stored(videoCard("84", "701") as unknown as Sent, "701");
      rememberSent(sent, [sized(upload("84.mp4"), 8192)]);
      const menu = fake();
      await new OpenInActivity().run({ ...menu.ctx, target: sent } as never);
      assert.deepEqual(menu.log.responses, [{ type: 12 }]);
      assert.deepEqual(
        pending.claim("100")!.files.map((file) => [file.name, file.size]),
        [["84.mp4", 8192]],
      );

      // Neither remembered nor reachable: said plainly, and nothing is left waiting.
      const before = calls.length, waiting = pending.size;
      const old = fake();
      assert.equal(
        await openMessage(old.ctx as never, videoCard("85", "702"), unreachable),
        false,
      );
      assert.match(plainText(old.log.replies[0]), /too old to reopen/);
      assert.doesNotMatch(plainText(old.log.replies[0]), /nothing in this message/);
      assert.ok(old.log.replies[0].flags & EPHEMERAL);
      assert.equal(calls.length, before);
      assert.equal(pending.size, waiting);

      // A message that never had files keeps the ordinary answer.
      const bare = fake();
      await openMessage(bare.ctx as never, { id: "703", attachments: [], components: [] });
      assert.match(plainText(bare.log.replies[0]), /nothing in this message to open/);
    });
  });
});

Deno.test("sent results are remembered briefly, with the size of what was uploaded", async () => {
  const results = new RecentResults(1000, 2);
  const file = (name: string) => [{ url: cdn("1", name), filename: name, size: 1 }];
  results.remember("1", file("a.mp4"), 0);
  results.remember("2", file("b.mp4"), 10);
  results.remember("3", file("c.mp4"), 20);
  assert.equal(results.size, 2);
  assert.equal(results.recall("1", 30), undefined);
  assert.equal(results.recall("3", 1019)?.[0]?.filename, "c.mp4");
  assert.equal(results.recall("3", 1020), undefined);
  results.remember("4", [], 0);
  assert.equal(results.recall("4", 1), undefined);

  await withWorker(async (worker) => {
    await withEnv(active, async () => {
      worker.other = () =>
        new Response("video-bytes", {
          headers: { "Conversion-Time": "900", "Content-Length": "11" },
        });
      const made = fake({ sent: (body) => stored(body, "710", "920") });
      await new GenerateVideoPublic().run({
        ...made.ctx,
        target: {
          id: "400",
          channelId: "300",
          url: "https://discord.com/channels/200/300/400",
          attachments: [{
            id: "86",
            filename: "one.mp3",
            size: 1000,
            url: cdn("86", "one.mp3"),
          }],
        },
      } as never);
      assert.deepEqual(recentResults.recall("710"), [{
        url: cdn("920", "86.mp4"),
        filename: "86.mp4",
        size: 11,
        contentType: "video/mp4",
      }]);
    });
  });
  // Pictures on panels and stats are not results and are not kept.
  const before = recentResults.size;
  rememberSent(undefined);
  rememberSent({ id: "711", components: [] });
  assert.equal(recentResults.size, before);
});

Deno.test("Change look edits the same message, shows a working state and restores it on failure", async () => {
  await withWorker(async (worker) => {
    await withEnv(active, async () => {
      recentSources.remember({
        id: "87",
        url: cdn("87", "voice_note.mp3"),
        filename: "voice_note.mp3",
        size: 1000,
      });
      const card = videoCard("87", "720");
      const fields = { visualization: "dots", size: ["wide"], fps: ["30"] };
      const submit = (init: Parameters<typeof fake>[0] = {}) =>
        fake({
          customId: "mv:restyle:300:400:87",
          fields,
          message: card,
          sent: (body) => stored(body, "720", "930"),
          ...init,
        });

      // A render that takes a while is announced on the card itself.
      let wait = 500;
      worker.other = async () => {
        await new Promise((resolve) => setTimeout(resolve, wait));
        return new Response("video", { headers: { "Content-Length": "5" } });
      };
      const slow = submit();
      await dispatch(modalRoutes, slow.ctx as never);
      assert.deepEqual([slow.log.deferred, slow.log.updates], [[], 1]);
      assert.equal(slow.log.replies.length, 0);
      assert.equal(slow.log.edits.length, 2);
      const [working, done] = slow.log.edits as [Sent, Sent];
      assert.match(
        plainText(working),
        /Rendering dots · #ff893a on #101313 · wide · 30 fps · 128 kbps…/,
      );
      // The old video stays on show, by the name it was uploaded under.
      assert.match(JSON.stringify(working.components), /attachment:\/\/87\.mp4/);
      assert.equal(working.files, undefined);
      assert.equal(working.flags, COMPONENTS_V2);
      const buttons = JSON.stringify(working.components).match(
        /"custom_id":"[^"]+","disabled":(true|false)/g,
      )!;
      assert.ok(buttons.length >= 2);
      assert.ok(buttons.every((item) => item.endsWith("true")));
      assert.equal(done.files?.length, 1);
      assert.ok(customIds(done).includes("mv:restyle:100:300:400:87"));
      // The new video replaces what "Open in MPEG-V" knows about the message.
      assert.equal(recentResults.recall("720")?.[0]?.size, 5);

      // One that comes straight back (a look already made) just swaps in.
      wait = 0;
      const quick = submit();
      await dispatch(modalRoutes, quick.ctx as never);
      assert.equal(quick.log.edits.length, 1);
      assert.equal(quick.log.last.files?.length, 1);

      // A failed render puts the card back and tells only the person who asked.
      worker.other = () => new Response(null, { status: 500 });
      const failed = submit();
      await dispatch(modalRoutes, failed.ctx as never);
      assert.equal(failed.log.edits.length, 1);
      assert.equal(failed.log.last.files, undefined);
      assert.equal(plainText(failed.log.last), plainText(card.components));
      assert.doesNotMatch(JSON.stringify(failed.log.last), /"disabled":true/);
      assert.equal(failed.log.replies.length, 1);
      assert.ok(failed.log.replies[0].flags & EPHEMERAL);
      assert.match(plainText(failed.log.replies[0]), /Failed to generate video/);
    });
  });
  // The helpers behind those cards.
  const received = videoCard("88").components;
  assert.match(JSON.stringify(resendable(received)), /"url":"attachment:\/\/88\.mp4"/);
  assert.match(
    JSON.stringify(resendable(received, false)),
    /"url":"https:\/\/cdn\.discordapp\.com\/attachments\/300\/900\/88\.mp4/,
  );
  assert.doesNotMatch(JSON.stringify(resendable(received)), /proxy_url|attachment_id/);
  const overflow = [{
    type: 1,
    components: [{ type: 2, custom_id: "mv:open" }, { type: 25, groups: [] }],
  }];
  assert.deepEqual(workingCard(overflow, "x"), [{
    type: 1,
    components: [{ type: 2, custom_id: "mv:open", disabled: true }],
  }]);
});

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
/** A worker that draws stats pictures and remembers what it was asked for. */
const drawing = (asked: Record<string, unknown>[], status = 200) =>
async (request: Request) => {
  asked.push({ path: new URL(request.url).pathname, ...await request.json() });
  return new Response(status === 200 ? png : null, {
    status,
    headers: {
      "Content-Type": "image/png",
      "X-Image-Description": encodeURIComponent("12 jobs, drawn per day"),
    },
  });
};

Deno.test("stats are shown as a picture with the key numbers in words, and redraw in place", async () => {
  await withWorker(async (worker) => {
    const asked: Record<string, unknown>[] = [];
    worker.other = drawing(asked);
    const mine = fake({ userId: "140", options: { private: true } });
    await runStats(mine.ctx, "user");
    assert.deepEqual(mine.log.deferred, [true]);
    // Discord keeps a private card private, whatever later edits carry.
    const card = { ...mine.log.last, flags: mine.log.last.flags | EPHEMERAL };
    assert.equal(mine.log.last.flags, COMPONENTS_V2);
    assert.equal(card.files?.length, 1);
    assert.deepEqual(asked[0], {
      path: "/render/stats",
      scope: "user",
      id: "140",
      view: "days",
      title: "Your MPEG-V usage",
    });
    const layout = JSON.stringify(card.components);
    assert.match(layout, /"url":"attachment:\/\/usage-days-[a-z\d]+\.png"/);
    assert.match(layout, /"description":"12 jobs, drawn per day"/);
    assert.match(plainText(card), /\*\*Your MPEG-V usage\*\*\n\*\*12\*\* jobs · /);
    assert.match(plainText(card), /Showing: Last 30 days/);
    assert.match(plainText(card), /Only you can see these/);
    assert.doesNotMatch(plainText(card), /[Rr]ecording/);
    assert.ok(customIds(card).includes("mv:statsv:user:140"));
    for (const label of ["Last 12 months", "All time", "By tool", "By format", "By how jobs started"]) {
      assert.match(plainText(card), new RegExp(label));
    }

    const pick = (init: Parameters<typeof fake>[0]) =>
      fake({ customId: "mv:statsv:user:140", userId: "140", message: card, ...init });
    const tools = pick({ values: ["tools"] });
    await dispatch(selectRoutes, tools.ctx as never);
    assert.deepEqual([tools.log.updates, tools.log.replies.length], [1, 0]);
    assert.equal(asked.at(-1)!.view, "tools");
    assert.equal(tools.log.last.files?.length, 1);
    assert.match(plainText(tools.log.last), /Showing: By tool/);
    assert.match(JSON.stringify(tools.log.last.components), /usage-tools-/);

    // A view the bot never offered, or a server's card used elsewhere, is refused.
    const drawn = asked.length;
    const odd = pick({ values: ["drop table"] });
    await dispatch(selectRoutes, odd.ctx as never);
    assert.match(plainText(odd.log.replies[0]), /out of date/);
    const elsewhere = fake({ customId: "mv:statsv:guild:999", values: ["days"], permissions: 32n });
    await dispatch(selectRoutes, elsewhere.ctx as never);
    assert.match(plainText(elsewhere.log.replies[0]), /out of date/);

    // Someone else can only redraw totals that are shared, checked each time.
    const stranger = pick({ values: ["months"], userId: "141" });
    await dispatch(selectRoutes, stranger.ctx as never);
    assert.match(plainText(stranger.log.last), /no longer shared/);
    assert.deepEqual(stranger.log.last.attachments, []);
    assert.equal(asked.length, drawn);
    const share = fake({ customId: "mv:stats:opt:user:public:1", userId: "140" });
    await dispatch(buttonRoutes, share.ctx as never);
    const menu = fake({
      userId: "141",
      // Looking someone up is private, and stays so when it is drawn again.
      sent: (body) => ({ ...body, flags: body.flags | EPHEMERAL }),
    });
    await new UserStats().run({
      ...menu.ctx,
      target: { id: "140", username: "some*one", bot: false },
    } as never);
    assert.equal(asked.at(-1)!.title, "MPEG-V usage of some*one");
    assert.match(plainText(menu.log.last), /MPEG-V usage of some\\\*one/);
    assert.doesNotMatch(plainText(menu.log.last), /Only you can see|Options/);
    const theirs = fake({
      customId: "mv:statsv:user:140",
      userId: "141",
      values: ["formats"],
      message: { ...menu.log.last, flags: menu.log.last.flags | EPHEMERAL },
    });
    await dispatch(selectRoutes, theirs.ctx as never);
    // The name on the card is kept when it is drawn again.
    assert.deepEqual(
      [asked.at(-1)!.view, asked.at(-1)!.title],
      ["formats", "MPEG-V usage of some*one"],
    );

    // A manager sees the server's card and can switch it.
    const manager = fake({
      userId: "142",
      permissions: 32n,
      options: { private: true },
    });
    await runStats(manager.ctx, "guild");
    assert.deepEqual(
      [asked.at(-1)!.scope, asked.at(-1)!.id, asked.at(-1)!.title],
      ["guild", "200", "This server's MPEG-V usage"],
    );
    assert.match(plainText(manager.log.last), /4 people/);
    const member = fake({
      customId: "mv:statsv:guild:200",
      userId: "143",
      values: ["all"],
      message: { ...manager.log.last, flags: manager.log.last.flags | EPHEMERAL },
    });
    await dispatch(selectRoutes, member.ctx as never);
    assert.match(plainText(member.log.last), /no longer shared/);

    // Without the picture the numbers are still there, and no old chart stays behind.
    worker.other = drawing(asked, 500);
    const plain = pick({ values: ["all"] });
    await dispatch(selectRoutes, plain.ctx as never);
    assert.match(plainText(plain.log.last), /Jobs: \*\*12\*\*/);
    assert.equal(plain.log.last.files, undefined);
    assert.deepEqual(plain.log.last.attachments, []);
  });
  assert.equal(shownTitle("**MPEG-V usage of a\\_b**\n**3** jobs"), "MPEG-V usage of a_b");
  assert.equal(shownTitle("no title here"), undefined);
  assert.match(
    keyNumbers({
      total: 1,
      inputBytes: 2048,
      outputBytes: 0,
      mediaMs: 90_000,
      processingMs: 0,
      roomMs: 0,
      translateMs: 0,
      first: null,
      last: null,
      tools: [],
      sources: [],
      formats: [],
      days: [],
    }),
    /^\*\*1\*\* job · .* of audio and video · 2(\.0)? KiB in$/,
  );
});

Deno.test("picture requests are limited per person", async () => {
  const limit = new RateLimit(2, 1000, 2);
  assert.deepEqual(
    [limit.take("a", 0), limit.take("a", 10), limit.take("a", 20)],
    [true, true, false],
  );
  // Someone else is unaffected, and the window moves on.
  assert.equal(limit.take("b", 20), true);
  assert.equal(limit.take("a", 1001), true);
  limit.take("c", 1002);
  limit.take("d", 1003);
  assert.equal(limit.size, 2);

  await withWorker(async (worker) => {
    const asked: Record<string, unknown>[] = [];
    worker.other = drawing(asked);
    while (pictureLimit.take("150")) { /* Use up this person's allowance. */ }
    const card = fake({ userId: "150" });
    await runStats(card.ctx, "user");
    // The numbers are still shown, without asking the worker to draw.
    assert.match(plainText(card.log.last), /Jobs: \*\*12\*\*/);
    const again = fake({ customId: "mv:statsv:user:150", userId: "150", values: ["tools"] });
    await dispatch(selectRoutes, again.ctx as never);
    assert.equal(again.log.updates, 0);
    assert.match(plainText(again.log.replies[0]), /Try again in a moment/);
    assert.ok(again.log.replies[0].flags & EPHEMERAL);
    assert.equal(asked.length, 0);
  });
});

Deno.test("the look panel previews the chosen look and replaces the preview with each change", async () => {
  await withWorker(async (worker) => {
    const asked: { look: Record<string, unknown>; format: string }[] = [];
    let status = 200;
    worker.other = async (request) => {
      asked.push(await request.json());
      return new Response(status === 200 ? "GIF89a" : null, { status });
    };
    const name = (body: Sent) =>
      JSON.stringify(body.components).match(/attachment:\/\/(look-[a-f\d]{8}\.\w+)/)?.[1];
    await withEnv({ WEB_PUBLIC_URL: "https://example.com", DISCORD_ANIMATED_PREVIEW: undefined }, async () => {
      const opened = fake({ userId: "160" });
      await runSettings(opened.ctx);
      const panel = opened.log.last;
      assert.deepEqual(asked[0], { look: defaultAudioVideo, format: "gif" });
      assert.equal(panel.files?.length, 1);
      const first = name(panel)!;
      assert.match(first, /\.gif$/);
      assert.match(
        JSON.stringify(panel.components),
        /"description":"Preview of the wave look in #ff893a on #101313, compact size\."/,
      );
      assert.match(JSON.stringify(panel.components), /settings\?view=you"/);

      // Each change draws the new look under a new name, in the same message.
      const pick = fake({ customId: "mv:set:pick:user:visualization", values: ["bars"], userId: "160", message: panel });
      await dispatch(selectRoutes, pick.ctx as never);
      assert.equal(pick.log.updates, 1);
      assert.equal(asked.at(-1)!.look.visualization, "bars");
      assert.equal(pick.log.last.files?.length, 1);
      assert.notEqual(name(pick.log.last), first);
      assert.equal(pick.log.last.attachments, undefined);

      // The server tab previews the server's look and links to it on the website.
      const server = fake({ customId: "mv:set:tab:guild", userId: "160" });
      await dispatch(buttonRoutes, server.ctx as never);
      assert.equal(asked.at(-1)!.look.visualization, "wave");
      assert.match(
        JSON.stringify(server.log.last.components),
        /"url":"https:\/\/example\.com\/settings\?guild=200&tab=look"/,
      );

      // A tab without a picture drops the one the message had.
      const auto = fake({ customId: "mv:set:tab:auto", userId: "160", permissions: 32n });
      await dispatch(buttonRoutes, auto.ctx as never);
      assert.equal(auto.log.last.files, undefined);
      assert.deepEqual(auto.log.last.attachments, []);

      // When the preview cannot be made the panel still works.
      status = 503;
      const bare = fake({ customId: "mv:set:pick:user:fps", values: ["30"], userId: "160" });
      await dispatch(selectRoutes, bare.ctx as never);
      assert.match(plainText(bare.log.last), /Frame rate: 30 fps/);
      assert.equal(name(bare.log.last), undefined);
      assert.deepEqual(bare.log.last.attachments, []);
    });
    // Clients that do not play moving pictures in place get a still frame.
    status = 200;
    await withEnv({ DISCORD_ANIMATED_PREVIEW: "false" }, async () => {
      const still = fake({ userId: "161" });
      await runSettings(still.ctx);
      assert.equal(asked.at(-1)!.format, "png");
      assert.match(name(still.log.last)!, /\.png$/);
    });
  });
});
