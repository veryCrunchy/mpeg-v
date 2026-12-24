import { strict as assert } from "node:assert";
import {
  COMPONENTS_V2,
  EPHEMERAL,
  fake,
  type Sent,
  withEnv,
  withWorker,
} from "./helpers.ts";
import type { SettingsStore } from "../../serve/settingsStore.ts";
const { default: Share } = await import("../commands/slash/share.ts");
const { default: RequestFile } = await import("../commands/slash/request.ts");
const { requestCard, requestOwnerCard, shareCard } = await import(
  "../utils/share.ts"
);
const { buttonRoutes, dispatch } = await import("../utils/routes.ts");
const { ownId } = await import("../utils/customId.ts");
const { ACCENT, componentCount, customIds, plainText } = await import(
  "../utils/ui.ts"
);
const { handleShares } = await import("../../serve/shares.ts");
const { ShareStore } = await import("../../serve/shareStore.ts");
const { addBlock } = await import("../../serve/settingsStore.ts");
const { shareAnnouncement, shareDefaults, shareText } = await import(
  "../../web/utils/core/share.ts"
);

const SITE = "https://mpeg-v.example";
const urls = (body: { components: unknown[] }) =>
  [...JSON.stringify(body.components).matchAll(/"url":"([^"]+)"/g)].map((
    found,
  ) => found[1]!);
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
  for (const url of urls(body)) assert.ok(url.length <= 512);
}
const ada = { id: "100", username: "ada", globalName: "Ada" };
const ben = { id: "555", username: "ben", globalName: null, bot: false };

interface Shares {
  store: InstanceType<typeof ShareStore>;
  /** What the bot sent the worker, newest last. */
  asked: { method: string; path: string; body?: Record<string, unknown> }[];
  /** Cards the worker posted to Discord. */
  posted: { url: string; body: any }[];
  now: number;
  block(scope: "user" | "guild", id: string): Promise<unknown>;
}
/** The bot against the real share routes, over a store in a directory of its own. */
async function withShares(
  work: (shares: Shares) => Promise<void>,
  site: string | undefined = SITE,
) {
  const dir = await Deno.makeTempDir({ prefix: "mpegv-bot-shares-" });
  const state = { now: Date.UTC(2026, 11, 22, 12) } as Shares;
  state.store = new ShareStore(dir, shareDefaults, () => state.now, () => {});
  state.asked = [];
  state.posted = [];
  try {
    await withEnv({ WEB_PUBLIC_URL: site }, () =>
      withWorker(async (worker) => {
        state.block = (scope, id) => addBlock(worker.database, scope, id, "test");
        worker.other = async (request) => {
          const copy = request.clone();
          state.asked.push({
            method: request.method,
            path: new URL(request.url).pathname + new URL(request.url).search,
            ...(request.body ? { body: await copy.json() } : {}),
          });
          return handleShares(request, {
            store: () => state.store,
            authorized: () => true,
            getBlocks: () => worker.database as unknown as SettingsStore,
            record: () => {},
            fetcher: ((url: string, init: RequestInit) => {
              state.posted.push({
                url: String(url),
                body: JSON.parse(String(init.body)),
              });
              return Promise.resolve(Response.json({ flags: COMPONENTS_V2 }));
            }) as typeof fetch,
            botToken: () => undefined,
            log: () => {},
          });
        };
        await work(state);
      }));
  } finally {
    await state.store.settled();
    state.store.close();
    await Deno.remove(dir, { recursive: true });
  }
}
/** Stands in for the website: sends a small file with an upload ticket or to a request. */
async function upload(
  shares: Shares,
  target: { ticket?: string; request?: string },
  user: { id: string; name: string },
  name = "holiday film.mkv",
) {
  const data = new Uint8Array(3 * 1024 * 1024);
  const started = await shares.store.startUpload(target, user, {
    name,
    size: data.length,
  });
  await shares.store.writeChunk(
    started.ticket,
    user.id,
    0,
    new Response(data).body,
  );
  const response = await handleShares(
    new Request(`http://worker.example/shares/uploads/${started.ticket}/finish`, {
      method: "POST",
      body: JSON.stringify({ userId: user.id }),
    }),
    {
      store: () => shares.store,
      authorized: () => true,
      record: () => {},
      fetcher: ((url: string, init: RequestInit) => {
        shares.posted.push({ url: String(url), body: JSON.parse(String(init.body)) });
        return Promise.resolve(Response.json({ flags: COMPONENTS_V2 }));
      }) as typeof fetch,
      botToken: () => undefined,
    },
  );
  return await response.json() as { id: string; expiresAt: number; announced: boolean };
}
/** A command context with a name, and the application id Discord sends along. */
function command(init: Parameters<typeof fake>[0] = {}) {
  const made = fake({ ...init, extra: { author: { ...ada, id: init.userId ?? ada.id } } });
  Object.assign(made.interaction, { applicationId: "900" });
  return made;
}
const seconds = (time: number) => Math.floor(time / 1000);
/**
 * A /request that was refused: the response everyone could see is removed,
 * and the one message that follows is for the person who asked alone.
 */
function assertPrivateOnly(log: ReturnType<typeof fake>["log"]) {
  assert.deepEqual(log.deferred, [false]);
  assert.equal(log.deleted, 1);
  assert.deepEqual(log.edits, []);
  assert.equal(log.replies.length, 1);
  assert.equal(log.replies[0]!.flags, COMPONENTS_V2 | EPHEMERAL);
}

Deno.test("both commands are available wherever the app is installed", () => {
  const share = new Share().toJSON();
  assert.equal(share.name, "share");
  assert.deepEqual(share.integration_types, [0, 1]);
  assert.deepEqual(share.contexts, [0, 1, 2]);
  assert.deepEqual(
    share.options.map((option) => [option.name, option.required ?? false]),
    [["expires", false], ["delete", false]],
  );
  // A command cannot carry a file over Discord's limit, so neither takes one.
  assert.ok(!share.options.some((option) => option.type === 11));
  const expires = share.options[0] as { choices: { name: string; value: string }[] };
  assert.deepEqual(expires.choices, [
    { name: "1 hour", value: "1h" },
    { name: "24 hours", value: "24h" },
    { name: "7 days", value: "7d" },
  ]);
  const request = new RequestFile().toJSON();
  assert.equal(request.name, "request");
  assert.deepEqual(request.integration_types, [0, 1]);
  assert.deepEqual(request.contexts, [0, 1, 2]);
  assert.deepEqual(
    request.options.map((option) => option.name),
    ["note", "from", "anyone", "expires", "delete"],
  );
  for (const declared of [share, request]) {
    assert.ok(declared.description.length <= 100);
    for (const option of declared.options) {
      assert.ok(option.description.length <= 100, option.name);
    }
  }
});

Deno.test("/share answers privately with a link to the upload page for that one share", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command();
    await new Share().run(ctx as never);
    assert.deepEqual(log.deferred, [true]);
    const body = log.last;
    assertSendable(body);
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    assert.equal(accent(body), ACCENT.brand);
    const startBy = seconds(shares.now + 30 * 60_000);
    assert.equal(
      plainText(body),
      [
        [
          "### Share a file",
          "Upload it on the website. Its download link is posted here when the upload finishes.",
          "-# Up to 2.0 GiB. Deleted after 24 hours.",
          `-# The upload link is for your account only and stops working <t:${startBy}:R>. An upload that finishes after <t:${
            seconds(shares.now + 14 * 60_000)
          }:f> gives you a link to paste here yourself.`,
        ].join("\n"),
        "Upload a file",
        "Delete",
      ].join("\n"),
    );
    // The worker was told who asked and where, and how to post there later.
    assert.deepEqual(shares.asked[0], {
      method: "POST",
      path: "/shares",
      body: {
        owner: { id: "100", name: "Ada" },
        guildId: "200",
        channelId: "300",
        site: SITE,
        followUp: { applicationId: "900", token: "synthetic-interaction" },
      },
    });
    const [link] = urls(body);
    assert.match(link!, /^https:\/\/mpeg-v\.example\/share\?t=[a-z2-7]{52}$/);
    const [id] = customIds(body);
    assert.match(id!, /^mv:share:del:[a-z2-7]{26}$/);

    // The ticket in the link is the one that uploads, for this account only.
    const ticket = new URL(link!).searchParams.get("t")!;
    await assert.rejects(
      () => upload(shares, { ticket }, { id: "555", name: "Ben" }),
      { code: "wrong_account" },
    );
    const done = await upload(shares, { ticket }, { id: "100", name: "Ada" });
    assert.equal(done.id, id!.split(":")[3]);
    assert.equal(done.announced, true);
  });
});

Deno.test("the chosen lifetime and deletion reach the worker, and a direct message deletes after one download", async () => {
  await withShares(async (shares) => {
    const chosen = command({ options: { expires: "7d", delete: "once" } });
    await new Share().run(chosen.ctx as never);
    assert.deepEqual(
      [shares.asked[0]!.body!.lifetime, shares.asked[0]!.body!.once],
      ["7d", true],
    );
    assert.match(
      plainText(chosen.log.last),
      /Deleted after 7 days, or after the first download\./,
    );
    const kept = command({ guildId: null, userId: "101", options: { delete: "expiry" } });
    await new Share().run(kept.ctx as never);
    assert.equal(shares.asked[1]!.body!.once, false);
    assert.equal(shares.asked[1]!.body!.guildId, undefined);
    // Nothing chosen, in a direct message.
    const direct = command({ guildId: null, userId: "102" });
    await new Share().run(direct.ctx as never);
    assert.equal(shares.asked[2]!.body!.once, undefined);
    assert.match(
      plainText(direct.log.last),
      /Deleted after 24 hours, or after the first download\./,
    );
  });
});

Deno.test("the card posted when a shared file arrives names it, its sender and its expiry, and pings nobody", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command();
    await new Share().run(ctx as never);
    const ticket = new URL(urls(log.last)[0]!).searchParams.get("t")!;
    const done = await upload(shares, { ticket }, { id: "100", name: "Ada" }, "my_film [final].mkv");
    assert.equal(shares.posted.length, 1);
    // Sent with the command's own reply token, which works where the bot is not a member.
    assert.equal(
      shares.posted[0]!.url,
      "https://discord.com/api/v10/webhooks/900/synthetic-interaction?wait=true",
    );
    const card = shares.posted[0]!.body as Sent;
    assertSendable(card);
    assert.equal(card.flags, COMPONENTS_V2);
    assert.deepEqual(card.allowed_mentions, { parse: [] });
    assert.equal(accent(card), ACCENT.brand);
    assert.equal(
      plainText(card),
      [
        [
          "### my\\_film \\[final\\].mkv",
          "3.0 MiB · shared by <@100>",
          `-# Deleted <t:${seconds(done.expiresAt)}:R>.`,
        ].join("\n"),
        "Download",
      ].join("\n"),
    );
    assert.deepEqual(urls(card), [`${SITE}/f/${done.id}`]);
    assert.deepEqual(customIds(card), []);
  });
  // The same card for a file that goes after one download.
  const once = shareAnnouncement({
    id: "a".repeat(26),
    name: "notes.txt",
    size: 10,
    uploaderId: "100",
    expiresAt: 1_800_000_000_000,
    once: true,
    restricted: false,
  }, SITE);
  assert.match(
    plainText(once),
    /-# Deleted <t:1800000000:R>, or after the first download\.$/m,
  );
});

Deno.test("refusals are said privately, in the worker's own words", async () => {
  await withShares(async (shares) => {
    // No website: nothing is asked of the worker.
    const { ctx, log } = command();
    await new Share().run(ctx as never);
    assert.equal(shares.asked.length, 0);
    assert.equal(
      plainText(log.last),
      "Files are uploaded on the MPEG-V website, which is not set up for this bot.",
    );
    const asking = command();
    await new RequestFile().run(asking.ctx as never);
    assert.equal(shares.asked.length, 0);
    assertPrivateOnly(asking.log);
  }, "");
  await withShares(async (shares) => {
    for (let count = 0; count < shareDefaults.activePerAccount; count++) {
      await new Share().run(command().ctx as never);
    }
    const { ctx, log } = command();
    await new Share().run(ctx as never);
    assert.equal(plainText(log.last), shareText.tooMany(3));
    assert.equal(accent(log.last), ACCENT.error);
    assert.deepEqual(log.deferred, [true]);
    // The same limit holds a request back, and nothing is posted publicly.
    const asking = command();
    await new RequestFile().run(asking.ctx as never);
    assert.equal(plainText(asking.log.last), shareText.tooMany(3));
    assertPrivateOnly(asking.log);

    await shares.block("user", "777");
    const blocked = command({ userId: "777" });
    await new Share().run(blocked.ctx as never);
    assert.match(plainText(blocked.log.last), /not available to this account or server/);
    // Where to ask for a review, then the terms.
    assert.deepEqual(urls(blocked.log.last), [
      "https://discord.gg/UeZ3KEbUUm",
      `${SITE}/terms`,
    ]);
    await shares.block("guild", "888");
    const server = command({ userId: "778", guildId: "888" });
    await new RequestFile().run(server.ctx as never);
    assert.match(plainText(server.log.last), /not available to this account or server/);
    assertPrivateOnly(server.log);
  });
});

Deno.test("/request answers with a public card that has an upload button, and a private one follows for the person who asked", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command({
      options: { note: "the *minutes* from Tuesday @everyone", from: ben },
    });
    await new RequestFile().run(ctx as never);
    // The request is the command's own answer, so it reads "Ada used /request".
    assert.deepEqual(log.deferred, [false]);
    assert.equal(log.deleted, 0);
    assert.deepEqual(shares.asked[0]!.body, {
      owner: { id: "100", name: "Ada" },
      guildId: "200",
      channelId: "300",
      site: SITE,
      followUp: { applicationId: "900", token: "synthetic-interaction" },
      askedOf: { id: "555", name: "ben" },
      note: "the *minutes* from Tuesday @everyone",
    });
    const closes = seconds(shares.now + 86_400_000);
    assert.equal(log.replies.length, 1);
    const mine = log.replies[0]!;
    assertSendable(mine);
    assert.equal(mine.flags, COMPONENTS_V2 | EPHEMERAL);
    assert.equal(
      plainText(mine),
      [
        [
          "### Your file request",
          "The file shows up on the request page. Deleted after 24 hours, or after the first download.",
          `-# The request closes <t:${closes}:R>, or when its file has arrived.`,
        ].join("\n"),
        "Open request",
        "Close request",
      ].join("\n"),
    );
    const id = customIds(mine)[0]!.split(":")[3]!;
    assert.deepEqual(customIds(mine), [`mv:share:close:${id}`]);
    assert.deepEqual(urls(mine), [`${SITE}/share?m=${id}`]);

    assert.equal(log.edits.length, 1);
    const card = log.edits[0]!;
    assertSendable(card);
    // Public, and nobody is pinged by it.
    assert.equal(card.flags, COMPONENTS_V2);
    assert.deepEqual(card.allowed_mentions, { parse: [] });
    assert.equal(
      plainText(card),
      [
        [
          "### File request",
          "<@100> is asking <@555> for a file.",
          "> the \\*minutes\\* from Tuesday \\@everyone",
          `-# Up to 2.0 GiB. Closes <t:${closes}:R>. Only <@100> can download it.`,
        ].join("\n"),
        "Upload a file",
      ].join("\n"),
    );
    assert.deepEqual(urls(card), [`${SITE}/share?r=${id}`]);
    assert.deepEqual(customIds(card), []);

    // Only the person named can answer; the requester hears of it in the same place.
    await assert.rejects(
      () => upload(shares, { request: id }, { id: "666", name: "Eve" }),
      { code: "request_other" },
    );
    const done = await upload(shares, { request: id }, { id: "555", name: "Ben" });
    assert.equal(done.announced, true);
    const arrived = shares.posted[0]!.body as Sent;
    assertSendable(arrived);
    // No direct message could be sent in this test, so the card calls the person who asked, and only them.
    assert.deepEqual(arrived.allowed_mentions, { parse: [], users: ["100"] });
    assert.equal(
      plainText(arrived),
      [
        [
          "### holiday film.mkv",
          "3.0 MiB · from <@555> for <@100>",
          `-# Only <@100> can download it. Deleted <t:${
            seconds(done.expiresAt)
          }:R>, or after the first download.`,
        ].join("\n"),
        "Download",
      ].join("\n"),
    );
    assert.deepEqual(urls(arrived), [`${SITE}/f/${done.id}`]);
  });
});

Deno.test("the bot tells the worker which message is the request's card, and the worker keeps it up to date", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command({
      options: { note: "the minutes" },
      // Discord hands back the message it stored.
      sent: (body: Sent) => ({ id: "4000", flags: body.flags }),
    });
    await new RequestFile().run(ctx as never);
    const id = new URL(urls(log.edits[0]!)[0]!).searchParams.get("r")!;
    assert.deepEqual(shares.asked.at(-1), {
      method: "POST",
      path: `/shares/requests/${id}/posted`,
      body: { userId: "100", messageId: "4000" },
    });
    const done = await upload(shares, { request: id }, { id: "555", name: "Ben" });
    // After the file's own card, the request's card is drawn again.
    assert.equal(shares.posted.length, 2);
    const redrawn = shares.posted[1]!;
    assert.equal(
      redrawn.url,
      "https://discord.com/api/v10/webhooks/900/synthetic-interaction/messages/4000",
    );
    assertSendable(redrawn.body);
    assert.equal(
      plainText(redrawn.body),
      [
        [
          "### File request",
          "<@100> is asking for a file.",
          "> the minutes",
          "-# Closed. 1 file has arrived. Only <@100> can download it.",
        ].join("\n"),
        "Download",
      ].join("\n"),
    );
    assert.deepEqual(urls(redrawn.body), [`${SITE}/f/${done.id}`]);
  });
  // A card that only the person who asked can see is not one to come back to.
  await withShares(async (shares) => {
    const { ctx } = command({
      sent: (body: Sent) => ({ id: "4000", flags: (body.flags ?? 0) | EPHEMERAL }),
    });
    await new RequestFile().run(ctx as never);
    assert.ok(!shares.asked.some((call) => call.path.endsWith("/posted")));
  });
});

Deno.test("an open request says so, and a bot cannot be asked", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command({ options: { anyone: true, expires: "1h" } });
    await new RequestFile().run(ctx as never);
    assert.deepEqual(
      [shares.asked[0]!.body!.restricted, shares.asked[0]!.body!.lifetime],
      [false, "1h"],
    );
    assert.equal(
      plainText(log.edits[0]),
      [
        [
          "### File request",
          "<@100> is asking for a file.",
          `-# Up to 2.0 GiB. Closes <t:${
            seconds(shares.now + 3_600_000)
          }:R>. Anyone here can download it.`,
        ].join("\n"),
        "Upload a file",
      ].join("\n"),
    );
    // A file for everyone stays until it expires.
    assert.match(plainText(log.replies[0]), /Deleted after 1 hour\.$/m);

    const robot = command({ options: { from: { id: "9", bot: true } } });
    await new RequestFile().run(robot.ctx as never);
    assert.equal(plainText(robot.log.last), "A bot cannot upload a file.");
    assert.equal(robot.log.last.flags, COMPONENTS_V2 | EPHEMERAL);
    assert.equal(shares.asked.length, 1);
  });
});

Deno.test("when the request card cannot be posted, the person who asked gets the link to pass on", async () => {
  for (const failing of ["refused", "private"] as const) {
    await withShares(async () => {
      const { ctx, log } = command({
        // Discord shows the card to the requester alone where apps may not post.
        sent: () => ({ flags: COMPONENTS_V2 | EPHEMERAL }),
      });
      if (failing === "refused") {
        ctx.editOrReply = () => {
          throw new Error("Missing Access");
        };
      }
      await new RequestFile().run(ctx as never);
      // A response Discord refused is not left saying "thinking".
      assert.equal(log.deleted, failing === "refused" ? 1 : 0);
      assert.equal(log.replies.length, 1);
      const mine = log.replies[0]!;
      assert.equal(mine.flags, COMPONENTS_V2 | EPHEMERAL);
      const id = customIds(mine)[0]!.split(":")[3]!;
      assert.match(
        plainText(mine),
        new RegExp(
          `The request could not be posted here\\. Send this link yourself:\\n${SITE}/share\\?r=${id}\\n`,
        ),
      );
      assertSendable(mine);
    });
  }
});

Deno.test("where the server keeps the bot out of the channel, nothing is posted there", async () => {
  await withShares(async (shares) => {
    // The server installed the bot, and this channel does not let it write.
    const quiet = { installed: true, appPermissions: 0n };
    const asking = command(quiet);
    await new RequestFile().run(asking.ctx as never);
    assert.deepEqual(asking.log.deferred, [true]);
    assert.deepEqual(asking.log.replies, []);
    assert.equal(asking.log.edits.length, 1);
    const id = customIds(asking.log.edits[0])[0]!.split(":")[3]!;
    assert.match(
      plainText(asking.log.edits[0]),
      new RegExp(`Send this link yourself:\\n${SITE}/share\\?r=${id}\\n`),
    );
    // The worker is not given the means to post there later either.
    assert.equal(shares.asked[0]!.body!.followUp, undefined);
    const done = await upload(shares, { request: id }, { id: "555", name: "Ben" });
    assert.equal(done.announced, false);
    assert.deepEqual(shares.posted, []);

    const sharing = command(quiet);
    await new Share().run(sharing.ctx as never);
    assert.equal(shares.asked.at(-1)!.body!.followUp, undefined);
    assert.match(
      plainText(sharing.log.last),
      /^### Share a file\nUpload it on the website\. You get its download link there, to send yourself\.$/m,
    );
    assert.doesNotMatch(plainText(sharing.log.last), /paste here/);

    // Where it may write, the card is posted and so is the file's.
    const open = command({ installed: true, appPermissions: 0x400n | 0x800n | 0x8000n });
    await new RequestFile().run(open.ctx as never);
    assert.deepEqual(open.log.deferred, [false]);
    assert.deepEqual(shares.asked.at(-1)!.body!.followUp, {
      applicationId: "900",
      token: "synthetic-interaction",
    });
  });
});

Deno.test("the buttons on the private cards delete a share and close a request, for their owner only", async () => {
  await withShares(async (shares) => {
    const { ctx, log } = command();
    await new Share().run(ctx as never);
    const deleteId = customIds(log.last)[0]!;
    const fileId = deleteId.split(":")[3]!;
    const ticket = new URL(urls(log.last)[0]!).searchParams.get("t")!;
    await upload(shares, { ticket }, { id: "100", name: "Ada" });

    // Someone else's press, were the id ever to reach them.
    const other = fake({ customId: deleteId, userId: "555" });
    await dispatch(buttonRoutes, other.ctx as never);
    assert.equal(plainText(other.log.last), shareText.notYours);
    assert.equal(accent(other.log.last), ACCENT.error);
    assert.equal((await shares.store.file(fileId)).name, "holiday film.mkv");

    const mine = fake({ customId: deleteId, userId: "100" });
    await dispatch(buttonRoutes, mine.ctx as never);
    assert.equal(mine.log.updates, 1);
    assert.equal(plainText(mine.log.last), "Deleted. Its link no longer works.");
    assert.equal(accent(mine.log.last), ACCENT.success);
    // The card is replaced whole, so its upload link goes with it.
    assert.deepEqual(urls(mine.log.last), []);
    await assert.rejects(() => shares.store.file(fileId), { code: "gone" });
    assert.equal(shares.asked.at(-1)!.path, `/shares/files/${fileId}?userId=100`);

    const asking = command();
    await new RequestFile().run(asking.ctx as never);
    const closeId = customIds(asking.log.replies[0])[0]!;
    const requestId = closeId.split(":")[3]!;
    const stranger = fake({ customId: closeId, userId: "555" });
    await dispatch(buttonRoutes, stranger.ctx as never);
    assert.equal(plainText(stranger.log.last), shareText.requestGone);
    const closing = fake({ customId: closeId, userId: "100" });
    await dispatch(buttonRoutes, closing.ctx as never);
    assert.equal(
      plainText(closing.log.last),
      "Closed. A file that already arrived stays until it expires or you delete it.\nOpen request",
    );
    assert.deepEqual(urls(closing.log.last), [`${SITE}/share?m=${requestId}`]);
    await assert.rejects(
      () => upload(shares, { request: requestId }, { id: "555", name: "Ben" }),
      { code: "request_closed" },
    );

    // An id that is not one of ours gets the usual answer for a stale control.
    const odd = fake({ customId: "mv:share:del:not-an-id" });
    await dispatch(buttonRoutes, odd.ctx as never);
    assert.match(plainText(odd.log.last), /out of date/);
  });
});

Deno.test("the cards fit Discord's limits with the longest names and notes", () => {
  const created = {
    id: "a".repeat(26),
    ticket: "b".repeat(52),
    startBy: 1_800_000_000_000,
    keepSeconds: 604_800,
    once: true,
    maxFileBytes: shareDefaults.maxFileBytes,
    announceUntil: 1_800_000_000_000,
    closesAt: 1_800_000_000_000,
    restricted: true,
  };
  assertSendable(shareCard(created, `${SITE}/share?t=${created.ticket}`));
  assertSendable(
    requestCard(
      created,
      { ownerId: "1".repeat(20), fromId: "2".repeat(20), note: "*".repeat(200) },
      SITE,
    ),
  );
  assertSendable(
    requestOwnerCard(created, `${SITE}/share?m=${created.id}`, `${SITE}/share?r=${created.id}`),
  );
  assertSendable(
    shareAnnouncement({
      id: created.id,
      name: `${"[".repeat(176)}.mkv`,
      size: 2 ** 31,
      uploaderId: "1".repeat(20),
      requesterId: "2".repeat(20),
      expiresAt: 1_800_000_000_000,
      once: true,
      restricted: true,
    }, SITE),
  );
});
