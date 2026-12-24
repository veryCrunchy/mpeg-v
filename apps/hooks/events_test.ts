import { strict as assert } from "node:assert";
import { installRow, keepInstall } from "./events.ts";
import { handle } from "./main.ts";

const user = { id: "100000000000000001", username: "synthetic" };
const post = (body: unknown) =>
  handle(
    new Request("https://hooks.example.test/", { method: "POST" }),
    (row) => kept.push(row),
    () => Promise.resolve(JSON.stringify(body)),
  );
let kept: unknown[] = [];

Deno.test("an install to an account and a withdrawn access are kept, a server install is left to the bot", () => {
  assert.deepEqual(
    installRow({
      type: "APPLICATION_AUTHORIZED",
      data: { integration_type: 1, user, scopes: ["applications.commands"] },
    }),
    { is_install: true, is_user: true, user_id: user.id },
  );
  assert.deepEqual(
    installRow({ type: "APPLICATION_DEAUTHORIZED", data: { user } }),
    { is_install: false, is_user: true, user_id: user.id },
  );
  assert.equal(
    installRow({
      type: "APPLICATION_AUTHORIZED",
      data: { integration_type: 0, user, guild: { id: "100000000000000002" } },
    }),
    undefined,
  );
  for (
    const other of [
      undefined,
      {},
      { type: "ENTITLEMENT_CREATE", data: { user } },
      { type: "APPLICATION_DEAUTHORIZED", data: { user: { id: "not-an-id" } } },
      { type: "APPLICATION_DEAUTHORIZED" },
    ]
  ) assert.equal(installRow(other), undefined);
});

Deno.test("an event is answered 204 and kept, and both kinds of PING still get their own answer", async () => {
  kept = [];
  const event = await post({
    version: 1,
    application_id: "100000000000000009",
    type: 1,
    event: {
      type: "APPLICATION_DEAUTHORIZED",
      timestamp: "2026-12-24T22:00:00.000000",
      data: { user },
    },
  });
  assert.equal(event.status, 204);
  assert.deepEqual(kept, [{
    is_install: false,
    is_user: true,
    user_id: user.id,
  }]);
  // An event that is not about installs is acknowledged and not kept.
  kept = [];
  assert.equal(
    (await post({ type: 1, event: { type: "ENTITLEMENT_CREATE", data: {} } }))
      .status,
    204,
  );
  assert.deepEqual(kept, []);
  assert.equal((await post({ version: 1, type: 0 })).status, 204);
  const ping = await post({ id: "1", type: 1, token: "synthetic" });
  assert.deepEqual(await ping.json(), { type: 1 });
  assert.equal((await post({ type: 2 })).status, 400);
});

Deno.test("a row goes to the CMS with its token, and a refusal or a missing setting is reported as not kept", async () => {
  const previous = console.error;
  const lines: string[] = [];
  console.error = (line: string) => lines.push(line);
  try {
    const sent: { url: string; authorization: string | null; body: unknown }[] =
      [];
    const row = { is_install: true, is_user: true, user_id: user.id };
    const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.json().then((body) => {
        sent.push({
          url: request.url,
          authorization: request.headers.get("Authorization"),
          body,
        });
        return new Response(null, { status: sent.length === 1 ? 200 : 403 });
      });
    }) as typeof fetch;
    const env = { api: "https://cms.example.test/", token: "synthetic-cms-token" };
    assert.equal(await keepInstall(row, env, fetcher), true);
    assert.deepEqual(sent[0], {
      url: "https://cms.example.test/items/science_installs",
      authorization: "Bearer synthetic-cms-token",
      body: row,
    });
    assert.equal(await keepInstall(row, env, fetcher), false);
    assert.equal(await keepInstall(row, { api: "", token: "" }, fetcher), false);
    assert.equal(sent.length, 2);
    assert.deepEqual(lines, [
      "An install event was not recorded: the CMS answered 403.",
      "An install event was not recorded: API and CMS_TOKEN are not both set.",
    ]);
  } finally {
    console.error = previous;
  }
});
