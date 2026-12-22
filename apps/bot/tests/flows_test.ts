import { strict as assert } from "node:assert";
import {
  COMPONENTS_V2,
  EPHEMERAL,
  fake,
  withEnv,
  withWorker,
} from "./helpers.ts";
const { default: OpenInActivity } = await import(
  "../commands/menu/openInActivity.ts"
);
const { default: ConvertAudio } = await import(
  "../commands/menu/convertAudio.ts"
);
const { default: FileInfo } = await import("../commands/menu/fileInfo.ts");
const { default: GenerateVideoPublic } = await import(
  "../commands/menu/generateVideo/Public.ts"
);
const { default: GenerateVideoPrivate } = await import(
  "../commands/menu/generateVideo/Private.ts"
);
const { default: Help } = await import("../commands/slash/help.ts");
const { default: autoConvert } = await import("../events/messageCreate.ts");
const { openInActivity } = await import("../utils/handoff.ts");
const { linkedFiles, openMessage } = await import("../utils/openFiles.ts");
const { buttonRoutes, dispatch, menuRoutes, modalRoutes, selectRoutes } =
  await import("../utils/routes.ts");
const { recentSources } = await import("../utils/sources.ts");
const { describeLook } = await import("../utils/results.ts");
const { customIds, plainText } = await import("../utils/ui.ts");
const { defaultAudioVideo } = await import(
  "../../web/utils/core/audioVideo.ts"
);

const cdn = (id: string, name: string) =>
  `https://cdn.discordapp.com/attachments/300/${id}/${name}?ex=1&is=2&hm=3`;
const attachment = (id: string, filename: string, size = 1000) => ({
  id,
  filename,
  size,
  url: cdn(id, filename),
  contentType: "audio/mpeg",
});
const look = { ...defaultAudioVideo, color: "#22c55e" };
/** A worker that converts anything to a short "video" and reports the look it used. */
const converting = (requests: Record<string, unknown>[]) =>
async (request: Request) => {
  requests.push({ path: new URL(request.url).pathname, ...await request.json() });
  return new Response("video", {
    headers: {
      "Conversion-Time": "1500",
      "X-Audio-Video": JSON.stringify(look),
      "X-File-Name": "take.mp3",
    },
  });
};

Deno.test("message commands are available wherever the app is installed", () => {
  for (
    const [command, name] of [
      [OpenInActivity, "Open in MPEG-V"],
      [ConvertAudio, "Convert audio"],
      [FileInfo, "File info"],
      [GenerateVideoPublic, "Generate Video"],
      [GenerateVideoPrivate, "Generate Video (Private)"],
    ] as const
  ) {
    const json = new command().toJSON();
    assert.equal(json.name, name);
    assert.equal(json.type, 3);
    assert.deepEqual(json.integration_types, [0, 1]);
    assert.deepEqual(json.contexts, [0, 1, 2]);
  }
  assert.equal(new Help().toJSON().name, "help");
});

Deno.test("Open in MPEG-V leaves the files for their owner and launches the Activity", async () => {
  await withWorker(async ({ pending, calls }) => {
    const files = [
      attachment("51", "song.mp3"),
      attachment("52", "huge.wav", 101 * 1024 * 1024),
      { ...attachment("53", "notes.txt"), url: "https://example.com/notes.txt" },
    ];
    await withEnv({ DISCORD_ACTIVITY_ENABLED: "false" }, async () => {
      const off = fake();
      assert.equal(await openInActivity(off.ctx, files, "400"), false);
      assert.match(plainText(off.log.replies[0]), /not connected/);
      assert.equal(calls.length, 0);
    });
    await withEnv({ DISCORD_ACTIVITY_ENABLED: "true" }, async () => {
      const empty = fake();
      await new OpenInActivity().run(
        { ...empty.ctx, target: { attachments: [], id: "400" } } as never,
      );
      assert.match(plainText(empty.log.replies[0]), /nothing in this message to open/);
      assert.ok(empty.log.replies[0].flags & EPHEMERAL);
      const large = fake();
      await openInActivity(large.ctx, [files[1]!], "400");
      assert.match(plainText(large.log.replies[0]), /too large/);
      assert.equal(calls.length, 0);

      const opened = fake();
      await new OpenInActivity().run(
        { ...opened.ctx, target: { attachments: files, id: "400" } } as never,
      );
      // The launch is the first and only response to the interaction.
      assert.deepEqual(opened.log.responses, [{ type: 12 }]);
      assert.equal(opened.log.replies.length + opened.log.deferred.length, 0);
      assert.deepEqual(calls, ["PUT /pending-open/100"]);
      assert.equal(pending.claim("101"), undefined);
      const record = pending.claim("100")!;
      assert.deepEqual(record.files, [{
        url: files[0]!.url,
        name: "song.mp3",
        size: 1000,
        contentType: "audio/mpeg",
      }]);
      assert.equal(record.skipped, 2);
      assert.deepEqual(record.source, {
        guildId: "200",
        channelId: "300",
        messageId: "400",
      });
      assert.equal(pending.claim("100"), undefined);

      // If Discord refuses the launch nothing is left waiting.
      const refused = fake();
      refused.interaction.reply = () => {
        throw new Error("Activities are not enabled");
      };
      const error = console.error;
      console.error = () => {};
      try {
        assert.equal(await openInActivity(refused.ctx, files, "400"), false);
      } finally {
        console.error = error;
      }
      assert.equal(calls.at(-1), "DELETE /pending-open/100");
      assert.equal(pending.size, 0);
      const fallback = refused.log.responses[0] as {
        type: number;
        data: { flags: number };
      };
      assert.equal(fallback.type, 4);
      assert.ok(fallback.data.flags & EPHEMERAL);

      // The button under a result hands over that result.
      const result = fake({
        customId: "mv:open",
        message: { id: "700", attachments: [attachment("60", "60.mp4")] },
      });
      await dispatch(buttonRoutes, result.ctx as never);
      assert.deepEqual(result.log.responses, [{ type: 12 }]);
      assert.equal(pending.claim("100")?.source.messageId, "700");
    });
  });
});

Deno.test("Generate Video answers privately when there is no audio and shows each video otherwise", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = converting(requests);
    const target = (attachments: unknown[]) => ({
      id: "400",
      channelId: "300",
      url: "https://discord.com/channels/200/300/400",
      attachments,
    });
    const none = fake();
    await new GenerateVideoPublic().run(
      { ...none.ctx, target: target([attachment("1", "notes.txt")]) } as never,
    );
    assert.deepEqual(none.log.deferred, []);
    assert.ok(none.log.replies[0].flags & EPHEMERAL);
    assert.match(plainText(none.log.replies[0]), /no audio/);
    assert.equal(requests.length, 0);

    for (const [command, hidden] of [[GenerateVideoPublic, false], [GenerateVideoPrivate, true]] as const) {
      requests.length = 0;
      const made = fake();
      await new command().run({
        ...made.ctx,
        target: target([
          attachment("71", "one.mp3"),
          attachment("72", "skip.png"),
          attachment("73", "two.flac"),
        ]),
      } as never);
      assert.deepEqual(made.log.deferred, [hidden]);
      assert.deepEqual(requests.map((request) => request.path), ["/generate", "/generate"]);
      assert.equal((requests[0]!.logs as { type: string }).type, "menu");
      assert.deepEqual(requests[0]!.actor, { userId: "100", guildId: "200", channelId: "300" });
      const first = made.log.edits[0]!, second = made.log.replies[0]!;
      assert.equal(first.flags, COMPONENTS_V2);
      // A follow-up is a new message, so it states its own visibility.
      assert.equal(second.flags, COMPONENTS_V2 | (hidden ? EPHEMERAL : 0));
      assert.match(JSON.stringify(first.components), /attachment:\/\/71\.mp4/);
      assert.match(plainText(first), /\*\*one\.mp3\*\* · \[original message\]/);
      assert.ok(plainText(first).includes(describeLook(look)));
      assert.ok(customIds(first).includes("mv:restyle:100:300:400:71"));
      assert.ok(customIds(second).includes("mv:restyle:100:300:400:73"));
      assert.deepEqual(first.allowed_mentions.parse, []);
    }
  });
});

Deno.test("Change look asks in a modal, converts the same audio again and can become the default", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = converting(requests);
    const made = fake();
    await new GenerateVideoPublic().run({
      ...made.ctx,
      target: { id: "400", channelId: "300", url: "https://discord.com/channels/200/300/400", attachments: [attachment("81", "one.mp3")] },
    } as never);
    const result = { components: made.log.last.components };

    const stranger = fake({ customId: "mv:restyle:100:300:400:81", userId: "101", message: result });
    await dispatch(buttonRoutes, stranger.ctx as never);
    assert.equal(stranger.log.modals.length, 0);
    assert.match(plainText(stranger.log.replies[0]), /Only the person who made this/);

    const owner = fake({ customId: "mv:restyle:100:300:400:81", message: result });
    await dispatch(buttonRoutes, owner.ctx as never);
    const modal = owner.log.modals[0]!;
    assert.equal(modal.custom_id, "mv:restyle:300:400:81");
    // The form starts from the look the video was made with.
    assert.match(JSON.stringify(modal), /2278750|#22c55e/);

    requests.length = 0;
    const submit = fake({
      customId: modal.custom_id,
      fields: { visualization: "dots", color: 0xff0000, background: 0, size: ["wide"], fps: ["30"] },
      message: { ...result, flags: 0 },
    });
    await dispatch(modalRoutes, submit.ctx as never);
    // The video is replaced in the message it was asked from: no new message.
    assert.deepEqual(submit.log.deferred, []);
    assert.equal(submit.log.updates, 1);
    assert.equal(submit.log.replies.length, 0);
    assert.equal(submit.log.edits.length, 1);
    assert.equal(submit.log.last.files?.length, 1);
    assert.equal(submit.log.last.flags, COMPONENTS_V2);
    assert.equal((requests[0]!.logs as { type: string }).type, "button");
    assert.equal(requests[0]!.url, cdn("81", "one.mp3"));
    assert.deepEqual(requests[0]!.audioVideo, {
      visualization: "dots",
      color: "#ff0000",
      background: "#000000",
      size: "wide",
      fps: 30,
    });
    assert.match(JSON.stringify(submit.log.last.components), /attachment:\/\/81\.mp4/);
    assert.ok(customIds(submit.log.last).includes("mv:restyle:100:300:400:81"));

    // A private result is edited the same way and stays private.
    const hidden = fake({ customId: modal.custom_id, fields: {}, message: { ...result, flags: EPHEMERAL } });
    await dispatch(modalRoutes, hidden.ctx as never);
    assert.deepEqual([hidden.log.deferred, hidden.log.updates], [[], 1]);
    assert.equal(hidden.log.last.flags, COMPONENTS_V2);
    const invalid = fake({ customId: modal.custom_id, fields: { fps: ["99"] }, message: result });
    await dispatch(modalRoutes, invalid.ctx as never);
    assert.deepEqual([invalid.log.deferred, invalid.log.updates], [[], 0]);
    assert.ok(invalid.log.replies[0].flags & EPHEMERAL);

    // Once the audio is neither remembered nor readable, say so instead of failing.
    const gone = fake({ customId: "mv:restyle:300:400:99", fields: {}, message: result });
    await dispatch(modalRoutes, gone.ctx as never);
    assert.deepEqual([gone.log.deferred, gone.log.updates], [[], 0]);
    assert.ok(gone.log.replies[0].flags & EPHEMERAL);
    assert.match(plainText(gone.log.replies[0]), /no longer available/);

    const save = fake({ customId: "mv:savelook:100", userId: "105", message: result });
    await dispatch(menuRoutes, save.ctx as never);
    assert.deepEqual(save.log.deferred, [true]);
    assert.match(plainText(save.log.last), /now your default look/);
    assert.equal(worker.database.get("user", "105").values.color, "#22c55e");
    assert.deepEqual(worker.database.get("user", "100").values, {});
  });
});

Deno.test("results are deleted by their owner or a moderator, and private ones by whoever sees them", async () => {
  const press = async (init: Parameters<typeof fake>[0], routes = buttonRoutes) => {
    const made = fake({ customId: "mv:del:100", ...init });
    await dispatch(routes, made.ctx as never);
    return made.log;
  };
  assert.equal((await press({})).deleted, 1);
  const other = await press({ userId: "101" });
  assert.equal(other.deleted, 0);
  assert.ok(other.replies[0].flags & EPHEMERAL);
  assert.equal((await press({ userId: "101", permissions: 1n << 13n })).deleted, 1);
  assert.equal((await press({ userId: "101", message: { flags: EPHEMERAL } })).deleted, 1);
  assert.equal((await press({ userId: "101" }, menuRoutes)).deleted, 0);
  const closed = fake({ customId: "mv:close" });
  await dispatch(buttonRoutes, closed.ctx as never);
  assert.equal(closed.log.deleted, 1);
});

Deno.test("Convert audio offers formats to the asker and posts the chosen one as a menu job", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = converting(requests);
    const menu = fake();
    await new ConvertAudio().run({
      ...menu.ctx,
      target: { id: "400", channelId: "300", attachments: [attachment("91", "take.wav"), attachment("92", "a.txt")] },
    } as never);
    // The menu is the asker's alone, and says where the result will go.
    const prompt = menu.log.replies[0]!;
    assert.ok(prompt.flags & EPHEMERAL);
    assert.match(plainText(prompt), /posted here for everyone/);
    assert.deepEqual(customIds(prompt), ["mv:conv:300:400:91", "mv:close"]);
    assert.equal(recentSources.recall("91")?.filename, "take.wav");
    const none = fake();
    await new ConvertAudio().run({ ...none.ctx, target: { id: "400", channelId: "300", attachments: [attachment("92", "a.txt")] } } as never);
    assert.match(plainText(none.log.replies[0]), /no audio or video/);

    const chosen = fake({ customId: "mv:conv:300:400:91", values: ["mp3"], userId: "110" });
    chosen.interaction.attachmentSizeLimit = 5000;
    await dispatch(selectRoutes, chosen.ctx as never);
    // A new response for everyone: the format menu stays as it was.
    assert.deepEqual(chosen.log.deferred, [false]);
    assert.equal(chosen.log.updates, 0);
    assert.deepEqual(customIds(chosen.log.edits[0]), ["mv:cancel:110"]);
    assert.equal(requests[0]!.path, "/tools/file");
    assert.equal(requests[0]!.operation, "audio");
    assert.equal(requests[0]!.source, "menu");
    assert.equal(requests[0]!.maxOutputBytes, 5000);
    assert.deepEqual(requests[0]!.options, { format: "mp3" });
    assert.deepEqual(requests[0]!.files, [{ name: "take.wav", url: cdn("91", "take.wav") }]);
    assert.match(JSON.stringify(chosen.log.last.components), /attachment:\/\/take\.mp3/);
    assert.match(plainText(chosen.log.last), /Audio to mp3/);
    assert.equal(chosen.log.last.files?.length, 1);

    const forged = fake({ customId: "mv:conv:300:400:91", values: ["exe"] });
    await dispatch(selectRoutes, forged.ctx as never);
    assert.match(plainText(forged.log.replies[0]), /out of date/);
    assert.equal(requests.length, 1);
  });
});

Deno.test("File info reports size, type and checksum for the message's files", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = async (request) => {
      requests.push(await request.json());
      return new Response(`SHA-256\n\n${"c".repeat(64)}  take.wav\n`, {
        headers: { "X-File-Name": "sha-256-checksums.txt" },
      });
    };
    const made = fake({ userId: "120" });
    await new FileInfo().run({
      ...made.ctx,
      target: { id: "400", attachments: [attachment("95", "take.wav", 2048)] },
    } as never);
    assert.deepEqual(made.log.deferred, [false]);
    assert.ok(customIds(made.log.last).includes("mv:del:120"));
    assert.ok(plainText(made.log.last).endsWith("Delete"));
    assert.equal(requests[0]!.operation, "checksum");
    assert.equal(requests[0]!.source, "menu");
    assert.match(plainText(made.log.last), /\*\*take\.wav\*\*\n```\nSize {5}2\.0 KiB/);
    assert.match(plainText(made.log.last), /SHA-256 {2}c{64}/);
    const none = fake();
    await new FileInfo().run({ ...none.ctx, target: { id: "400", attachments: [] } } as never);
    assert.match(plainText(none.log.replies[0]), /no files/);
  });
});

Deno.test("automatic replies show the video without pinging and stay silent for blocked accounts", async () => {
  await withWorker(async (worker) => {
    const requests: Record<string, unknown>[] = [];
    worker.other = converting(requests);
    const sent: { flags: number; components: unknown[]; allowed_mentions: unknown; files?: unknown[] }[] = [];
    const message = (attachments: unknown[], extra: Record<string, unknown> = {}) => ({
      id: "400",
      channelId: "300",
      guildId: undefined,
      author: { id: "130", bot: false },
      attachments,
      createdAt: new Date(0),
      guild: () => Promise.resolve(undefined),
      reply: (body: typeof sent[number]) => {
        sent.push(body);
        return Promise.resolve();
      },
      ...extra,
    });
    const run = (value: unknown) =>
      (autoConvert.run as (message: unknown) => Promise<void>)(value);
    await run(message([attachment("96", "note.txt")]));
    await run(message([attachment("96", "a.mp3")], { author: { id: "1", bot: true } }));
    assert.equal(requests.length + sent.length, 0);

    await run(message([attachment("96", "a.mp3")]));
    assert.equal((requests[0]!.logs as { type: string }).type, "auto");
    assert.equal(sent[0]!.flags, COMPONENTS_V2);
    assert.deepEqual(sent[0]!.allowed_mentions, { parse: [], replied_user: false });
    assert.equal(sent[0]!.files?.length, 1);
    // Whoever posted the audio owns the reply's controls.
    assert.ok(customIds(sent[0]).includes("mv:restyle:130:300:400:96"));
    assert.ok(customIds(sent[0]).includes("mv:del:130"));

    worker.other = () => new Response(null, { status: 500 });
    await run(message([attachment("97", "b.mp3")]));
    assert.match(plainText(sent[1]), /could not be converted/);
    assert.deepEqual(sent[1]!.allowed_mentions, { parse: [], replied_user: false });
    worker.other = () => new Response(null, { status: 403 });
    await run(message([attachment("98", "c.mp3")]));
    assert.equal(sent.length, 2);
  });
});

Deno.test("Open in MPEG-V works out what a message is about", async () => {
  await withEnv({
    DISCORD_ACTIVITY_ENABLED: "true",
    WEB_PUBLIC_URL: "https://mpeg-v.example",
  }, () =>
    withWorker(async ({ pending }) => {
      const open = async (target: Record<string, unknown>) => {
        const { ctx, log } = fake();
        await new OpenInActivity().run({ ...ctx, target } as never);
        return { log, record: pending.claim("100") };
      };
      const names = (record: { files: { name: string }[] } | undefined) =>
        record?.files.map((file) => file.name);
      const song = attachment("61", "song.mp3");
      const link = (label: string, url: string) => ({ type: 2, style: 5, label, url });
      const card = (...buttons: unknown[]) => [{
        type: 17,
        components: [{ type: 10, content: "A card" }, { type: 1, components: buttons }],
      }];

      // A reply with nothing of its own is about the message it answers: the
      // song card under a clip opens the clip.
      const reply = await open({
        id: "401",
        attachments: [],
        author: { id: "999" },
        components: card({ type: 2, style: 2, label: "Delete", custom_id: "mv:del:100" }),
        referencedMessage: { id: "400", attachments: [song] },
      });
      assert.deepEqual(reply.log.responses, [{ type: 12 }]);
      assert.deepEqual(names(reply.record), ["song.mp3"]);
      // Its own files come first when it has some.
      const answer = await open({
        id: "402",
        attachments: [attachment("62", "answer.png")],
        referencedMessage: { id: "400", attachments: [song] },
      });
      assert.deepEqual(names(answer.record), ["answer.png"]);
      // A forwarded message carries the files of the one it passes on.
      const forwarded = await open({
        id: "403",
        attachments: [],
        messageSnapshots: [{ message: { attachments: [song] } }],
      });
      assert.deepEqual(names(forwarded.record), ["song.mp3"]);

      // One of MPEG-V's own messages opens the page it is about.
      const request = await open({
        id: "404",
        attachments: [],
        author: { id: "999" },
        components: card(
          link("Elsewhere", "https://example.com/share?r=1"),
          link("Upload a file", "https://mpeg-v.example/share?r=abc123"),
        ),
      });
      assert.deepEqual(request.log.responses, [{ type: 12 }]);
      assert.deepEqual(
        [request.record?.page, request.record?.files.length],
        ["/share?r=abc123", 0],
      );
      // The same link in anyone else's message is never followed.
      const refused = await open({ id: "405", attachments: [], author: { id: "555" }, components: card(link("Upload a file", "https://mpeg-v.example/share?r=abc123")) });
      assert.equal(refused.record, undefined);
      assert.match(plainText(refused.log.replies[0]), /nothing in this message to open/);
      // A stats card opens the stats page for the same numbers.
      const stats = (id: string) => card({ type: 3, custom_id: id, options: [] });
      const mine = await open({ id: "407", attachments: [], author: { id: "999" }, components: stats("mv:statsv:user:100:100") });
      assert.equal(mine.record?.page, "/stats");
      const server = await open({ id: "408", attachments: [], author: { id: "999" }, components: stats("mv:statsv:guild:200") });
      assert.equal(server.record?.page, "/stats?guild=200");
      // One of MPEG-V's own messages that leads nowhere in particular, such as
      // an invite, opens the workspace itself. Nothing is left waiting.
      const invite = await open({ id: "406", attachments: [], author: { id: "999" }, components: card(link("Settings", "https://mpeg-v.example/settings"), { type: 2, style: 1, label: "Join", custom_id: "mv:launch" }) });
      assert.deepEqual(invite.log.responses, [{ type: 12 }]);
      assert.equal(invite.record, undefined);

      // A message with only words opens as a text file.
      const said = await open({ id: "409", attachments: [], author: { id: "555" }, content: "Meet at **nine**.\nBring the cable." });
      assert.deepEqual(said.log.responses, [{ type: 12 }]);
      assert.deepEqual(said.record?.text, { name: "message.txt", content: "Meet at **nine**.\nBring the cable." });
      assert.equal(said.record?.files.length, 0);
      // One code block on its own opens as that code, named after its language.
      const code = await open({ id: "410", attachments: [], content: "```js\nconst a = 1;\nconsole.log(a);\n```" });
      assert.deepEqual(code.record?.text, { name: "snippet.js", content: "const a = 1;\nconsole.log(a);" });
      const forwardedWords = await open({ id: "411", attachments: [], content: "", messageSnapshots: [{ message: { attachments: [], content: "passed on" } }] });
      assert.equal(forwardedWords.record?.text?.content, "passed on");
      // A reply with words under a message with a file is about the file.
      const about = await open({ id: "412", attachments: [], content: "what is this?", referencedMessage: { id: "400", attachments: [song] } });
      assert.deepEqual(names(about.record), ["song.mp3"]);
      assert.equal(about.record?.text, undefined);
      // A pasted Discord file link counts as the file. Its size is asked for.
      const fetched = globalThis.fetch;
      const pasted = fake();
      const linked = "look https://cdn.discordapp.com/attachments/1/2/clip.mp4?ex=1&hm=2 and https://example.com/attachments/1/2/no.mp4";
      assert.deepEqual(linkedFiles(linked).map((file) => file.filename), ["clip.mp4"]);
      await openMessage(
        pasted.ctx as never,
        { id: "413", attachments: [], content: linked } as never,
        ((input: RequestInfo | URL, init?: RequestInit) =>
          String(input).startsWith("https://cdn.discordapp.com/")
            ? Promise.resolve(new Response(null, { headers: { "Content-Length": "2048", "Content-Range": "bytes 0-0/2048" } }))
            : fetched(input, init)) as typeof fetch,
      );
      const clip = pending.claim("100");
      assert.deepEqual(clip?.files.map((file) => [file.name, file.size]), [["clip.mp4", 2048]]);
      // Nothing at all still says so.
      const bare = await open({ id: "414", attachments: [], content: "   " });
      assert.match(plainText(bare.log.replies[0]), /nothing in this message to open/);
    }));
});

Deno.test("Open in MPEG-V on a board or document card joins its room", async () => {
  const { handleRooms, RoomStore } = await import("../../serve/rooms.ts");
  const { roomCard } = await import("../../web/utils/core/messageRoom.ts");
  await withEnv({ DISCORD_ACTIVITY_ENABLED: "true" }, () =>
    withWorker(async (worker) => {
      const rooms = new RoomStore();
      worker.other = (request) =>
        handleRooms(request, rooms, () => true, () => worker.database, () => {});
      // The card as Discord sends it back: its saved file listed by address.
      const card = (over: Record<string, unknown> = {}) => {
        const [box] = roomCard({
          kind: "board",
          name: "Plan",
          starterId: "100",
          savedAt: 1_700_000_000_000,
          file: "Plan.mvboard",
          ...over,
        }) as { components: Record<string, unknown>[] }[];
        for (const item of box!.components) {
          if (item.type !== 13) continue;
          Object.assign(item, {
            file: { url: cdn("71", "Plan.mvboard") },
            name: "Plan.mvboard",
            size: 2048,
          });
        }
        return [box];
      };
      const open = async (userId: string, target: Record<string, unknown>) => {
        const { ctx, log } = fake({ userId });
        await new OpenInActivity().run({ ...ctx, target } as never);
        return {
          log,
          files: worker.pending.claim(userId)?.files.map((file) => file.name),
        };
      };
      const own = { attachments: [], author: { id: "999" } };

      // The same as pressing Join: this person is let into the message's room,
      // which opens from what the message last saved. No files are handed over.
      const joined = await open("101", { ...own, id: "777", components: card() });
      assert.deepEqual(joined.log.responses, [{ type: 12 }]);
      assert.equal(joined.files, undefined);
      assert.deepEqual(rooms.waiting("101", "call"), {
        id: "777",
        kind: "board",
        name: "Plan",
      });
      const grant = rooms.enter("777", "101", "call");
      assert.equal(grant.starterId, "100");
      assert.deepEqual(grant.saved.map((file) => file.name), ["Plan.mvboard"]);

      // Any app can write a button id like ours. Another sender's message is
      // only a message with a file.
      const foreign = await open("102", {
        id: "778",
        attachments: [],
        author: { id: "555" },
        components: card(),
      });
      assert.equal(rooms.waiting("102", "elsewhere"), undefined);
      assert.deepEqual(foreign.files, ["Plan.mvboard"]);

      // An ended card has no room left: its saved file opens as a board.
      const ended = await open("103", {
        ...own,
        id: "779",
        components: card({ ended: true }),
      });
      assert.deepEqual(ended.log.responses, [{ type: 12 }]);
      assert.equal(rooms.waiting("103", "elsewhere"), undefined);
      assert.deepEqual(ended.files, ["Plan.mvboard"]);
    }));
});
