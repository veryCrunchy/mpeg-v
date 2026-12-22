import { strict as assert } from "node:assert";
import { COMPONENTS_V2, EPHEMERAL, fake, withWorker } from "./helpers.ts";
const { default: Settings, runSettings } = await import(
  "../commands/slash/settings.ts"
);
const { buttonRoutes, dispatch, modalRoutes, selectRoutes } = await import(
  "../utils/routes.ts"
);
const { customIds, plainText } = await import("../utils/ui.ts");

const press = (customId: string, init: Parameters<typeof fake>[0] = {}) => {
  const made = fake({ customId, ...init });
  return { ...made, run: () => dispatch(buttonRoutes, made.ctx as never) };
};
const pick = (
  customId: string,
  value: string,
  init: Parameters<typeof fake>[0] = {},
) => {
  const made = fake({ customId, values: [value], ...init });
  return { ...made, run: () => dispatch(selectRoutes, made.ctx as never) };
};

Deno.test("settings subcommands open the panel, for server and user installs", () => {
  const command = new Settings().toJSON();
  assert.deepEqual(command.integration_types, [0, 1]);
  assert.deepEqual(command.contexts, [0, 1, 2]);
  assert.deepEqual(command.options.map((option) => option.name), [
    "look",
    "server",
    "auto-convert",
  ]);
  for (const option of command.options) {
    assert.ok(option.description.length <= 100);
    // Nothing to type: every choice is made on the panel.
    assert.equal(("options" in option ? option.options ?? [] : []).length, 0);
  }
});

Deno.test("the settings panel is private, saves from its menus and inherits after a reset", async () => {
  await withWorker(async ({ database, calls }) => {
    const opened = fake();
    await runSettings(opened.ctx);
    assert.deepEqual(opened.log.deferred, [true]);
    const panel = opened.log.last;
    // The reply was deferred as private; the edit only carries the layout flag.
    assert.equal(panel.flags, COMPONENTS_V2);
    assert.deepEqual(panel.allowed_mentions.parse, []);
    assert.match(plainText(panel), /Your waveform look/);
    assert.match(plainText(panel), /Colour: Orange #ff893a \(built-in default\)/);
    for (const key of ["visualization", "color", "background", "size", "fps"]) {
      assert.ok(customIds(panel).includes(`mv:set:pick:user:${key}`));
    }

    // Server defaults need Manage Server, on the panel as well as on the worker.
    const denied = pick("mv:set:pick:guild:color", "#ef4444");
    await denied.run();
    assert.equal(denied.log.updates, 1);
    assert.match(plainText(denied.log.last), /Not saved\..*Manage Server/);
    assert.equal(database.get("guild", "200").values.color, undefined);
    assert.ok(calls.every((call) => !call.startsWith("PATCH")));

    await pick("mv:set:pick:guild:color", "#3b82f6", { permissions: 32n })
      .run();
    await pick("mv:set:pick:guild:visualization", "bars", { permissions: 8n })
      .run();
    assert.equal(database.get("guild", "200").values.color, "#3b82f6");
    assert.equal(database.get("guild", "200").values.visualization, "bars");

    const mine = pick("mv:set:pick:user:fps", "30");
    await mine.run();
    assert.equal(database.resolve("100", "200").fps, 30);
    assert.match(plainText(mine.log.last), /Saved\./);
    assert.match(plainText(mine.log.last), /Frame rate: 30 fps\n/);
    // What was not chosen follows the server and says so.
    assert.match(
      plainText(mine.log.last),
      /Colour: Blue #3b82f6 \(server default\)/,
    );
    assert.equal(mine.log.last.flags, COMPONENTS_V2);

    await pick("mv:set:pick:user:fps", "inherit").run();
    assert.equal(database.get("user", "100").values.fps, undefined);

    // Reset asks first, then clears.
    await pick("mv:set:pick:user:size", "wide").run();
    const ask = press("mv:set:reset:user:ask");
    await ask.run();
    assert.equal(database.get("user", "100").values.size, "wide");
    assert.ok(customIds(ask.log.last).includes("mv:set:reset:user:yes"));
    assert.match(plainText(ask.log.last), /Confirm: clear 1 saved choice/);
    await press("mv:set:reset:user:yes").run();
    assert.deepEqual(database.get("user", "100").values, {});
    assert.equal(database.resolve("100", "200").color, "#3b82f6");

    // Server tabs do not exist in a direct message, and nothing is requested for them.
    const dm = fake({ guildId: null });
    await runSettings(dm.ctx);
    assert.ok(!customIds(dm.log.last).includes("mv:set:tab:guild"));
    const before = calls.length;
    const wrong = press("mv:set:tab:guild", { guildId: null });
    await wrong.run();
    assert.equal(calls.length, before);
    assert.match(plainText(wrong.log.last), /inside a server/);
  });
});

Deno.test("a custom colour opens a modal first and saves the picked or typed colour", async () => {
  await withWorker(async ({ database, calls }) => {
    const shown = fake();
    await runSettings(shown.ctx);
    const before = calls.length;
    const custom = pick("mv:set:pick:user:color", "custom", {
      message: { components: shown.log.last.components },
    });
    await custom.run();
    // Nothing may be awaited before a modal, so no request is made.
    assert.equal(calls.length, before);
    assert.equal(custom.log.updates, 0);
    const modal = custom.log.modals[0]!;
    assert.equal(modal.custom_id, "mv:set:hex:user:color");
    assert.ok(modal.components.length <= 5);
    assert.match(JSON.stringify(modal), /#ff893a|16746810/);

    const submit = (fields: Record<string, unknown>, id = modal.custom_id) => {
      const made = fake({ customId: id, fields });
      return {
        ...made,
        run: () => dispatch(modalRoutes, made.ctx as never),
      };
    };
    await submit({ picker: 0x123456, hex: "" }).run();
    assert.equal(database.get("user", "100").values.color, "#123456");
    await submit({ picker: 0x123456, hex: "ABCDEF" }).run();
    assert.equal(database.get("user", "100").values.color, "#abcdef");
    const bad = submit({ hex: "not a colour" });
    await bad.run();
    assert.match(plainText(bad.log.last), /Not saved\./);
    assert.equal(database.get("user", "100").values.color, "#abcdef");
    const refused = submit({ hex: "#000000" }, "mv:set:hex:guild:background");
    await refused.run();
    assert.match(plainText(refused.log.last), /Manage Server/);
    assert.equal(database.get("guild", "200").values.background, undefined);
  });
});

Deno.test("a save that races another edit is reported and does not overwrite it", async () => {
  await withWorker(async ({ database }) => {
    const inner = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (init?.method === "PATCH") {
        database.patch("user", "100", { color: "#123456" }, null);
      }
      return inner(url, init);
    };
    try {
      const late = pick("mv:set:pick:user:color", "#ffffff");
      await late.run();
      assert.match(plainText(late.log.last), /changed elsewhere/);
      assert.equal(database.get("user", "100").values.color, "#123456");
    } finally {
      globalThis.fetch = inner;
    }
  });
});

Deno.test("controls from an older version still get an answer", async () => {
  for (const customId of ["mv:gone", "mv:set:pick:user:nothing", "other:id"]) {
    const made = fake({ customId, values: ["x"] });
    await dispatch(selectRoutes, made.ctx as never);
    assert.match(plainText(made.log.replies[0]), /out of date/);
    assert.ok(made.log.replies[0].flags & EPHEMERAL);
  }
});
