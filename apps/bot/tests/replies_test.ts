import { strict as assert } from "node:assert";
import { AttachmentBuilder } from "seyfert";
import { COMPONENTS_V2, EPHEMERAL, withEnv } from "./helpers.ts";
const ui = await import("../utils/ui.ts");
const { cid, ownId, parseCid } = await import("../utils/customId.ts");
const results = await import("../utils/results.ts");
const panels = await import("../utils/panels.ts");
const modals = await import("../utils/modals.ts");
const menus = await import("../utils/menus.ts");
const { toolboxReply } = await import("../utils/activity.ts");
const { errorReply } = await import("../utils/error.ts");
const { BlockedError } = await import("../utils/generateVideo.ts");
const { colorSuggestions } = await import("../utils/preferences.ts");
const { RecentSources } = await import("../utils/sources.ts");
const { defaultAudioVideo } = await import(
  "../../web/utils/core/audioVideo.ts"
);
const { customIds, componentCount, plainText } = ui;

const file = (filename: string) =>
  new AttachmentBuilder({ filename, type: "buffer", resolvable: new Uint8Array(1) });
/** Limits Discord enforces on every message built from components. */
function assertSendable(body: { components: unknown[]; flags: number }) {
  assert.ok(body.flags & COMPONENTS_V2);
  assert.ok(componentCount(body.components) <= 40);
  assert.ok(plainText(body).length <= 4000);
  for (const id of customIds(body)) {
    assert.ok(id.length <= 100);
    assert.match(id, ownId);
  }
  assert.equal(new Set(customIds(body)).size, customIds(body).length);
  assert.ok(!("content" in body) && !("embeds" in body));
}
const both = (work: (latest: boolean) => void) =>
  withEnv({ DISCORD_LATEST_COMPONENTS: "false" }, () => work(false)).then(() =>
    withEnv({ DISCORD_LATEST_COMPONENTS: undefined }, () => work(true))
  );

Deno.test("reply helpers never ping, escape outside text and keep visibility off edits", () => {
  const body = ui.notice("Hello", { title: "Title", hint: "Small print" });
  assert.equal(body.flags, COMPONENTS_V2 | EPHEMERAL);
  assert.deepEqual(body.allowed_mentions, { parse: [] });
  assert.equal(body.files, undefined);
  assert.equal(plainText(body), "### Title\nHello\n-# Small print");
  assert.equal(ui.edited(body).flags, COMPONENTS_V2);
  assert.equal(ui.notice("x", { ephemeral: false }).flags, COMPONENTS_V2);
  assert.equal(
    ui.plain("@everyone <@1> **bold** [x](y)\n`code`"),
    "\\@everyone \\<\\@1\\> \\*\\*bold\\*\\* \\[x\\]\\(y\\) \\`code\\`",
  );
  assert.equal(ui.plain("a".repeat(200)).length, 120);
  // Names Discord would rename are rewritten so attachment:// still finds them.
  assert.equal(ui.uploadName("my song (final).mp3"), "my_song_final_.mp3");
  assert.equal(ui.uploadName("../../etc/passwd"), "etc_passwd");
  assert.equal(ui.uploadName("日本語.png"), "result.png");
  assert.equal(ui.uploadName("résumé.pdf"), "resume.pdf");
  assert.equal(ui.uploadName(".env"), "result.env");
  assert.ok(ui.uploadName(`${"a".repeat(300)}.tar.gz`).length <= 80);
  assert.equal(ui.accentOf("#ff893a"), 0xff893a);
  assert.equal(ui.accentOf("red"), ui.ACCENT.brand);
  assert.equal(
    ui.failureText(new Error("fetch failed: http://10.0.0.1:3000"), "Try later."),
    "Try later.",
  );
  assert.equal(ui.failureText(new Error("Pick one file."), "x"), "Pick one file.");
  assert.throws(() => ui.button("x", "a".repeat(101)));
});

Deno.test("custom ids carry their arguments and stay within Discord's limit", () => {
  const id = cid("restyle", "1".repeat(20), "2".repeat(20), "3".repeat(20), "4".repeat(20));
  assert.ok(id.length <= 100);
  assert.deepEqual(parseCid(id), {
    route: "restyle",
    args: ["1".repeat(20), "2".repeat(20), "3".repeat(20), "4".repeat(20)],
  });
  assert.equal(parseCid("other:thing"), undefined);
  assert.equal(parseCid("mv"), undefined);
  assert.throws(() => cid("x", "a".repeat(100)), /too long/);
});

Deno.test("a video result shows the video, says how it looks and can be read back", async () => {
  const look = { ...defaultAudioVideo, visualization: "bars" as const, color: "#3b82f6", fps: 24 as const };
  assert.deepEqual(results.parseLook(results.describeLook(look)), look);
  assert.equal(results.parseLook("no look here"), undefined);
  assert.equal(results.parseLook("bars · red on blue · wide · 30 fps · 128 kbps"), undefined);
  assert.deepEqual(
    results.lookFromHeader(JSON.stringify({ color: "#000000" })),
    { ...defaultAudioVideo, color: "#000000" },
  );
  assert.equal(results.lookFromHeader("{broken"), undefined);
  assert.equal(results.lookFromHeader(null), undefined);
  assert.deepEqual(results.sourceFromArgs(["0", "0", "55"]), {
    attachmentId: "55",
    channelId: undefined,
    messageId: undefined,
  });
  assert.equal(results.sourceFromArgs(["1", "2", "x"]), undefined);

  await withEnv({ DISCORD_ACTIVITY_ENABLED: "true" }, () =>
    both((latest) => {
      const body = results.videoResult({
        name: "my *song*.mp3",
        filename: "55.mp4",
        file: file("55.mp4"),
        ownerId: "100",
        source: { attachmentId: "55", channelId: "300", messageId: "400" },
        ephemeral: false,
        look,
        milliseconds: 1500,
        jumpUrl: "https://discord.com/channels/200/300/400",
      });
      assertSendable(body);
      assert.equal(body.flags, COMPONENTS_V2);
      assert.equal(body.files?.length, 1);
      const json = JSON.stringify(body.components);
      assert.match(json, /"url":"attachment:\/\/55\.mp4"/);
      assert.match(json, /"accent_color":3900150/);
      const text = plainText(body);
      assert.match(text, /\*\*my \\\*song\\\*\.mp3\*\* · \[original message\]/);
      assert.ok(text.includes(`-# ${results.describeLook(look)} · 1.5 s`));
      assert.match(text, /bars · #3b82f6 on #101313 · \w+ · 24 fps · 128 kbps/);
      // The look in the message is what "Change look" starts from.
      assert.deepEqual(results.parseLook(text), look);
      assert.deepEqual(customIds(body), [
        "mv:restyle:100:300:400:55",
        "mv:open",
        "mv:savelook:100",
        "mv:del:100",
      ]);
      // Less common actions fold into an overflow menu where clients have one.
      assert.equal(/"type":25/.test(json), latest);
      assert.match(text, /Save look as my default\nDelete$/);
    }));
  await withEnv({ DISCORD_ACTIVITY_ENABLED: "false" }, () => {
    const body = results.videoResult({
      name: "a.mp3",
      filename: "1.mp4",
      file: file("1.mp4"),
      ownerId: "100",
      source: { attachmentId: "1" },
      ephemeral: true,
    });
    assertSendable(body);
    assert.ok(body.flags & EPHEMERAL);
    assert.deepEqual(customIds(body), ["mv:restyle:100:0:0:1", "mv:del:100"]);
    assert.match(plainText(body), /Change look\nDismiss$/);
  });
});

Deno.test("file results play media in place and attach everything else", () => {
  const image = results.fileResult({
    filename: "photo.webp",
    size: 2048,
    file: file("photo.webp"),
    ownerId: "100",
    ephemeral: true,
    detail: "Image to webp",
  });
  assertSendable(image);
  assert.match(JSON.stringify(image.components), /"type":12/);
  assert.match(plainText(image), /-# Image to webp · 2\.0 KiB/);
  const archive = results.fileResult({
    filename: "files.zip",
    size: 10,
    file: file("files.zip"),
    ownerId: "100",
    ephemeral: false,
  });
  assertSendable(archive);
  assert.match(JSON.stringify(archive.components), /"type":13,"file":\{"url":"attachment:\/\/files\.zip"/);
  const report = results.textResult("Checksums", "abc ```evil``` def", "100", true);
  assertSendable(report);
  assert.equal(plainText(report).match(/```/g)?.length, 2);
  assert.deepEqual(customIds(results.progress("Working…", "100", true)), [
    "mv:cancel:100",
  ]);
});

Deno.test("settings panels fit Discord's limits and lock what the viewer cannot change", async () => {
  const look = panels.lookPanel({
    scope: "guild",
    personal: {},
    server: { color: "#a855f7" },
    canManage: false,
    guildId: "200",
  });
  assertSendable(look);
  assert.ok(look.flags & EPHEMERAL);
  const selects: { disabled: boolean; options: unknown[]; placeholder: string }[] = [];
  JSON.stringify(look.components, (_key, value) => {
    if (value?.type === 3) selects.push(value);
    return value;
  });
  assert.equal(selects.length, 6);
  for (const select of selects) {
    assert.equal(select.disabled, true);
    assert.ok(select.options.length <= 25 && select.placeholder.length <= 150);
  }
  assert.match(plainText(look), /Colour: Purple #a855f7\n/);
  assert.match(JSON.stringify(look.components), /"accent_color":11032055/);
  // Without a server there is nothing to inherit from but the built-in look.
  const dm = panels.lookPanel({ scope: "user", personal: { fps: 30 }, canManage: false });
  assertSendable(dm);
  assert.deepEqual(customIds(dm).filter((id) => id.includes(":tab:")), [
    "mv:set:tab:user",
    "mv:set:tab:stats",
  ]);
  assert.equal(panels.lookValue("fps", "24"), 24);
  assert.equal(panels.lookValue("color", "inherit"), null);
  assert.equal(panels.showValue("size", "wide"), "Wide 960×360");
  for (const key of panels.lookKeys) {
    assert.ok(panels.lookChoices(key).length >= 3);
  }

  const channels = Object.fromEntries(
    Array.from({ length: 30 }, (_, index) => [String(1000 + index), { autoConvert: index % 2 === 0 }]),
  );
  const auto = panels.autoPanel({
    settings: { server: {}, channels },
    channelId: "1001",
    canManage: true,
    guildId: "200",
  });
  assertSendable(auto);
  assert.match(plainText(auto), /and 10 more/);
  assert.match(plainText(auto), /\*\*Channel\*\* <#1001>\nOff/);
  const stats = panels.statsOptionsPanel({
    personal: { public: false, deviceTools: false },
    server: { public: true, deviceTools: false },
    canManage: false,
    inGuild: true,
  });
  assertSendable(stats);
  assert.match(JSON.stringify(stats.components), /"custom_id":"mv:stats:opt:guild:public:0","disabled":true/);

  await both((latest) => {
    const help = toolboxReply(true);
    assertSendable(help);
    assert.equal(/"type":24/.test(JSON.stringify(help.components)), latest);
    assert.match(plainText(help), /Open in MPEG-V/);
    assert.ok(customIds(help).includes("mv:launch"));
  });
});

Deno.test("modals use the newest inputs where enabled and read every kind of answer", async () => {
  await both((latest) => {
    const colour = modals.colorModal("guild", "background", "#0b1b3a");
    assert.equal(colour.custom_id, "mv:set:hex:guild:background");
    assert.ok(colour.title.length <= 45);
    assert.equal(colour.components.length, latest ? 2 : 1);
    assert.equal(/"type":28/.test(JSON.stringify(colour)), latest);
    const restyle = modals.restyleModal(["300", "400", "55"], {
      ...defaultAudioVideo,
      size: "wide",
    });
    assert.equal(restyle.custom_id, "mv:restyle:300:400:55");
    assert.equal(restyle.components.length, 5);
    assert.ok(restyle.title.length <= 45);
    assert.match(JSON.stringify(restyle), /"value":"wide","default":true/);
    for (const item of restyle.components) assert.equal(item.type, 18);
  });
  const values = modals.modalValues([
    { component: { customId: "visualization", value: "dots" } },
    { component: { customId: "color", value: 0x00ff00 } },
    { component: { customId: "background", value: "000000" } },
    { component: { customId: "size", values: ["compact"] } },
    { component: { customId: "fps", values: ["15"] } },
    {},
  ]);
  assert.deepEqual(modals.submittedLook(values), {
    visualization: "dots",
    color: "#00ff00",
    background: "#000000",
    size: "compact",
    fps: 15,
  });
  assert.deepEqual(modals.submittedLook({}), {});
  assert.throws(() => modals.submittedLook({ fps: ["60"] }));
  assert.throws(() => modals.submittedLook({ color: "nope" }));
  assert.equal(modals.submittedHex({ picker: 255, hex: "" }, "color"), "#0000ff");
  assert.equal(modals.submittedHex({ picker: null, hex: " #FFffFF " }, "color"), "#ffffff");
  assert.throws(() => modals.submittedHex({ picker: null }, "color"), /Pick a colour/);
  assert.equal(modals.submittedColor(0x1000000), undefined);
});

Deno.test("message menu replies list each file and nothing they were not given", () => {
  assert.ok(menus.convertible("clip.MOV") && menus.convertible("a.opus"));
  assert.ok(!menus.convertible("notes.txt"));
  const files = Array.from({ length: 6 }, (_, index) => ({
    id: String(50 + index),
    filename: `take ${index}.wav`,
    size: 1024,
  }));
  const prompt = menus.convertPrompt(files, "300", "400");
  assertSendable(prompt);
  assert.ok(prompt.flags & EPHEMERAL);
  assert.deepEqual(customIds(prompt), [
    "mv:conv:300:400:50",
    "mv:conv:300:400:51",
    "mv:conv:300:400:52",
    "mv:conv:300:400:53",
    "mv:close",
  ]);
  assert.match(plainText(prompt), /first 4 of 6 files/);
  const info = menus.infoReply(
    [
      { id: "1", filename: "a`b.png", size: 2048, contentType: "image/png", width: 10, height: 20 },
      { id: "2", filename: "voice.ogg", size: 5, durationSecs: 2.25 },
    ],
    `SHA-256\n\n${"a".repeat(64)}  a_b.png\n${"b".repeat(64)}  voice.ogg\n`,
    "100",
  );
  assertSendable(info);
  const text = plainText(info);
  assert.match(text, /Size {5}2\.0 KiB \(2,048 bytes\)\nType {5}image\/png\nPixels {3}10 × 20\nSHA-256 {2}a{64}\n/);
  assert.match(text, /Length {3}2\.3 s\nSHA-256 {2}b{64}/);
});

Deno.test("error cards point to help, or to a review and the terms for blocked accounts", async () => {
  await withEnv({ WEB_PUBLIC_URL: "https://example.com" }, () => {
    const failed = errorReply(new Error("Failed to generate video", { cause: "Bad Gateway" }));
    assertSendable(failed);
    assert.ok(failed.flags & EPHEMERAL);
    assert.equal(plainText(failed), "### Failed to generate video\nBad Gateway\nGet help");
    const blocked = errorReply(new BlockedError());
    assert.match(JSON.stringify(blocked.components), /https:\/\/example\.com\/terms/);
    assert.doesNotMatch(plainText(blocked), /Get help/);
    // A blocked account or server is told where to ask for a review.
    assert.match(plainText(blocked), /ask for a review in the support server/);
    assert.match(plainText(blocked), /Ask for a review\nTerms of service$/);
    assertSendable(blocked);
    assert.match(plainText(errorReply("boom", 1700000000)), /removed <t:1700000000:R>/);
  });
});

Deno.test("colour suggestions match presets by name or code and accept a typed code", () => {
  const { colorPresets } = panels;
  assert.equal(colorSuggestions("", colorPresets).length, colorPresets.length);
  assert.deepEqual(colorSuggestions("pur", colorPresets), [
    { name: "Purple #a855f7", value: "#a855f7" },
  ]);
  assert.deepEqual(colorSuggestions("ABCDEF", colorPresets), [
    { name: "Custom #abcdef", value: "#abcdef" },
  ]);
  assert.deepEqual(colorSuggestions("#ff893a", colorPresets), [
    { name: "Orange #ff893a", value: "#ff893a" },
  ]);
  assert.deepEqual(colorSuggestions("zzz", colorPresets), []);
});

Deno.test("recent sources expire and stay bounded", () => {
  const sources = new RecentSources(1000, 2);
  const item = (id: string) => ({ id, url: `https://cdn.discordapp.com/attachments/1/${id}/a.mp3`, filename: "a.mp3" });
  sources.remember(item("1"), 0);
  sources.remember(item("2"), 10);
  assert.equal(sources.recall("1", 500)?.id, "1");
  sources.remember(item("3"), 20);
  assert.equal(sources.size, 2);
  assert.equal(sources.recall("1", 30), undefined);
  assert.equal(sources.recall("3", 1019)?.id, "3");
  assert.equal(sources.recall("3", 1020), undefined);
  assert.equal(sources.size, 1);
});
