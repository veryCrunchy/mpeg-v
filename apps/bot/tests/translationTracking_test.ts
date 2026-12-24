import { strict as assert } from "node:assert";

const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", "synthetic-tracking-token");
const { createTranslationSession, updateTranslationSession } = await import(
  "../utils/translationSessions.ts"
);
const { createTranslationSessionsHandler } = await import(
  "../../serve/translationSessions.ts"
);
const { TranslationSessionStore } = await import(
  "../../serve/translationSessionStore.ts"
);
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

interface Recorded {
  tool: string;
  userId: string;
  guildId?: string;
  milliseconds: number;
}

/** The real worker handler behind the bot's requests. `restart` makes it forget everything. */
async function withWorker(
  run: (
    worker: {
      restart(): void;
      calls: string[];
      records: Recorded[];
      down: boolean;
    },
  ) => Promise<void>,
) {
  const previous = {
    stream: Deno.env.get("STREAM"),
    fetch: globalThis.fetch,
    error: console.error,
    log: console.log,
  };
  const records: Recorded[] = [];
  const fresh = () =>
    createTranslationSessionsHandler(
      new TranslationSessionStore(),
      (job: Recorded) => records.push(job),
    );
  let handler = fresh();
  const worker = {
    calls: [] as string[],
    records,
    down: false,
    restart: () => {
      handler = fresh();
    },
  };
  Deno.env.set("STREAM", "http://worker.example.test");
  console.log = () => {};
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    worker.calls.push(
      `${request.method} ${
        url.pathname.replace(/^(\/translation-sessions)\/.+$/, "$1/:id")
      }`,
    );
    if (worker.down) return Promise.resolve(new Response(null, { status: 503 }));
    // The error log is another part of the worker; here it only has to answer.
    if (url.pathname === "/errors") {
      return Promise.resolve(Response.json({ kept: false }));
    }
    return handler(request, url);
  }) as typeof fetch;
  try {
    await run(worker);
  } finally {
    globalThis.fetch = previous.fetch;
    console.error = previous.error;
    console.log = previous.log;
    if (previous.stream === undefined) Deno.env.delete("STREAM");
    else Deno.env.set("STREAM", previous.stream);
  }
}

const session = (id: string) => ({
  id,
  guild_id: "100000000000000001",
  voice_channel_id: "100000000000000002",
  text_channel_id: "100000000000000003",
  room_id: id,
  live_url: `https://captions.example.test/discord/${id}`,
  source_language: "auto",
  target_languages: ["en"],
  status: "starting" as const,
  started_by: "100000000000000004",
});

Deno.test("a session the worker forgot in a restart is registered again and still counted when it ends", async () => {
  await withWorker(async (worker) => {
    const errors: unknown[][] = [];
    console.error = (...line: unknown[]) => errors.push(line);
    await createTranslationSession(session("forgotten-session"));
    await updateTranslationSession("forgotten-session", { status: "ready" });
    worker.restart();
    worker.calls.length = 0;

    await updateTranslationSession("forgotten-session", { status: "ready" });
    assert.deepEqual(worker.calls, [
      "PATCH /translation-sessions/:id",
      "POST /translation-sessions",
      "PATCH /translation-sessions/:id",
    ]);
    // Known again: the next report is one request.
    worker.calls.length = 0;
    await updateTranslationSession("forgotten-session", { status: "ready" });
    assert.deepEqual(worker.calls, ["PATCH /translation-sessions/:id"]);

    // Forgotten once more, right before it ends: the end is still recorded.
    worker.restart();
    await updateTranslationSession("forgotten-session", { status: "stopped" });
    assert.equal(worker.records.length, 1);
    assert.equal(worker.records[0]!.tool, "translate");
    assert.equal(worker.records[0]!.userId, "100000000000000004");
    assert.equal(worker.records[0]!.guildId, "100000000000000001");
    assert.deepEqual(errors, []);
  });
});

Deno.test("a session this bot never ran is not made up from a late update", async () => {
  await withWorker(async (worker) => {
    const errors: string[] = [];
    console.error = (line: string) => errors.push(line);
    await updateTranslationSession("somebody-elses-session", {
      status: "ready",
    });
    // Refused outright, so it also goes to the error log.
    assert.deepEqual(worker.calls, [
      "PATCH /translation-sessions/:id",
      "POST /errors",
    ]);
    assert.equal(errors.length, 1);
    assert.match(
      errors[0]!,
      /^Translation session tracking error: PATCH \/translation-sessions\/:id was answered 404/,
    );
    assert.ok(!errors[0]!.includes("somebody-elses-session"));
  });
});

Deno.test("a worker that is down is logged as one line, not once per report", async () => {
  await withWorker(async (worker) => {
    const errors: unknown[][] = [];
    console.error = (...line: unknown[]) => errors.push(line);
    await createTranslationSession(session("quiet-session"));
    worker.down = true;
    for (let i = 0; i < 4; i++) {
      await updateTranslationSession("quiet-session", { status: "ready" });
    }
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.length, 1);
    assert.equal(typeof errors[0]![0], "string");
    // Back up, and it had not forgotten: nothing is registered twice.
    worker.down = false;
    worker.calls.length = 0;
    await updateTranslationSession("quiet-session", { status: "stopped" });
    assert.deepEqual(worker.calls, ["PATCH /translation-sessions/:id"]);
    assert.equal(worker.records.length, 1);
  });
});
