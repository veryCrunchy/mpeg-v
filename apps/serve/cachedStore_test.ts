import { strict as assert } from "node:assert";
import { cachedStore } from "./cachedStore.ts";
import { fakeCmsStore } from "./cmsFake.ts";
import { cmsCollections } from "./cmsStore.ts";
import { assertAllowed, resolveLook } from "./settingsStore.ts";
import { recordDeviceToolsByDefault as usual } from "../web/utils/core/metrics.ts";

const { preferences, channels, blocks } = cmsCollections;
/** A cached CMS store on a clock the test moves. */
async function cached(options: { limit?: number } = {}) {
  const { cms, store: inner } = await fakeCmsStore();
  const clock = { now: 1_000_000 };
  const store = cachedStore(inner, {
    ttl: 30_000,
    retry: 10_000,
    now: () => clock.now,
    ...options,
  });
  const reads = () =>
    cms.requests.filter((request) => request.method === "GET").length;
  return { cms, store, clock, reads };
}
async function quietly<T>(work: () => Promise<T>): Promise<string[]> {
  const original = console.error, lines: string[] = [];
  console.error = (...parts: unknown[]) => lines.push(parts.join(" "));
  try {
    await work();
    return lines;
  } finally {
    console.error = original;
  }
}

Deno.test("reads are reused for a short while, including that nothing is saved", async () => {
  const { cms, store, clock, reads } = await cached();
  const rules = { server: {}, channels: { "5": { autoConvert: false } } };
  cms.rows(channels.name).push({
    id: "200:5",
    guild_id: "200",
    channel_id: "5",
    settings: '{"autoConvert":false}',
    revision: "one",
    date_updated: new Date().toISOString(),
  });
  // Every posted audio file asks for these; only the first asks the CMS.
  for (let message = 0; message < 50; message++) {
    assert.deepEqual(await store.getChannelRules("200"), rules);
    assert.equal(await store.getBlock("user", "100"), undefined);
    assert.equal(await store.getBlock("guild", "200"), undefined);
    assert.deepEqual(await store.getPreference("user", "100"), {
      values: {},
      revision: null,
    });
    assert.deepEqual(await store.getStatsOptions("guild", "200"), {
      public: false,
      deviceTools: false,
    });
  }
  // One read each, and one more to see whether the stats table has its newest field.
  assert.equal(reads(), 6);

  // Callers get their own copy.
  (await store.getChannelRules("200")).channels["5"]!.autoConvert = true;
  assert.deepEqual(await store.getChannelRules("200"), rules);

  // A change made in the CMS itself is picked up once the time is over.
  Object.assign(cms.rows(channels.name)[0]!, {
    settings: '{"autoConvert":true}',
  });
  clock.now += 29_999;
  assert.deepEqual(await store.getChannelRules("200"), rules);
  clock.now += 1;
  assert.deepEqual((await store.getChannelRules("200")).channels, {
    "5": { autoConvert: true },
  });
  assert.equal(reads(), 7);

  // Simultaneous first reads share one request.
  const before = reads();
  await Promise.all([
    store.getChannelRules("300"),
    store.getChannelRules("300"),
    store.getChannelRules("300"),
  ]);
  assert.equal(reads(), before + 1);

  // The operator's list is always current.
  await store.listBlocks();
  await store.listBlocks();
  assert.equal(reads(), before + 3);
});

Deno.test("a save through the worker shows at once and a lost race reloads", async () => {
  const { cms, store, reads } = await cached();
  assert.equal((await store.getPreference("user", "100")).revision, null);
  await store.getChannelRules("200");
  assert.equal(await store.getBlock("user", "55"), undefined);
  await store.getStatsOptions("user", "100");
  const before = reads();

  const saved = await store.putPreference("user", "100", { fps: 24 }, null);
  assert.deepEqual(await store.getPreference("user", "100"), saved);
  await store.patchChannelRules("200", { server: { autoConvert: false } });
  assert.deepEqual((await store.getChannelRules("200")).server, {
    autoConvert: false,
  });
  await store.putBlock("user", "55", "spam", 1_700_000_000_000);
  await assert.rejects(() => assertAllowed({ userId: "55" }, () => store), {
    status: 403,
  });
  assert.equal(await store.removeBlock("user", "55"), true);
  await assertAllowed({ userId: "55" }, () => store);
  await store.patchStatsOptions("user", "100", { public: true });
  assert.deepEqual(await store.getStatsOptions("user", "100"), {
    public: true,
    deviceTools: usual,
  });
  // None of those reads went to the CMS; the saves did their own lookups.
  const lookups = reads() - before;
  await store.getPreference("user", "100");
  await store.getChannelRules("200");
  await store.getBlock("user", "55");
  await store.getStatsOptions("user", "100");
  assert.equal(reads() - before, lookups);

  // Another writer changes the look. The stale revision is refused, and the
  // reload that follows is fresh instead of repeating the stale answer.
  Object.assign(cms.rows(preferences.name)[0]!, {
    settings: '{"fps":15}',
    revision: "theirs",
  });
  assert.equal(
    (await store.getPreference("user", "100")).revision,
    saved.revision,
  );
  await assert.rejects(
    () => store.putPreference("user", "100", { fps: 30 }, saved.revision),
    { status: 409 },
  );
  assert.deepEqual(await store.getPreference("user", "100"), {
    values: { fps: 15 },
    revision: "theirs",
  });
  const fixed = await store.putPreference("user", "100", { fps: 30 }, "theirs");
  assert.deepEqual(await store.getPreference("user", "100"), fixed);
});

Deno.test("while the CMS is down the last known settings keep conversions going, and saves fail loudly", async () => {
  const { cms, store, clock, reads } = await cached();
  await store.putPreference("guild", "200", { color: "#abcdef" }, null);
  await store.patchChannelRules("200", {
    channels: { "5": { autoConvert: false } },
  });
  await store.putBlock("user", "55", "spam", 1_700_000_000_000);
  // What a conversion needs: nobody blocked, the look, the channel rules.
  const convert = async (userId = "100") => {
    await assertAllowed({ userId, guildId: "200" }, () => store);
    return {
      color: (await resolveLook(store, userId, "200")).color,
      rules: await store.getChannelRules("200"),
    };
  };
  const working = await convert();
  assert.equal(working.color, "#abcdef");

  cms.failure = "offline";
  clock.now += 60_000;
  const lines = await quietly(async () => {
    // Long after the answers went stale, the same conversion still runs.
    assert.deepEqual(await convert(), working);
    // And a block that was known stays in force.
    await assert.rejects(() => assertAllowed({ userId: "55" }, () => store), {
      status: 403,
    });
    // The CMS is not asked again for every message while it is down.
    const asked = reads();
    for (let message = 0; message < 20; message++) await convert();
    assert.equal(reads(), asked);
    // After a pause each of the five answers is tried once more.
    clock.now += 10_000;
    await convert();
    assert.equal(reads(), asked + 5);

    // Someone never seen before cannot be checked, so their job is refused.
    await assert.rejects(() => convert("101"), { status: 503 });

    // Saves are never answered from memory.
    const look = await store.getPreference("guild", "200");
    await assert.rejects(
      () => store.putPreference("guild", "200", { fps: 30 }, look.revision),
      { status: 503 },
    );
    await assert.rejects(
      () => store.patchChannelRules("200", { server: { autoConvert: false } }),
      { status: 503 },
    );
    await assert.rejects(() => store.putBlock("guild", "200", "abuse", 1), {
      status: 503,
    });
    await assert.rejects(() => store.removeBlock("user", "55"), {
      status: 503,
    });
    await assert.rejects(
      () => store.patchStatsOptions("guild", "200", { public: true }),
      { status: 503 },
    );
    await assert.rejects(() => store.listBlocks(), { status: 503 });
    // A failed save does not take the last known value away.
    assert.deepEqual(await convert(), working);
    assert.deepEqual(await store.getPreference("guild", "200"), look);
  });
  assert.ok(
    lines.includes(
      "Settings store cannot be reached. Answering from memory until it returns.",
    ),
  );
  assert.ok(lines.every((line) => !line.includes("cms.example")));

  // A CMS that answers with errors is treated like one that does not answer.
  cms.failure = 502;
  clock.now += 60_000;
  await quietly(async () => assert.deepEqual(await convert(), working));

  // Back up: changes made meanwhile arrive on the next attempt.
  cms.failure = undefined;
  Object.assign(cms.rows(preferences.name)[0]!, {
    settings: '{"color":"#000000"}',
  });
  cms.rows(blocks.name).length = 0;
  clock.now += 10_000;
  assert.equal((await convert()).color, "#000000");
  await assertAllowed({ userId: "55" }, () => store);
});

Deno.test("the cache is bounded and passes refused input straight through", async () => {
  const { store, reads } = await cached({ limit: 3 });
  for (const id of ["1", "2", "3", "4"]) await store.getBlock("user", id);
  assert.equal(reads(), 4);
  await store.getBlock("user", "4");
  await store.getBlock("user", "2");
  assert.equal(reads(), 4);
  // The oldest answer made room and is asked for again.
  await store.getBlock("user", "1");
  assert.equal(reads(), 5);

  await assert.rejects(() => store.getBlock("user", "abc"), { status: 400 });
  await assert.rejects(() => store.getChannelRules("abc"), { status: 400 });
  assert.equal(reads(), 5);
});
