import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  blockCheck,
  canPostFiles,
  channelPermissions,
  describeFile,
  Permission,
  postFile,
  postingTarget,
  uploadLimit,
} from "../server/utils/channelPost";

const { VIEW_CHANNEL, SEND_MESSAGES, ATTACH_FILES, SEND_MESSAGES_IN_THREADS } =
  Permission;
const POST = VIEW_CHANNEL | SEND_MESSAGES | ATTACH_FILES;
const text = (value: bigint) => value.toString();
const member = (
  everyone: bigint,
  overwrites: { id: string; allow?: bigint; deny?: bigint }[] = [],
  extra: Partial<Parameters<typeof channelPermissions>[0]> = {},
) =>
  channelPermissions({
    guildId: "100",
    userId: "55",
    ownerId: "1",
    roles: [
      { id: "100", permissions: text(everyone) },
      { id: "200", permissions: text(ATTACH_FILES) },
      { id: "300", permissions: "8" },
    ],
    memberRoles: [],
    overwrites: overwrites.map((item) => ({
      id: item.id,
      allow: text(item.allow ?? 0n),
      deny: text(item.deny ?? 0n),
    })),
    ...extra,
  });

test("channel permissions follow roles, then overwrites in Discord's order", () => {
  assert.equal(member(POST), POST);
  assert.equal(canPostFiles(member(POST)), true);
  // A role the member holds adds to @everyone.
  assert.equal(canPostFiles(member(VIEW_CHANNEL | SEND_MESSAGES)), false);
  assert.equal(
    canPostFiles(member(VIEW_CHANNEL | SEND_MESSAGES, [], { memberRoles: ["200"] })),
    true,
  );
  // The channel's @everyone overwrite is applied first.
  assert.equal(
    canPostFiles(member(POST, [{ id: "100", deny: ATTACH_FILES }])),
    false,
  );
  // A role overwrite that allows wins over the @everyone denial.
  assert.equal(
    canPostFiles(
      member(
        POST,
        [{ id: "100", deny: ATTACH_FILES }, { id: "200", allow: ATTACH_FILES }],
        { memberRoles: ["200"] },
      ),
    ),
    true,
  );
  // Between role overwrites, an allow wins over a denial.
  assert.equal(
    canPostFiles(
      member(
        POST,
        [{ id: "200", deny: SEND_MESSAGES }, { id: "400", allow: SEND_MESSAGES }],
        { memberRoles: ["200", "400"] },
      ),
    ),
    true,
  );
  // The member's own overwrite has the last word, both ways.
  assert.equal(
    canPostFiles(
      member(
        POST,
        [{ id: "200", allow: ATTACH_FILES }, { id: "55", deny: ATTACH_FILES }],
        { memberRoles: ["200"] },
      ),
    ),
    false,
  );
  assert.equal(
    canPostFiles(member(VIEW_CHANNEL, [{ id: "55", allow: SEND_MESSAGES | ATTACH_FILES }])),
    true,
  );
  // Overwrites for roles the member does not hold change nothing.
  assert.equal(member(POST, [{ id: "200", deny: POST }]), POST);
  // Without View Channel nothing else counts.
  assert.equal(canPostFiles(member(POST, [{ id: "100", deny: VIEW_CHANNEL }])), false);
  // Malformed permission values count as no permissions.
  assert.equal(
    channelPermissions({
      guildId: "100",
      userId: "55",
      ownerId: "1",
      roles: [{ id: "100", permissions: "-1" }, { id: "100", permissions: 2048 }],
      memberRoles: [],
      overwrites: [],
    }),
    0n,
  );
});

test("owners and administrators skip overwrites; timed-out members can only look", () => {
  const closed = [{ id: "100", deny: POST }, { id: "55", deny: POST }];
  assert.equal(canPostFiles(member(0n, closed)), false);
  assert.equal(canPostFiles(member(0n, closed, { userId: "1" })), true);
  assert.equal(canPostFiles(member(0n, closed, { memberRoles: ["300"] })), true);
  assert.equal(
    canPostFiles(member(0n, closed, { memberRoles: ["300"], timedOut: true })),
    true,
  );
  const timedOut = member(POST, [], { timedOut: true });
  assert.equal(timedOut, VIEW_CHANNEL);
  assert.equal(canPostFiles(timedOut), false);
});

test("threads need their own send permission and locked threads need a moderator", () => {
  assert.equal(canPostFiles(POST, { thread: true }), false);
  const inThreads = VIEW_CHANNEL | SEND_MESSAGES_IN_THREADS | ATTACH_FILES;
  assert.equal(canPostFiles(inThreads, { thread: true }), true);
  assert.equal(canPostFiles(inThreads), false);
  assert.equal(canPostFiles(inThreads, { thread: true, locked: true }), false);
  assert.equal(
    canPostFiles(inThreads | Permission.MANAGE_THREADS, { thread: true, locked: true }),
    true,
  );
  // Bits above 32 survive the arithmetic.
  assert.equal(SEND_MESSAGES_IN_THREADS, 274877906944n);
  assert.equal(
    canPostFiles(
      member(VIEW_CHANNEL | ATTACH_FILES, [{ id: "100", allow: SEND_MESSAGES_IN_THREADS }]),
      { thread: true },
    ),
    true,
  );
});

const bytes = (start: number[] | string, length = 32) => {
  const out = new Uint8Array(Math.max(length, start.length));
  out.set(typeof start === "string" ? new TextEncoder().encode(start) : start);
  return out;
};
test("the content type comes from the bytes and the name is made safe", () => {
  const png = bytes([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
  assert.deepEqual(describeFile(png, "holiday.png"), {
    name: "holiday.png",
    type: "image/png",
  });
  // A name that claims another type gets the real extension.
  assert.equal(describeFile(png, "report.pdf")!.name, "report.png");
  assert.equal(describeFile(png, "setup.exe")!.name, "setup.png");
  assert.equal(describeFile(png, "no extension")!.name, "no extension.png");
  // Paths, control characters, reserved names and reordering marks are removed.
  assert.equal(describeFile(png, "..\\..\\etc/passwd")!.name, "_.._etc_passwd.png");
  assert.equal(describeFile(png, "a\n\0b.png")!.name, "a__b.png");
  assert.equal(describeFile(png, "con.png")!.name, "file-con.png");
  assert.equal(describeFile(png, "photo\u202egnp.exe")!.name, "photognp.png");
  assert.equal(describeFile(png, undefined)!.name, "file.png");
  assert.equal(describeFile(png, ["a.png", "b.png"])!.name, "file.png");
  assert.equal(describeFile(png, "x".repeat(500) + ".png")!.name.length <= 144, true);

  const kinds: [Uint8Array, string, string][] = [
    [bytes([0xff, 0xd8, 0xff, 0xe0]), "a.jpeg", "image/jpeg"],
    [bytes("GIF89a"), "a.gif", "image/gif"],
    [bytes("RIFF\0\0\0\0WEBP"), "a.webp", "image/webp"],
    [bytes("RIFF\0\0\0\0WAVE"), "a.wav", "audio/wav"],
    [bytes("\0\0\0\x1cftypavif"), "a.avif", "image/avif"],
    [bytes("\0\0\0\x1cftypisom"), "a.mp4", "video/mp4"],
    [bytes("\0\0\0\x1cftypM4A "), "a.m4a", "audio/mp4"],
    [bytes([0x1a, 0x45, 0xdf, 0xa3]), "a.webm", "video/webm"],
    [bytes("OggS"), "a.opus", "audio/ogg"],
    [bytes("fLaC"), "a.flac", "audio/flac"],
    [bytes("ID3\x04"), "a.mp3", "audio/mpeg"],
    [bytes([0xff, 0xfb, 0x90, 0x64]), "a.mp3", "audio/mpeg"],
    [bytes([0xff, 0xf1, 0x50, 0x80]), "a.aac", "audio/aac"],
    [bytes("%PDF-1.7\n"), "a.pdf", "application/pdf"],
    [bytes("PK\x03\x04"), "a.zip", "application/zip"],
    [bytes([0x1f, 0x8b, 8]), "a.tar.gz", "application/gzip"],
    [
      bytes([0x42, 0x4d, 70, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0]),
      "a.bmp",
      "image/bmp",
    ],
    [new TextEncoder().encode('{"a":"ü"}\r\n'), "a.json", "text/plain; charset=utf-8"],
  ];
  for (const [content, name, type] of kinds) {
    assert.deepEqual(describeFile(content, name), { name, type }, name);
  }
  // Containers built on ZIP, and text that a browser would run, are renamed.
  assert.equal(describeFile(bytes("PK\x03\x04"), "tool.jar")!.name, "tool.zip");
  assert.equal(
    describeFile(new TextEncoder().encode("<script>"), "page.html")!.name,
    "page.txt",
  );
  // Anything else is not a toolbox result.
  assert.equal(describeFile(bytes("MZ\x90\0\x03"), "a.exe"), undefined);
  assert.equal(describeFile(new Uint8Array([0xc3, 0x28, 0x41]), "a.txt"), undefined);
  assert.equal(describeFile(bytes([0xff, 0xfe, 0x68, 0]), "utf16.txt"), undefined);
});

const INSTANCE = "i-900-gc-100-11";
interface World {
  instance?: unknown;
  users?: string[];
  everyone?: bigint;
  memberRoles?: string[];
  timedOutUntil?: string;
  /** The server's boost level. */
  tier?: number;
  channel?: Record<string, unknown>;
  parent?: Record<string, unknown>;
  status?: Partial<Record<"instance" | "guild" | "member" | "channel" | "parent", number>>;
}
function discord(world: World = {}) {
  const paths: string[] = [];
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/v10", "");
    paths.push(path);
    assert.equal(
      new Headers(init?.headers).get("Authorization"),
      "Bot synthetic-bot-token",
    );
    const key = path.startsWith("/applications/")
      ? "instance"
      : path.includes("/members/")
      ? "member"
      : path.startsWith("/guilds/")
      ? "guild"
      : path === "/channels/11"
      ? "channel"
      : "parent";
    if (world.status?.[key]) return new Response(null, { status: world.status[key] });
    if (key === "instance") {
      assert.equal(path, `/applications/900/activity-instances/${INSTANCE}`);
      return Response.json(world.instance ?? {
        application_id: "900",
        instance_id: INSTANCE,
        launch_id: "901",
        location: { id: "gc-100-11", kind: "gc", channel_id: "11", guild_id: "100" },
        users: world.users ?? ["55"],
      });
    }
    if (key === "guild") {
      return Response.json({
        owner_id: "1",
        premium_tier: world.tier,
        roles: [
          { id: "100", permissions: text(world.everyone ?? POST) },
          { id: "200", permissions: text(ATTACH_FILES) },
        ],
      });
    }
    if (key === "member") {
      return Response.json({
        roles: world.memberRoles ?? [],
        communication_disabled_until: world.timedOutUntil ?? null,
      });
    }
    if (key === "channel") {
      return Response.json(
        world.channel ?? { id: "11", type: 0, guild_id: "100", permission_overwrites: [] },
      );
    }
    return Response.json(
      world.parent ?? { id: "12", type: 0, guild_id: "100", permission_overwrites: [] },
    );
  }) as typeof fetch;
  return { fetcher, paths };
}
// Each call gets its own moment, far from the last, so remembered answers
// from one case never reach the next.
let clock = 1_000_000_000_000;
const target = (
  world: World = {},
  options: { blocked?: string[]; user?: string; instance?: unknown } = {},
) => {
  const { fetcher } = discord(world);
  return postingTarget(options.instance ?? INSTANCE, options.user ?? "55", {
    botToken: "synthetic-bot-token",
    applicationId: "900",
    blocked: async (scope, id) =>
      (options.blocked ?? []).includes(`${scope}:${id}`),
    fetcher,
    now: clock += 10_000_000,
  });
};
const falls = (reason: string) => (error: any) => {
  assert.equal(error.statusCode, 409);
  assert.deepEqual(error.data, { reason });
  return true;
};

test("a participant with permission may post where the Activity is running", async () => {
  assert.deepEqual(await target(), { guildId: "100", channelId: "11", uploadBytes: 10 * 1024 * 1024 });
  // Voice channels take messages too.
  assert.deepEqual(
    await target({ channel: { type: 2, guild_id: "100" } }),
    { guildId: "100", channelId: "11", uploadBytes: 10 * 1024 * 1024 },
  );
});

test("the place comes from Discord and the caller must be taking part", async () => {
  await assert.rejects(() => target({ users: ["56"] }), { statusCode: 403 });
  await assert.rejects(() => target({}, { user: "56" }), { statusCode: 403 });
  await assert.rejects(() => target({ instance: {} }), { statusCode: 403 });
  for (const instance of [undefined, 5, "", "../guilds/100", "a".repeat(129), ["x"]]) {
    await assert.rejects(
      () => postingTarget(instance, "55", {
        botToken: "synthetic-bot-token",
        applicationId: "900",
        blocked: async () => false,
        fetcher: (async () => assert.fail("Discord must not be asked")) as typeof fetch,
      }),
      { statusCode: 400 },
    );
  }
});

test("places where the bot cannot post ask for the share dialog instead", async () => {
  const location = { id: "pc-77", kind: "pc", channel_id: "77" };
  await assert.rejects(
    () => target({ instance: { location, users: ["55"] } }),
    falls("dm"),
  );
  await assert.rejects(
    () => target({ instance: { location: { ...location, guild_id: null }, users: ["55"] } }),
    falls("dm"),
  );
  await assert.rejects(() => target({ status: { instance: 404 } }), falls("no_instance"));
  await assert.rejects(() => target({ status: { guild: 403 } }), falls("bot_missing"));
  await assert.rejects(() => target({ status: { guild: 404 } }), falls("bot_missing"));
  await assert.rejects(() => target({ status: { channel: 403 } }), falls("bot_permission"));
  await assert.rejects(
    () => target({ channel: { type: 15, guild_id: "100" } }),
    falls("unsupported_channel"),
  );
  await assert.rejects(
    () =>
      postingTarget(INSTANCE, "55", {
        botToken: "",
        applicationId: "900",
        blocked: async () => false,
      }),
    falls("unavailable"),
  );
});

test("people who may not post files there are refused", async () => {
  const refused = { statusCode: 403 };
  await assert.rejects(() => target({ everyone: VIEW_CHANNEL | SEND_MESSAGES }), refused);
  await assert.rejects(() => target({ status: { member: 404 } }), refused);
  await assert.rejects(
    () =>
      target({
        channel: {
          type: 0,
          guild_id: "100",
          permission_overwrites: [{ id: "55", type: 1, allow: "0", deny: text(SEND_MESSAGES) }],
        },
      }),
    refused,
  );
  await assert.rejects(
    () => target({ timedOutUntil: new Date(clock + 20_000_000).toISOString() }),
    refused,
  );
  // A time-out that has ended no longer counts.
  assert.ok(await target({ timedOutUntil: new Date(1_000).toISOString() }));
  // The role that grants Attach Files is enough.
  assert.ok(
    await target({ everyone: VIEW_CHANNEL | SEND_MESSAGES, memberRoles: ["200"] }),
  );
});

test("threads use the parent channel's overwrites and the thread permission", async () => {
  const thread = { type: 11, guild_id: "100", parent_id: "12" };
  await assert.rejects(() => target({ channel: thread }), { statusCode: 403 });
  const inThreads = VIEW_CHANNEL | SEND_MESSAGES_IN_THREADS | ATTACH_FILES;
  assert.ok(await target({ channel: thread, everyone: inThreads }));
  await assert.rejects(
    () =>
      target({
        channel: thread,
        everyone: inThreads,
        parent: {
          type: 0,
          guild_id: "100",
          permission_overwrites: [{ id: "100", allow: "0", deny: text(ATTACH_FILES) }],
        },
      }),
    { statusCode: 403 },
  );
  await assert.rejects(
    () =>
      target({
        channel: { ...thread, thread_metadata: { locked: true } },
        everyone: inThreads,
      }),
    { statusCode: 403 },
  );
  await assert.rejects(
    () => target({ channel: thread, everyone: inThreads, status: { parent: 403 } }),
    falls("bot_permission"),
  );
});

test("blocked accounts and servers are refused before anything is read", async () => {
  await assert.rejects(() => target({}, { blocked: ["user:55"] }), {
    statusCode: 403,
    statusMessage: /account/,
  });
  await assert.rejects(() => target({}, { blocked: ["guild:100"] }), {
    statusCode: 403,
    statusMessage: /server/,
  });
  const asked: string[] = [];
  const worker = (answer: unknown, status = 200) =>
    (async (url: string, init?: RequestInit) => {
      asked.push(new URL(url).pathname);
      assert.equal(
        new Headers(init?.headers).get("Authorization"),
        "Bearer synthetic-service-token",
      );
      return Response.json(answer, { status });
    }) as typeof fetch;
  const check = (fetcher: typeof fetch) =>
    blockCheck("http://worker.example", "synthetic-service-token", fetcher);
  assert.equal(await check(worker({ blocked: true, block: {} }))("user", "55"), true);
  assert.equal(await check(worker({ blocked: false, block: null }))("guild", "100"), false);
  assert.deepEqual(asked, ["/blocks/user/55", "/blocks/guild/100"]);
  // No clear answer refuses, as it does on the worker.
  await assert.rejects(() => check(worker({}))("user", "55"), { statusCode: 503 });
  await assert.rejects(() => check(worker({}, 500))("user", "55"), { statusCode: 503 });
  await assert.rejects(() => blockCheck("", "")("user", "55"), { statusCode: 503 });
});

test("Discord failures answer 503 and never a gateway status", async () => {
  for (const key of ["instance", "guild", "member", "channel"] as const) {
    for (const status of [401, 429, 500, 502, 504]) {
      if (key !== "instance" && status === 401) continue;
      await assert.rejects(() => target({ status: { [key]: status } }), {
        statusCode: 503,
      }, `${key} ${status}`);
    }
  }
  await assert.rejects(
    () =>
      postingTarget(INSTANCE, "55", {
        botToken: "synthetic-bot-token",
        applicationId: "900",
        blocked: async () => false,
        fetcher: (async () => {
          throw new TypeError("offline");
        }) as typeof fetch,
      }),
    { statusCode: 503 },
  );
});

test("roles and channels are remembered briefly; the Activity and member are not", async () => {
  const world: World = {};
  const { fetcher, paths } = discord(world);
  const now = clock += 10_000_000;
  const ask = (at: number) =>
    postingTarget(INSTANCE, "55", {
      botToken: "synthetic-bot-token",
      applicationId: "900",
      blocked: async () => false,
      fetcher,
      now: at,
    });
  await ask(now);
  assert.equal(paths.length, 4);
  paths.length = 0;
  await ask(now + 5_000);
  assert.deepEqual(paths.sort(), [
    `/applications/900/activity-instances/${INSTANCE}`,
    "/guilds/100/members/55",
  ]);
  // Leaving the Activity counts at once, even while the rest is remembered.
  world.users = ["56"];
  await assert.rejects(() => ask(now + 6_000), { statusCode: 403 });
  world.users = ["55"];
  paths.length = 0;
  await ask(now + 31_000);
  assert.equal(paths.length, 4);
});

test("a boosted server lets one message carry more", async () => {
  const MIB = 1024 * 1024;
  assert.equal(uploadLimit(undefined), 10 * MIB);
  assert.equal(uploadLimit(0), 10 * MIB);
  assert.equal(uploadLimit(1), 10 * MIB);
  assert.equal(uploadLimit(2), 50 * MIB);
  assert.equal(uploadLimit(3), 100 * MIB);
  assert.equal(uploadLimit("3"), 10 * MIB);
  assert.equal((await target({ tier: 2 })).uploadBytes, 50 * MIB);
  assert.equal((await target({ tier: 3 })).uploadBytes, 100 * MIB);
});

test("a board file keeps its name, and anything else that is text does not pass for one", () => {
  const board = new TextEncoder().encode('{"format":"mpeg-v-board","version":1,"shapes":[]}');
  assert.deepEqual(describeFile(board, "Plans 1 of 2.mvboard"), {
    name: "Plans 1 of 2.mvboard",
    type: "application/json",
  });
  assert.equal(describeFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "x.mvboard")!.name, "x.png");
});

const place = { guildId: "100", channelId: "11" };
const file = {
  name: "clip.mp4",
  type: "video/mp4",
  bytes: new Uint8Array([1, 2, 3]),
};
test("the file is posted by the bot with the sender named and nobody pinged", async () => {
  let sent: { url: string; init: RequestInit } | undefined;
  const fetcher = (async (url: string, init: RequestInit) => {
    sent = { url, init };
    return Response.json({ id: "9001", channel_id: "11" });
  }) as typeof fetch;
  assert.deepEqual(await postFile("synthetic-bot-token", place, "55", file, fetcher), {
    id: "9001",
    link: "https://discord.com/channels/100/11/9001",
  });
  assert.equal(sent!.url, "https://discord.com/api/v10/channels/11/messages");
  assert.equal(sent!.init.method, "POST");
  assert.equal(
    new Headers(sent!.init.headers).get("Authorization"),
    "Bot synthetic-bot-token",
  );
  const form = sent!.init.body as FormData;
  assert.deepEqual(JSON.parse(form.get("payload_json") as string), {
    content: "-# Sent by <@55> with MPEG-V",
    allowed_mentions: { parse: [] },
    attachments: [{ id: 0, filename: "clip.mp4" }],
  });
  const attached = form.get("files[0]") as File;
  assert.equal(attached.name, "clip.mp4");
  assert.equal(attached.type, "video/mp4");
  assert.deepEqual(new Uint8Array(await attached.arrayBuffer()), file.bytes);
});

test("several files go into one message, in the order given", async () => {
  let form: FormData | undefined;
  const fetcher = (async (_url: string, init: RequestInit) => {
    form = init.body as FormData;
    return Response.json({ id: "9002", channel_id: "11" });
  }) as typeof fetch;
  const board = { name: "Plans.mvboard", type: "application/json", bytes: new Uint8Array([123, 125]) };
  await postFile("synthetic-bot-token", place, "55", [{ ...file, name: "Plans.png", type: "image/png" }, board], fetcher);
  assert.deepEqual(JSON.parse(form!.get("payload_json") as string).attachments, [
    { id: 0, filename: "Plans.png" },
    { id: 1, filename: "Plans.mvboard" },
  ]);
  assert.equal((form!.get("files[0]") as File).name, "Plans.png");
  const second = form!.get("files[1]") as File;
  assert.equal(second.name, "Plans.mvboard");
  assert.equal(second.type, "application/json");
  assert.deepEqual(new Uint8Array(await second.arrayBuffer()), board.bytes);
});

test("a refused post tells the bot's missing permission from other failures", async () => {
  const reply = (status: number, body?: unknown) =>
    (async () =>
      body === undefined
        ? new Response(null, { status })
        : Response.json(body, { status })) as typeof fetch;
  const post = (fetcher: typeof fetch) =>
    postFile("synthetic-bot-token", place, "55", file, fetcher);
  await assert.rejects(() => post(reply(403, { code: 50013 })), falls("bot_permission"));
  await assert.rejects(() => post(reply(413)), { statusCode: 413 });
  await assert.rejects(() => post(reply(400, { code: 50035 })), { statusCode: 422 });
  for (const status of [401, 404, 429, 500, 502, 504]) {
    await assert.rejects(() => post(reply(status)), { statusCode: 503 });
  }
  await assert.rejects(() => post(reply(200, { id: "not-an-id" })), { statusCode: 503 });
  await assert.rejects(
    () =>
      post((async () => {
        throw new TypeError("offline");
      }) as typeof fetch),
    { statusCode: 503 },
  );
});
