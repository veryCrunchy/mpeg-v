import { strict as assert } from "node:assert";
import { cachedStore } from "./cachedStore.ts";
import { fakeCmsStore } from "./cmsFake.ts";
import {
  addBlock,
  assertAllowed,
  patchPreference,
  resetPreference,
  resolveLook,
  type SettingsStore,
} from "./settingsStore.ts";
import { SqliteSettingsStore } from "./sqliteStore.ts";
import { recordDeviceToolsByDefault as usual } from "../web/utils/core/metrics.ts";

// The same behaviour is asked of every store the worker can be given.
const stores: Record<string, () => Promise<SettingsStore>> = {
  "SQLite": () => Promise.resolve(new SqliteSettingsStore(":memory:")),
  "CMS": async () => (await fakeCmsStore()).store,
  "cached CMS": async () => cachedStore((await fakeCmsStore()).store),
};
function each(
  name: string,
  work: (store: SettingsStore) => Promise<void>,
) {
  for (const [kind, open] of Object.entries(stores)) {
    Deno.test(`${kind} store: ${name}`, async () => {
      const store = await open();
      try {
        await work(store);
      } finally {
        store.close();
      }
    });
  }
}

each(
  "a look is replaced only from the revision it was read at",
  async (store) => {
    const nothing = { values: {}, revision: null };
    assert.deepEqual(await store.getPreference("user", "100"), nothing);
    const first = await store.putPreference("user", "100", {
      color: "#112233",
      fps: 24,
    }, null);
    assert.match(first.revision!, /^[a-f\d-]{36}$/);
    assert.deepEqual(first.values, { color: "#112233", fps: 24 });
    assert.deepEqual(await store.getPreference("user", "100"), first);

    // A second first save, and a save from an older revision, both lose.
    await assert.rejects(
      () => store.putPreference("user", "100", { fps: 30 }, null),
      { status: 409 },
    );
    const second = await store.putPreference(
      "user",
      "100",
      { fps: 30 },
      first.revision,
    );
    assert.notEqual(second.revision, first.revision);
    await assert.rejects(
      () => store.putPreference("user", "100", { fps: 15 }, first.revision),
      { status: 409 },
    );
    assert.deepEqual(await store.getPreference("user", "100"), second);

    // Accounts and servers with the same ID are separate owners.
    assert.deepEqual(await store.getPreference("guild", "100"), nothing);
    await store.putPreference("guild", "100", { color: "#abcdef" }, null);
    assert.equal(
      (await store.getPreference("user", "100")).values.color,
      undefined,
    );

    // Empty values remove the record, under the same revision rule.
    await assert.rejects(
      () => store.putPreference("user", "100", {}, first.revision),
      { status: 409 },
    );
    await assert.rejects(() => store.putPreference("guild", "100", {}, null), {
      status: 409,
    });
    assert.deepEqual(
      await store.putPreference("user", "100", {}, second.revision),
      nothing,
    );
    assert.deepEqual(await store.getPreference("user", "100"), nothing);
    assert.deepEqual(
      await store.putPreference("user", "100", {}, null),
      nothing,
    );
    const again = await store.putPreference("user", "100", { fps: 15 }, null);
    assert.notEqual(again.revision, second.revision);

    await assert.rejects(() => store.getPreference("role" as never, "100"), {
      status: 400,
    });
    await assert.rejects(() => store.putPreference("user", "abc", {}, null), {
      status: 400,
    });
    await assert.rejects(
      () =>
        store.putPreference(
          "user",
          "100",
          { fps: 99 } as never,
          again.revision,
        ),
      /fps/,
    );
    assert.deepEqual(await store.getPreference("user", "100"), again);
  },
);

each(
  "patches merge field by field and looks inherit in the documented order",
  async (store) => {
    await patchPreference(store, "guild", "200", {
      visualization: "bars",
      fps: 24,
      color: "#ABCDEF",
    }, null);
    const mine = await patchPreference(store, "user", "100", {
      color: "#112233",
    }, null);
    assert.equal((await resolveLook(store, "100", "200")).color, "#112233");
    assert.equal((await resolveLook(store, "101", "200")).color, "#abcdef");
    assert.equal(
      (await resolveLook(store, "100", "200", { color: "#ffffff" })).color,
      "#ffffff",
    );
    assert.equal((await resolveLook(store, "100")).fps, 15);
    assert.equal((await resolveLook(store, "100", "200")).fps, 24);

    await assert.rejects(
      () => patchPreference(store, "user", "100", { fps: 30 }, null),
      { status: 409, message: /changed elsewhere/ },
    );
    const changed = await patchPreference(store, "user", "100", {
      size: "wide",
    }, mine.revision);
    assert.deepEqual(changed.values, { color: "#112233", size: "wide" });
    await assert.rejects(
      () => patchPreference(store, "user", "100", { fps: 30 }, mine.revision),
      { status: 409 },
    );
    const inherited = await patchPreference(store, "user", "100", {
      color: null,
    }, changed.revision);
    assert.deepEqual(inherited.values, { size: "wide" });
    assert.equal((await resolveLook(store, "100", "200")).color, "#abcdef");

    assert.deepEqual(
      await resetPreference(store, "user", "100", inherited.revision),
      { values: {}, revision: null },
    );
    await assert.rejects(
      () => resetPreference(store, "guild", "200", mine.revision),
      { status: 409 },
    );
    await assert.rejects(
      () =>
        patchPreference(store, "user", "100", { unknown: true } as never, null),
      /Unknown/,
    );
    await assert.rejects(
      () => resolveLook(store, "100", "200", { fps: 99 } as never),
      /fps/,
    );
  },
);

each(
  "channel rules merge per channel, reset to inherit and stay bounded",
  async (store) => {
    assert.deepEqual(await store.getChannelRules("100"), {
      server: {},
      channels: {},
    });
    const saved = {
      server: { autoConvert: false },
      channels: { "5": { autoConvert: true }, "6": { autoConvert: false } },
    };
    assert.deepEqual(await store.patchChannelRules("100", saved), saved);
    await store.patchChannelRules("200", {
      channels: { "5": { autoConvert: false } },
    });
    assert.deepEqual(await store.getChannelRules("100"), saved);
    // Saving the same thing again changes nothing.
    assert.deepEqual(await store.patchChannelRules("100", saved), saved);

    // Another channel's edit leaves these alone.
    assert.deepEqual(
      (await store.patchChannelRules("100", {
        channels: { "7": { autoConvert: true } },
      }))
        .channels,
      { ...saved.channels, "7": { autoConvert: true } },
    );
    const reset = { server: {}, channels: { "5": { autoConvert: true } } };
    assert.deepEqual(
      await store.patchChannelRules("100", {
        server: { autoConvert: null },
        channels: {
          "6": { autoConvert: null },
          "7": { autoConvert: null },
          "8": { autoConvert: null },
        },
      }),
      reset,
    );
    assert.deepEqual(await store.getChannelRules("100"), reset);
    assert.deepEqual((await store.getChannelRules("200")).channels, {
      "5": { autoConvert: false },
    });
    assert.deepEqual(await store.patchChannelRules("100", {}), reset);

    await assert.rejects(
      () =>
        store.patchChannelRules("100", { server: { autoConvert: 1 } } as never),
      /on or off/,
    );
    await assert.rejects(() => store.getChannelRules("abc"), { status: 400 });
    await assert.rejects(() => store.patchChannelRules("0", {}), {
      status: 400,
    });

    for (let batch = 0; batch < 5; batch++) {
      await store.patchChannelRules("300", {
        channels: Object.fromEntries(
          Array.from({ length: 100 }, (_, index) => [
            String(1000 + batch * 100 + index),
            { autoConvert: false },
          ]),
        ),
      });
    }
    await assert.rejects(
      () =>
        store.patchChannelRules("300", {
          server: { autoConvert: false },
          channels: { "9999": { autoConvert: false } },
        }),
      { status: 409, message: /too many/ },
    );
    // A refused save writes nothing, not even the part that would have fitted.
    const full = await store.getChannelRules("300");
    assert.equal(Object.keys(full.channels).length, 500);
    assert.deepEqual(full.server, {});
  },
);

each(
  "blocks keep their first date, list newest first and stop the blocked",
  async (store) => {
    assert.equal(await store.getBlock("user", "55"), undefined);
    assert.deepEqual(await store.listBlocks(), []);
    const block = {
      scope: "user",
      id: "55",
      reason: "spam",
      createdAt: 1_700_000_000_000,
    };
    assert.deepEqual(
      await store.putBlock("user", "55", "spam", block.createdAt),
      block,
    );
    await store.putBlock("guild", "77", "abuse", 1_700_000_100_000);
    assert.deepEqual(
      await store.putBlock("user", "55", "spam, again", 1_800_000_000_000),
      { ...block, reason: "spam, again" },
    );
    assert.deepEqual(await store.getBlock("user", "55"), {
      ...block,
      reason: "spam, again",
    });
    assert.equal(await store.getBlock("guild", "55"), undefined);
    assert.deepEqual((await store.listBlocks()).map((item) => item.id), [
      "77",
      "55",
    ]);

    await assert.rejects(() => assertAllowed({ userId: "55" }, () => store), {
      status: 403,
      message: /account/,
    });
    await assert.rejects(
      () => assertAllowed({ userId: "56", guildId: "77" }, () => store),
      { status: 403, message: /server/ },
    );
    await assert.rejects(
      () => assertAllowed({ userId: "55", guildId: "77" }, () => store),
      { status: 403, message: /account/ },
    );
    await assertAllowed({ userId: "56", guildId: "78" }, () => store);
    await assertAllowed(undefined, () => {
      throw new Error("storage must not open without an actor");
    });

    assert.equal(await store.removeBlock("user", "55"), true);
    assert.equal(await store.removeBlock("user", "55"), false);
    assert.equal(await store.getBlock("user", "55"), undefined);
    await assertAllowed({ userId: "55" }, () => store);

    // Reasons are trimmed and bounded before they reach the store.
    assert.equal(
      (await addBlock(store, "user", "58", `  ${"x".repeat(600)} `, 5)).reason
        .length,
      500,
    );
    assert.equal((await addBlock(store, "user", "59", 42)).reason, "");
    assert.ok(
      (await store.getBlock("user", "59"))!.createdAt > 1_700_000_000_000,
    );
    await assert.rejects(() => store.putBlock("user", "abc", "", 0), {
      status: 400,
      message: /user or server ID/,
    });
    await assert.rejects(() => store.removeBlock("role" as never, "55"), {
      status: 400,
    });
  },
);

each("stats are private until shared, per account or server", async (store) => {
  assert.deepEqual(await store.getStatsOptions("user", "100"), {
    public: false,
    deviceTools: usual,
  });
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { public: true }),
    { public: true, deviceTools: usual },
  );
  assert.deepEqual(await store.getStatsOptions("user", "100"), {
    public: true,
    deviceTools: usual,
  });
  assert.deepEqual(await store.getStatsOptions("guild", "100"), {
    public: false,
    deviceTools: false,
  });
  assert.deepEqual(await store.patchStatsOptions("user", "100", {}), {
    public: true,
    deviceTools: usual,
  });
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { public: true }),
    { public: true, deviceTools: usual },
  );
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { public: false }),
    { public: false, deviceTools: usual },
  );
  assert.deepEqual(await store.getStatsOptions("user", "100"), {
    public: false,
    deviceTools: usual,
  });
  await assert.rejects(() => store.getStatsOptions("user", "abc"), {
    status: 400,
    message: /stats owner/,
  });
  await assert.rejects(
    () => store.patchStatsOptions("role" as never, "100", { public: true }),
    { status: 400 },
  );
});

each("counting tools on the device is each account's own choice, apart from sharing", async (store) => {
  // Someone who never chose follows the default.
  assert.equal((await store.getStatsOptions("user", "100")).deviceTools, usual);
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { deviceTools: false }),
    { public: false, deviceTools: false },
  );
  assert.deepEqual(await store.getStatsOptions("user", "100"), {
    public: false,
    deviceTools: false,
  });
  // Sharing the totals does not touch it, and it does not touch sharing.
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { public: true }),
    { public: true, deviceTools: false },
  );
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { deviceTools: true }),
    { public: true, deviceTools: true },
  );
  assert.deepEqual(
    await store.patchStatsOptions("user", "100", { public: false }),
    { public: false, deviceTools: true },
  );
  // Nobody else's choice moved, and a server has none.
  assert.equal((await store.getStatsOptions("user", "101")).deviceTools, usual);
  assert.deepEqual(
    await store.patchStatsOptions("guild", "100", { deviceTools: true }),
    { public: false, deviceTools: false },
  );
  assert.deepEqual(await store.getStatsOptions("guild", "100"), {
    public: false,
    deviceTools: false,
  });
});
