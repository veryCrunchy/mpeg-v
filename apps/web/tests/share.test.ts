import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { H3Event } from "h3";
import {
  clientKey,
  clientMark,
  discordName,
  downloadHeaders,
  KnownTokens,
  openDownload,
  relayChunk,
  shareId,
  shareJson,
  shareService,
  Slots,
  uploadTicket,
  VisitorLimit,
} from "../server/utils/share";
import { shareText } from "../utils/core/share";
import {
  downloadAddress,
  fileProblem,
  Meter,
  progressParts,
  retryable,
  ShareFailure,
  type ShareTransport,
  uploadFile,
  type WorkspaceRequests,
  workspaceTransport,
} from "../utils/shareUpload";
import { activityLaunch, linkOrigin } from "../utils/shareSession";

const service = { base: "https://worker.example/", token: "synthetic-service-token" };
const ticket = "a".repeat(52), id = "b".repeat(26);
const refusal = (status: number, error: string, code: string) =>
  new Response(JSON.stringify({ error, code }), { status });
/** What a refused call was refused with. */
async function refused(run: () => unknown) {
  try {
    await run();
  } catch (error) {
    const { statusCode, statusMessage, data } = error as {
      statusCode: number;
      statusMessage: string;
      data?: { code?: string };
    };
    return { status: statusCode, message: statusMessage, code: data?.code };
  }
  assert.fail("The call was not refused.");
}

test("The worker is called with the service token, and its answer is passed on", async () => {
  const calls: { url: string; method?: string; authorization: string | null; body: unknown }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method,
      authorization: new Headers(init?.headers).get("Authorization"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Promise.resolve(Response.json({ removed: true }));
  }) as typeof fetch;
  const answer = await shareJson(service, `/files/${id}?userId=1`, "DELETE", undefined, fetcher);
  assert.deepEqual(answer, { removed: true });
  assert.deepEqual(calls, [{
    url: `https://worker.example/shares/files/${id}?userId=1`,
    method: "DELETE",
    authorization: "Bearer synthetic-service-token",
    body: undefined,
  }]);
});

test("A refusal from the worker keeps its status, its words and its code", async () => {
  const fetcher = (() => Promise.resolve(refusal(410, shareText.gone, "gone"))) as typeof fetch;
  assert.deepEqual(await refused(() => shareJson(service, `/files/${id}`, "GET", undefined, fetcher)), {
    status: 410,
    message: shareText.gone,
    code: "gone",
  });
});

test("A worker that fails or cannot be reached reads as unavailable, never as its own error", async () => {
  const unavailable = { status: 503, message: shareText.unavailable, code: "unavailable" };
  const broken = (() => Promise.resolve(new Response("stack trace", { status: 500 }))) as typeof fetch;
  assert.deepEqual(await refused(() => shareJson(service, "/offer", "GET", undefined, broken)), unavailable);
  const down = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
  assert.deepEqual(await refused(() => shareJson(service, "/offer", "GET", undefined, down)), unavailable);
  // A site set up without a worker says the same, and asks nobody.
  assert.deepEqual(await refused(() => shareJson({ base: "", token: "" }, "/offer", "GET", undefined, down)), unavailable);
});

test("Shared files live on the conversion worker, or the settings one when that is all there is", () => {
  const both = { conversionUrl: "https://a.example", conversionToken: "a", preferencesUrl: "https://b.example", preferencesToken: "b" };
  assert.deepEqual(shareService(both), { base: "https://a.example", token: "a" });
  assert.deepEqual(shareService({ ...both, conversionUrl: "" }), { base: "https://b.example", token: "b" });
});

test("A made-up file id or upload link is refused before the worker is asked", async () => {
  assert.equal(shareId(id), id);
  assert.equal(uploadTicket(ticket), ticket);
  for (const bad of ["", "short", id.toUpperCase(), `${id}/../x`, 7, undefined]) {
    assert.deepEqual(await refused(() => shareId(bad)), { status: 410, message: shareText.gone, code: "gone" });
    assert.equal((await refused(() => shareId(bad, "request"))).code, "request_gone");
    assert.equal((await refused(() => uploadTicket(bad))).code, "link_gone");
  }
});

/** A stream of `count` bytes in pieces of `step`. */
function bytes(count: number, step = 1000) {
  let left = count;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (left <= 0) return controller.close();
      const size = Math.min(step, left);
      left -= size;
      controller.enqueue(new Uint8Array(size).fill(7));
    },
  });
}
/** A worker that reads a piece to its end and says how much arrived. */
function pieceWorker() {
  const seen: { url: string; method?: string; received: number }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    let received = 0;
    for await (const part of init!.body as unknown as AsyncIterable<Uint8Array>) received += part.byteLength;
    seen.push({ url: String(input), method: init?.method, received });
    return Response.json({ received, next: 4, chunks: 9 });
  }) as typeof fetch;
  return { seen, fetcher };
}

test("A piece of an upload is passed on to the worker as it arrives", async () => {
  const { seen, fetcher } = pieceWorker();
  const answer = await relayChunk(service, { ticket, index: 3, userId: "42" }, bytes(5000), 5000, undefined, fetcher);
  assert.deepEqual(answer, { received: 5000, next: 4, chunks: 9 });
  assert.deepEqual(seen, [{
    url: `https://worker.example/shares/uploads/${ticket}/3?userId=42`,
    method: "PUT",
    received: 5000,
  }]);
});

test("A piece with more bytes than a piece may have is cut off and refused", async () => {
  const { seen, fetcher } = pieceWorker();
  const answer = await refused(() =>
    relayChunk(service, { ticket, index: 0, userId: "42" }, bytes(9000), 5000, undefined, fetcher)
  );
  assert.equal(answer.status, 413);
  assert.equal(answer.code, "size");
  assert.deepEqual(seen, []);
});

test("A piece that does not reach the worker can be sent again; a refused one keeps the worker's words", async () => {
  const down = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
  const lost = await refused(() => relayChunk(service, { ticket, index: 0, userId: "42" }, bytes(10), 100, undefined, down));
  assert.equal(lost.status, 503);
  assert.equal(lost.code, "retry");
  const used = (() => Promise.resolve(refusal(410, shareText.linkUsed, "link_used"))) as typeof fetch;
  assert.deepEqual(
    await refused(() => relayChunk(service, { ticket, index: 0, userId: "42" }, bytes(10), 100, undefined, used)),
    { status: 410, message: shareText.linkUsed, code: "link_used" },
  );
});

test("A download asks the worker for the same range, and passes a part or a bad range back untouched", async () => {
  const asked: { url: string; headers: Headers }[] = [];
  const answers = [
    new Response("part", { status: 206, headers: { "Content-Range": "bytes 0-3/10" } }),
    new Response(null, { status: 416, headers: { "Content-Range": "bytes */10" } }),
    refusal(410, shareText.gone, "gone"),
    refusal(403, shareText.ownerOnly, "owner_only"),
  ];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(input), headers: new Headers(init?.headers) });
    return Promise.resolve(answers.shift()!);
  }) as typeof fetch;
  const part = await openDownload(service, id, { range: "bytes=0-3", ifRange: '"tag"', grant: "pass" }, undefined, fetcher);
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "part");
  assert.equal(asked[0]!.url, `https://worker.example/shares/files/${id}/content?grant=pass`);
  assert.equal(asked[0]!.headers.get("Range"), "bytes=0-3");
  assert.equal(asked[0]!.headers.get("If-Range"), '"tag"');
  assert.equal(asked[0]!.headers.get("Authorization"), "Bearer synthetic-service-token");
  // Packed bytes would not match the length and ranges the browser is told.
  assert.equal(asked[0]!.headers.get("Accept-Encoding"), "identity");
  assert.equal((await openDownload(service, id, { range: "bytes=99-" }, undefined, fetcher)).status, 416);
  assert.equal(asked[1]!.url, `https://worker.example/shares/files/${id}/content`);
  assert.deepEqual(await refused(() => openDownload(service, id, {}, undefined, fetcher)), {
    status: 410,
    message: shareText.gone,
    code: "gone",
  });
  assert.equal((await refused(() => openDownload(service, id, {}, undefined, fetcher))).code, "owner_only");
  // What makes a download safe to pass on is among the headers kept.
  for (const name of ["content-disposition", "x-content-type-options", "content-range", "accept-ranges"]) {
    assert.ok((downloadHeaders as readonly string[]).includes(name), name);
  }
});

test("Visitors who are not signed in get so many requests a minute each", async () => {
  const limit = new VisitorLimit();
  for (let count = 0; count < 5; count++) limit.take("report:1.2.3.4", 5, 1000);
  const slow = await refused(() => limit.take("report:1.2.3.4", 5, 2000));
  assert.equal(slow.status, 429);
  assert.equal(slow.code, "slow_down");
  // Someone else is not held up, and a minute later the first may go on.
  limit.take("report:5.6.7.8", 5, 2000);
  limit.take("report:1.2.3.4", 5, 62_000);
});

test("A flood of made-up addresses shares one allowance instead of filling memory", async () => {
  const limit = new VisitorLimit(3);
  for (const key of ["a", "b", "c"]) limit.take(key, 2, 0);
  limit.take("d", 2, 0);
  limit.take("e", 2, 0);
  assert.equal((await refused(() => limit.take("f", 2, 0))).status, 429);
  // Those already counted keep their own.
  limit.take("a", 2, 0);
});

test("Only so many transfers run at once, for one visitor and in all", async () => {
  const slots = new Slots(2, 3);
  const first = slots.take("a"), second = slots.take("a");
  assert.equal((await refused(() => slots.take("a"))).code, "busy");
  const third = slots.take("b");
  assert.equal((await refused(() => slots.take("c"))).status, 429);
  // A place given back twice frees one place, not two.
  first();
  first();
  slots.take("c");
  assert.equal((await refused(() => slots.take("d"))).status, 429);
  second();
  third();
});

test("Whose token it is is remembered for two minutes, for an upload's pieces only", () => {
  const known = new KnownTokens(120_000, 2);
  assert.equal(known.get(undefined), undefined);
  assert.equal(known.get("Bearer one", 0), undefined);
  known.set("Bearer one", "42", 0);
  assert.equal(known.get("Bearer one", 119_000), "42");
  assert.equal(known.get("Bearer other", 119_000), undefined);
  assert.equal(known.get("Bearer one", 120_000), undefined);
  // Full: nothing new is remembered, and what is asked again goes to Discord.
  known.set("Bearer a", "1", 200_000);
  known.set("Bearer b", "2", 200_000);
  known.set("Bearer c", "3", 200_000);
  assert.equal(known.get("Bearer c", 200_001), undefined);
  assert.equal(known.get("Bearer a", 200_001), "1");
});

test("A visitor is told apart by the proxy's word, and reports keep a mark instead of the address", () => {
  const event = (headers: Record<string, string>, remoteAddress = "10.0.0.1") =>
    ({ node: { req: { headers, socket: { remoteAddress } } } }) as unknown as H3Event;
  assert.equal(clientKey(event({ "cf-connecting-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1" })), "203.0.113.9");
  assert.equal(clientKey(event({ "x-forwarded-for": "198.51.100.1, 10.0.0.2" })), "198.51.100.1");
  assert.equal(clientKey(event({})), "10.0.0.1");
  const mark = clientMark("203.0.113.9");
  assert.match(mark, /^[0-9a-f]{16}$/);
  assert.equal(mark, clientMark("203.0.113.9"));
  assert.notEqual(mark, clientMark("203.0.113.10"));
});

test("The name shown with a file comes from Discord, and an upload goes on without one", async () => {
  const named = ((_: unknown, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer synthetic-user-token");
    return Promise.resolve(Response.json({ username: "sam", global_name: "Sam\nRiver" }));
  }) as typeof fetch;
  assert.equal(await discordName("Bearer synthetic-user-token", named), "Sam River");
  const down = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
  assert.equal(await discordName("Bearer synthetic-user-token", down), "Someone");
});

// The browser side: sending a file in pieces.

const MiB = 1024 * 1024;
/** A file of a given size that hands out slices without holding any bytes. */
const fakeFile = (size: number, name = "holiday.mkv") => ({
  name,
  size,
  slice: (start = 0, end = size) => ({ size: end - start, start }) as unknown as Blob,
});
/** A server that takes pieces and fails the ones it is told to. */
function fakeServer(options: { chunkBytes?: number; fail?: (index: number, attempt: number) => ShareFailure | undefined } = {}) {
  const chunkBytes = options.chunkBytes ?? 16 * MiB;
  const calls: string[] = [], tries = new Map<number, number>();
  const transport: ShareTransport = {
    json(path, method = "GET", body) {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ""}`);
      if (method === "POST" && path === "/api/share/upload") {
        const size = (body as { size: number }).size;
        return Promise.resolve({ upload: ticket, chunkBytes, chunks: Math.ceil(size / chunkBytes) } as never);
      }
      if (path === "/api/share/upload/finish") {
        return Promise.resolve({ id, expiresAt: 5, once: false, announced: true } as never);
      }
      return Promise.resolve({ cancelled: true } as never);
    },
    piece(path, body, sent) {
      const index = Number(new URL(path, "https://site.example").searchParams.get("i"));
      const attempt = (tries.get(index) ?? 0) + 1;
      tries.set(index, attempt);
      calls.push(`PUT ${index} ${body.size}`);
      sent(Math.floor(body.size / 2));
      const failure = options.fail?.(index, attempt);
      return failure ? Promise.reject(failure) : Promise.resolve();
    },
  };
  return { calls, transport };
}
const noWait = { wait: () => Promise.resolve(), now: () => 0 };

test("A file is sent in pieces of the agreed size, in order, and then finished", async () => {
  const { calls, transport } = fakeServer();
  const size = 40 * MiB + 5;
  const result = await uploadFile(fakeFile(size), { t: ticket }, transport, noWait);
  assert.deepEqual(result, { id, expiresAt: 5, once: false, announced: true });
  assert.deepEqual(calls, [
    `POST /api/share/upload ${JSON.stringify({ t: ticket, name: "holiday.mkv", size })}`,
    `PUT 0 ${16 * MiB}`,
    `PUT 1 ${16 * MiB}`,
    `PUT 2 ${8 * MiB + 5}`,
    `POST /api/share/upload/finish ${JSON.stringify({ u: ticket })}`,
  ]);
});

test("A piece that fails is sent again, and only that piece", async () => {
  const { calls, transport } = fakeServer({
    chunkBytes: 10,
    fail: (index, attempt) => (index === 1 && attempt < 3 ? new ShareFailure("lost") : undefined),
  });
  const waits: number[] = [], states: { sent: number; retrying: boolean }[] = [];
  await uploadFile(fakeFile(25), { r: id }, transport, {
    now: () => 0,
    wait: (milliseconds) => (waits.push(milliseconds), Promise.resolve()),
    progress: ({ sent, retrying }) => states.push({ sent, retrying }),
  });
  assert.deepEqual(calls.filter((call) => call.startsWith("PUT")), ["PUT 0 10", "PUT 1 10", "PUT 1 10", "PUT 1 10", "PUT 2 5"]);
  // Each wait is longer than the last.
  assert.deepEqual(waits, [1000, 2000]);
  // The count goes back to the start of the piece that is sent again.
  assert.ok(states.some((state) => state.retrying && state.sent === 10));
  assert.deepEqual(states.at(-1), { sent: 25, retrying: false });
});

test("A refusal is not tried again, and what had arrived is deleted", async () => {
  const closed = new ShareFailure(shareText.requestClosed, "request_closed", 410);
  const { calls, transport } = fakeServer({ chunkBytes: 10, fail: (index) => (index === 1 ? closed : undefined) });
  await assert.rejects(uploadFile(fakeFile(25), { r: id }, transport, noWait), closed);
  assert.deepEqual(calls.slice(1), ["PUT 0 10", "PUT 1 10", `DELETE /api/share/upload?u=${ticket}`]);
});

test("An upload gives up after so many tries of one piece", async () => {
  const { calls, transport } = fakeServer({ chunkBytes: 10, fail: () => new ShareFailure("lost") });
  await assert.rejects(uploadFile(fakeFile(25), { t: ticket }, transport, { ...noWait, attempts: 3 }), /lost/);
  assert.deepEqual(calls.slice(1), ["PUT 0 10", "PUT 0 10", "PUT 0 10", `DELETE /api/share/upload?u=${ticket}`]);
});

test("A cancelled upload stops at once and deletes what had arrived", async () => {
  const stop = new AbortController();
  const { calls, transport } = fakeServer({
    chunkBytes: 10,
    fail: (index) => (index === 1 ? (stop.abort(), new ShareFailure("aborted")) : undefined),
  });
  await assert.rejects(
    uploadFile(fakeFile(25), { t: ticket }, transport, { ...noWait, signal: stop.signal }),
    (error: ShareFailure) => error.code === "cancelled",
  );
  assert.deepEqual(calls.slice(1), ["PUT 0 10", "PUT 1 10", `DELETE /api/share/upload?u=${ticket}`]);
});

test("A file the server will not start is refused before any piece is sent", async () => {
  const full = new ShareFailure(shareText.full, "full", 429);
  const calls: string[] = [];
  const transport: ShareTransport = {
    json: (path, method = "GET") => (calls.push(`${method} ${path}`), Promise.reject(full)),
    piece: () => (calls.push("PUT"), Promise.resolve()),
  };
  await assert.rejects(uploadFile(fakeFile(25), { t: ticket }, transport, noWait), full);
  assert.deepEqual(calls, ["POST /api/share/upload"]);
});

test("A file over the limit, or an empty one, is turned away when it is picked", () => {
  const offer = { maxFileBytes: 2 * 1024 * MiB };
  assert.equal(fileProblem({ size: offer.maxFileBytes }, offer), undefined);
  assert.equal(fileProblem({ size: offer.maxFileBytes + 1 }, offer), "Choose a file up to 2.0 GiB.");
  assert.equal(fileProblem({ size: 0 }, offer), shareText.empty);
});

test("Only the network and a busy server are worth another try", () => {
  assert.equal(retryable(new ShareFailure("lost")), true);
  assert.equal(retryable(new ShareFailure("bad gateway", "", 502)), true);
  assert.equal(retryable(new ShareFailure("again", "retry", 503)), true);
  assert.equal(retryable(new ShareFailure("still arriving", "busy", 409)), true);
  assert.equal(retryable(new ShareFailure("slow down", "slow_down", 429)), true);
  assert.equal(retryable(new ShareFailure("full", "full", 429)), false);
  assert.equal(retryable(new ShareFailure("used", "link_used", 410)), false);
  assert.equal(retryable(new ShareFailure("other account", "wrong_account", 403)), false);
  assert.equal(retryable(new ShareFailure("cancelled", "cancelled")), false);
});

test("Speed is taken over the last seconds, and the time left follows from it", () => {
  const meter = new Meter(100 * MiB);
  meter.add(0, 0);
  // Too soon to say.
  meter.add(MiB, 500);
  assert.equal(meter.speed, undefined);
  assert.equal(meter.secondsLeft, undefined);
  meter.add(20 * MiB, 2000);
  assert.equal(meter.speed, 10 * MiB);
  assert.equal(meter.secondsLeft, 8);
  // Old marks fall out: a stall shows as a lower speed, not as the average since the start.
  meter.add(20 * MiB, 20_000);
  meter.add(20 * MiB, 30_000);
  assert.equal(meter.speed, 0);
  assert.equal(meter.secondsLeft, undefined);
  // A piece sent again moves the count back without a negative speed.
  meter.add(16 * MiB, 30_500);
  assert.equal(meter.speed, undefined);
});

test("Progress reads as how much, how fast and how long", () => {
  assert.deepEqual(
    progressParts({ sent: 312 * MiB, size: 1434 * MiB, speed: 12.3 * MiB, secondsLeft: 120, retrying: false }),
    ["312 MiB of 1.4 GiB", "12.3 MiB/s", "About 2 minutes left"],
  );
  assert.deepEqual(progressParts({ sent: 0, size: MiB, retrying: false }), ["0 B of 1.0 MiB"]);
  assert.deepEqual(progressParts({ sent: MiB, size: 4 * MiB, speed: MiB, secondsLeft: 3, retrying: true }), [
    "1.0 MiB of 4.0 MiB",
    "Connection lost. Trying again…",
  ]);
});

test("A file only its requester may have is downloaded with a pass asked for first", async () => {
  const calls: string[] = [];
  const transport = {
    json: (path: string, method = "GET") => (calls.push(`${method} ${path}`), Promise.resolve({ grant: "pass" })),
  } as unknown as ShareTransport;
  assert.equal(await downloadAddress({ id, restricted: false }, transport), `/api/share/file/${id}/download`);
  assert.deepEqual(calls, []);
  assert.equal(await downloadAddress({ id, restricted: true }, transport), `/api/share/file/${id}/download?g=pass`);
  assert.deepEqual(calls, [`POST /api/share/file/${id}/grant`]);
});

test("Inside the Discord Activity a page is told apart by Discord's launch query, also after moving on from the workspace", () => {
  const launch = { frame_id: "f1", instance_id: "i1", platform: "desktop", guild_id: "200", channel_id: "300" };
  // Opened by Discord itself.
  assert.deepEqual(activityLaunch({ ...launch, r: id }), launch);
  // Reached from the workspace with "Open in MPEG-V": the query stayed behind on the page before.
  assert.deepEqual(
    activityLaunch({ r: id }, "/activity?frame_id=f1&instance_id=i1&platform=desktop&guild_id=200&channel_id=300&other=1"),
    launch,
  );
  // An ordinary visit to the website, whatever page came before.
  assert.equal(activityLaunch({ r: id }), undefined);
  assert.equal(activityLaunch({ r: id }, "/share?m=1"), undefined);
  assert.equal(activityLaunch({ r: id }, 42), undefined);
  // Half a launch query is none: Discord's connection cannot be made from it.
  assert.equal(activityLaunch({ frame_id: "f1" }, "/activity?frame_id=f1&instance_id=i1"), undefined);
  assert.equal(activityLaunch({ frame_id: ["f1", "f2"], instance_id: "i1", platform: "desktop" }), undefined);
  // Links people pass on use the site's own address, never the one Discord serves the Activity from.
  const inside = { hostname: "900.discordsays.com", origin: "https://900.discordsays.com" };
  assert.equal(linkOrigin(inside, "https://mpeg-v.example/"), "https://mpeg-v.example");
  assert.equal(linkOrigin(inside, ""), "https://900.discordsays.com");
  assert.equal(
    linkOrigin({ hostname: "mpeg-v.example", origin: "https://mpeg-v.example" }, "https://elsewhere.example"),
    "https://mpeg-v.example",
  );
});

/** Stands in for the Activity's workspace: keeps what it was asked and answers from a list. */
function workspace(answers: (Response | Error)[]) {
  const asked: { how: string; path: string; method?: string; body?: unknown }[] = [];
  const next = () => {
    const answer = answers.shift() ?? Response.json({});
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const requests: WorkspaceRequests = {
    api: async (path, method, body) => {
      asked.push({ how: "api", path, method, body });
      const answer = next();
      if (!answer.ok) throw new Error((await answer.json()).statusMessage);
      return answer.json();
    },
    request: async (path) => {
      asked.push({ how: "request", path });
      return next();
    },
    upload: async (path, body) => {
      asked.push({ how: "upload", path, body: body.size > 200 ? body.size : JSON.parse(await body.text()) });
      return next();
    },
  };
  return { asked, transport: workspaceTransport(requests) };
}
const siteRefusal = (statusCode: number, statusMessage: string, code?: string) =>
  Response.json({ statusCode, statusMessage, ...(code ? { data: { code } } : {}) }, { status: statusCode });

test("Inside the Activity every request goes through its workspace, and a refusal keeps its words and its code", async () => {
  const { asked, transport } = workspace([
    Response.json({ kind: "request" }),
    siteRefusal(410, shareText.requestClosed, "request_closed"),
    Response.json({ grant: "g".repeat(52) }),
    siteRefusal(403, shareText.ownerOnly, "owner_only"),
    Response.json({ removed: true }),
    siteRefusal(403, shareText.notYours, "not_yours"),
  ]);
  assert.deepEqual(await transport.json(`/api/share/upload?r=${id}`), { kind: "request" });
  await assert.rejects(
    () => transport.json(`/api/share/upload?r=${id}`),
    (cause: ShareFailure) => cause.code === "request_closed" && cause.status === 410 && cause.message === shareText.requestClosed,
  );
  assert.deepEqual(await transport.json(`/api/share/file/${id}/grant`, "POST", {}), { grant: "g".repeat(52) });
  await assert.rejects(
    () => transport.json(`/api/share/file/${id}/grant`, "POST", {}),
    (cause: ShareFailure) => cause.code === "owner_only" && cause.status === 403,
  );
  assert.deepEqual(await transport.json(`/api/share/file/${id}`, "DELETE"), { removed: true });
  await assert.rejects(
    () => transport.json(`/api/share/file/${id}`, "DELETE"),
    (cause: ShareFailure) => cause.message === shareText.notYours,
  );
  assert.deepEqual(asked.map((call) => `${call.how} ${call.method ?? ""} ${call.path}`.replace("  ", " ")), [
    `request /api/share/upload?r=${id}`,
    `request /api/share/upload?r=${id}`,
    `upload /api/share/file/${id}/grant`,
    `upload /api/share/file/${id}/grant`,
    `api DELETE /api/share/file/${id}`,
    `api DELETE /api/share/file/${id}`,
  ]);
});

test("Inside the Activity a lost connection reads as one, and a workspace that is not connected asks for it", async () => {
  const { transport } = workspace([
    new TypeError("Failed to fetch"),
    new Error("Connect to Discord first."),
    Response.json({ statusCode: 401, statusMessage: "Sign in with Discord." }, { status: 401 }),
  ]);
  await assert.rejects(
    () => transport.json("/api/share/upload?r=1"),
    (cause: ShareFailure) => cause.status === 0 && retryable(cause),
  );
  await assert.rejects(
    () => transport.json("/api/share/upload?r=1"),
    (cause: ShareFailure) => cause.code === "sign_in" && cause.message === "Connect to Discord first.",
  );
  await assert.rejects(
    () => transport.json("/api/share/upload?r=1"),
    (cause: ShareFailure) => cause.code === "sign_in" && cause.status === 401,
  );
});

test("A file is uploaded from inside the Activity in the same pieces, with one that fails sent again", async () => {
  const size = 40 * 1024 * 1024, chunk = 16 * 1024 * 1024;
  const { asked, transport } = workspace([
    Response.json({ upload: ticket, chunkBytes: chunk, chunks: 3, size, name: "film.mkv" }),
    Response.json({ received: chunk }),
    siteRefusal(503, "Try this piece again.", "retry"),
    Response.json({ received: 2 * chunk }),
    Response.json({ received: size }),
    Response.json({ id, expiresAt: 1, once: false, announced: true }),
  ]);
  const seen: number[] = [];
  const result = await uploadFile(
    { name: "film.mkv", size, slice: (start = 0, end = size) => new Blob([new Uint8Array(end - start)]) },
    { r: id },
    transport,
    { progress: (state) => seen.push(state.sent), wait: () => Promise.resolve() },
  );
  assert.deepEqual(result, { id, expiresAt: 1, once: false, announced: true });
  assert.deepEqual(asked.map((call) => [call.how, call.path, call.body]), [
    ["upload", "/api/share/upload", { r: id, name: "film.mkv", size }],
    ["upload", `/api/share/upload/chunk?u=${ticket}&i=0`, chunk],
    ["upload", `/api/share/upload/chunk?u=${ticket}&i=1`, chunk],
    ["upload", `/api/share/upload/chunk?u=${ticket}&i=1`, chunk],
    ["upload", `/api/share/upload/chunk?u=${ticket}&i=2`, size - 2 * chunk],
    ["upload", "/api/share/upload/finish", { u: ticket }],
  ]);
  // Progress moves a piece at a time here.
  assert.equal(seen.at(-1), size);
});
