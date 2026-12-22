import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { H3Event } from "h3";
import { createHub, type Visit } from "../server/utils/together";
import {
  recordAction,
  reportDeviceRun,
  requestOrigin,
} from "../server/utils/usage";
import {
  deviceTools,
  fileFormat,
  metricSources,
  metricTools,
  sourceLabel,
  toolLabel,
  validateDeviceRun,
} from "../utils/core/metrics";
import { tools } from "../utils/core/tools";
import {
  CHOICE_FRESH_MS,
  forgetUsageChoice,
  readUsageChoice,
  usageChoiceKey,
  worthReporting,
  writeUsageChoice,
} from "../utils/usageChoice";

const service = {
  preferencesUrl: "https://worker.example/",
  preferencesToken: "synthetic-service-token",
};
/** A worker that notes what it was sent and answers as told. */
function worker(answer: unknown = { recorded: true }, status = 200) {
  const calls: { url: string; method: string; authorization: string | null; body: any }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Promise.resolve(Response.json(answer, { status }));
  }) as typeof fetch;
  return { calls, fetcher };
}
/** A room connection that goes nowhere. */
const line = () => ({ send() {}, close() {} });

test("every recorded tool and source has a name, and each toolbox tool is filed under one", () => {
  for (const tool of metricTools) assert.notEqual(toolLabel(tool), tool);
  for (const source of metricSources) assert.notEqual(sourceLabel(source), source);
  assert.equal(toolLabel("together"), "Shared room");
  assert.equal(toolLabel("recognise"), "Song lookup");
  assert.equal(sourceLabel("web"), "Website");
  assert.equal(sourceLabel("activity"), "Activity");
  // A name the page does not know is shown as it is, never as a blank.
  assert.equal(toolLabel("constructor"), "constructor");
  assert.equal(sourceLabel("later"), "later");
  for (const { id } of tools) {
    assert.ok((metricTools as readonly string[]).includes(deviceTools[id]!), id);
  }
});

test("a report names the kind of file and never the file", () => {
  assert.equal(fileFormat("Holiday in Rome (private).JPEG"), "jpeg");
  assert.equal(fileFormat("archive.tar.gz"), "gz");
  assert.equal(fileFormat("no extension"), "unknown");
  assert.equal(fileFormat("odd.name-with-a-very-long-ending"), "unknown");
  const run = validateDeviceRun({
    tool: "image",
    format: fileFormat("Holiday in Rome (private).JPEG"),
    origin: "activity",
    inputSize: 2_500_000.4,
    outputSize: 400_000,
    milliseconds: 1500,
    name: "Holiday in Rome (private).JPEG",
  });
  assert.deepEqual(run, {
    tool: "image",
    format: "jpeg",
    origin: "activity",
    inputSize: 2_500_000,
    outputSize: 400_000,
    milliseconds: 1500,
  });
  assert.throws(() => validateDeviceRun({ ...run, format: "Holiday in Rome.jpeg" }));
  assert.throws(() => validateDeviceRun({ ...run, tool: "together" }));
  assert.throws(() => validateDeviceRun({ ...run, origin: "auto" }));
});

test("a device run goes to the worker under the verified account, and its answer comes back", async () => {
  const { calls, fetcher } = worker({ recorded: false, deviceTools: false });
  const run = validateDeviceRun({
    tool: "pdf",
    format: "pdf",
    origin: "web",
    inputSize: 10,
    outputSize: 20,
    milliseconds: 30,
  });
  assert.deepEqual(await reportDeviceRun(service, "100", run, fetcher), {
    recorded: false,
    deviceTools: false,
  });
  assert.deepEqual(calls, [{
    url: "https://worker.example/metrics/record",
    method: "POST",
    authorization: "Bearer synthetic-service-token",
    // The account comes from the sign-in the server verified; no choice is passed along.
    body: { kind: "device", userId: "100", run },
  }]);
  // A worker that cannot be reached is an error the route answers with, not a silent "recorded".
  await assert.rejects(
    () => reportDeviceRun(service, "100", run, worker({}, 503).fetcher),
    { statusCode: 503 },
  );
});

test("what the server did is passed on, and a record that cannot be kept never fails the request", async () => {
  const { calls, fetcher } = worker();
  assert.equal(
    await recordAction(service, {
      tool: "send",
      userId: "100",
      guildId: "200",
      channelId: "300",
      origin: "activity",
      format: "png",
      milliseconds: 419.6,
      inputSize: 2048,
      outputSize: 2048,
    }, fetcher),
    true,
  );
  assert.deepEqual(calls[0]!.body, {
    kind: "server",
    tool: "send",
    userId: "100",
    guildId: "200",
    channelId: "300",
    origin: "activity",
    format: "png",
    milliseconds: 420,
    inputSize: 2048,
    outputSize: 2048,
  });
  // A room visit is not about a file.
  await recordAction(service, {
    tool: "together",
    userId: "100",
    origin: "activity",
    milliseconds: 60_000,
  }, fetcher);
  assert.equal(calls[1]!.body.format, "none");

  const warn = console.warn, warnings: unknown[] = [];
  console.warn = (...parts: unknown[]) => warnings.push(parts.join(" "));
  try {
    const action = { tool: "send", userId: "100", origin: "activity", milliseconds: 1 } as const;
    assert.equal(await recordAction(service, action, worker({}, 503).fetcher), false);
    assert.equal(
      await recordAction(service, action, (() => Promise.reject(new TypeError("offline"))) as typeof fetch),
      false,
    );
    // Said once, not for every request of an outage, and without the token or address.
    assert.deepEqual(warnings, ["A usage record (send) could not be kept."]);
    // A site without a worker keeps no records and makes no request.
    const none = worker();
    assert.equal(
      await recordAction({ preferencesUrl: "", preferencesToken: "" }, action, none.fetcher),
      false,
    );
    assert.equal(none.calls.length, 0);
  } finally {
    console.warn = warn;
  }
});

test("the Activity is told from the website by the address the page was served on", () => {
  const event = (headers: Record<string, string>) =>
    ({ node: { req: { headers } } }) as unknown as H3Event;
  assert.equal(requestOrigin(event({ host: "mpeg-v.com" })), "web");
  assert.equal(
    requestOrigin(event({ host: "mpeg-v.com", origin: "https://1234.discordsays.com" })),
    "activity",
  );
  assert.equal(
    requestOrigin(event({ referer: "https://1234.discordsays.com/.proxy/activity" })),
    "activity",
  );
  assert.equal(requestOrigin(event({ "x-forwarded-host": "1234.discordsays.com" })), "activity");
  // A look-alike address is still the website.
  assert.equal(requestOrigin(event({ origin: "https://discordsays.com.example" })), "web");
  assert.equal(requestOrigin(event({ origin: "https://notdiscordsays.com" })), "web");
});

test("what a browser remembers about the choice decides whether a run is worth reporting", () => {
  const kept = new Map<string, string>();
  const storage = {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  };
  const now = 1_700_000_000_000;
  // Nothing known: ask.
  assert.equal(readUsageChoice(storage), undefined);
  assert.equal(worthReporting(undefined, now), true);
  // "On" is reported straight away; the server still decides.
  writeUsageChoice(storage, true, now);
  assert.deepEqual(readUsageChoice(storage), { on: true, at: now });
  assert.equal(worthReporting(readUsageChoice(storage), now + 10 * CHOICE_FRESH_MS), true);
  // "Off" means nothing is sent, until a day has passed and it may have changed elsewhere.
  writeUsageChoice(storage, false, now);
  assert.equal(worthReporting(readUsageChoice(storage), now + 1), false);
  assert.equal(worthReporting(readUsageChoice(storage), now + CHOICE_FRESH_MS - 1), false);
  assert.equal(worthReporting(readUsageChoice(storage), now + CHOICE_FRESH_MS), true);
  // Only a yes or no and a time are kept.
  assert.deepEqual(Object.keys(JSON.parse(kept.get(usageChoiceKey)!)), ["on", "at"]);
  forgetUsageChoice(storage);
  assert.equal(readUsageChoice(storage), undefined);
  // Unreadable or blocked storage is the same as nothing remembered, never an error.
  kept.set(usageChoiceKey, "{not json");
  assert.equal(readUsageChoice(storage), undefined);
  kept.set(usageChoiceKey, '{"on":"yes","at":1}');
  assert.equal(readUsageChoice(storage), undefined);
  const blocked = {
    getItem() { throw new Error("blocked"); },
    setItem() { throw new Error("blocked"); },
    removeItem() { throw new Error("blocked"); },
  };
  assert.equal(readUsageChoice(blocked), undefined);
  writeUsageChoice(blocked, true);
  forgetUsageChoice(blocked);
  assert.equal(readUsageChoice(undefined), undefined);
});

test("time in a shared room is reported per person per visit, once they have left", async () => {
  const clock = { now: 1_000_000 };
  const visits: Visit[] = [];
  const hub = createHub({
    now: () => clock.now,
    visit: (visit) => visits.push(visit),
    // The people here send nothing, and are not to be dropped for it.
    limits: { idleMs: 3_600_000 },
  });
  const person = (id: string) => ({ id, name: `Person ${id}`, avatar: null });
  const join = (id: string, client: number, counted = true) =>
    hub.connect(
      hub.redeem(
        hub.issue(
          "d:instance-1",
          person(id),
          true,
          counted ? { origin: "activity", guildId: "200" } : undefined,
        ),
      )!,
      client,
      line(),
    )!;

  const first = join("100", 1);
  clock.now += 60_000;
  // A second device is the same visit, not another.
  const second = join("100", 2);
  const other = join("101", 3);
  clock.now += 60_000;
  hub.leave(first);
  await hub.sweep();
  assert.equal(visits.length, 0);
  clock.now += 30_000;
  hub.leave(second);
  // Gone, but perhaps only for a moment: nothing is reported yet.
  await hub.sweep();
  assert.equal(visits.length, 0);
  // Back within the minute: still the same visit.
  clock.now += 20_000;
  const again = join("100", 4);
  clock.now += 100_000;
  hub.leave(again);
  clock.now += 59_999;
  await hub.sweep();
  assert.equal(visits.length, 0);
  clock.now += 1;
  await hub.sweep();
  // From first arriving to last leaving, and not the minute waited afterwards.
  assert.deepEqual(visits, [{
    userId: "100",
    origin: "activity",
    guildId: "200",
    milliseconds: 270_000,
  }]);
  // The other person is still there and has not been counted.
  clock.now += 10_000;
  await hub.sweep();
  assert.equal(visits.length, 1);
  // Nothing in a report says which room it was, or what was in it.
  assert.deepEqual(Object.keys(visits[0]!).sort(), ["guildId", "milliseconds", "origin", "userId"]);

  // Coming back after the minute is a new visit.
  const later = join("100", 5);
  clock.now += 5_000;
  hub.leave(later);
  // The relay shutting down closes every visit under way.
  hub.stop();
  assert.deepEqual(visits.slice(1).map((visit) => [visit.userId, visit.milliseconds]).sort(), [
    ["100", 5_000],
    ["101", 285_000],
  ]);
});

test("guests, passing connections and a failing recorder leave the room alone", async () => {
  const clock = { now: 5_000_000 };
  const visits: Visit[] = [];
  const hub = createHub({
    now: () => clock.now,
    visit: (visit) => {
      visits.push(visit);
      throw new Error("the recorder is down");
    },
  });
  const join = (room: string, id: string, client: number, counted?: { origin: "web" | "activity" }) =>
    hub.connect(
      hub.redeem(hub.issue(room, { id, name: "Someone", avatar: null }, Boolean(counted), counted))!,
      client,
      line(),
    )!;
  // A room opened by name has no account behind it: nothing is ever reported.
  const guest = join("o:lobby", "guest-1", 1);
  clock.now += 600_000;
  hub.leave(guest);
  // A connection that drops within a second is not a visit.
  const blip = join("d:instance-2", "100", 2, { origin: "activity" });
  clock.now += 400;
  hub.leave(blip);
  // A room dropped for being empty closes what is left, and a recorder that throws is ignored.
  const stay = join("d:instance-3", "101", 3, { origin: "activity" });
  clock.now += 90_000;
  hub.leave(stay);
  clock.now += hub.limits.emptyMs;
  await hub.sweep();
  assert.deepEqual(visits, [{ userId: "101", origin: "activity", milliseconds: 90_000 }]);
  assert.equal(hub.stats().rooms, 0);
  hub.stop();
  assert.equal(visits.length, 1);
});
