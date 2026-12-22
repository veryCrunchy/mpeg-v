import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  refreshDue,
  refreshMargin,
  revokeTokens,
  rotateTokens,
  sameOrigin,
  sessionPassword,
  tokensFrom,
} from "../server/utils/session";

const app = { clientId: "100", clientSecret: "synthetic-client-secret" };

test("the sealing key comes from the session secret, else from the client secret", () => {
  const configured = sessionPassword("synthetic-session-secret", "synthetic-client-secret");
  const derived = sessionPassword("", "synthetic-client-secret");
  assert.match(configured, /^[a-f\d]{64}$/);
  assert.match(derived, /^[a-f\d]{64}$/);
  assert.notEqual(configured, derived);
  // Stable between restarts, and never the secret itself.
  assert.equal(derived, sessionPassword("", "synthetic-client-secret"));
  assert.ok(!derived.includes("synthetic-client-secret"));
  assert.notEqual(derived, sessionPassword("", "another-client-secret"));
  assert.equal(configured, sessionPassword("synthetic-session-secret", ""));
  assert.equal(sessionPassword("", ""), "");
});

test("a token is refreshed when it is missing or within five minutes of expiry", () => {
  const now = 1_000_000_000;
  assert.equal(refreshMargin, 300_000);
  assert.equal(refreshDue(now + 3_600_000, now), false);
  assert.equal(refreshDue(now + refreshMargin + 1, now), false);
  assert.equal(refreshDue(now + refreshMargin, now), true);
  assert.equal(refreshDue(now - 1, now), true);
  assert.equal(refreshDue(Number.NaN, now), true);
  assert.equal(refreshDue(undefined as unknown as number, now), true);
});

test("only this site's own origin passes the origin check", () => {
  assert.equal(sameOrigin("https://mpeg-v.example", ["mpeg-v.example"]), true);
  assert.equal(sameOrigin("https://mpeg-v.example", ["MPEG-V.example"]), true);
  assert.equal(sameOrigin("https://mpeg-v.example", ["10.0.0.5:3100", "mpeg-v.example, proxy"]), true);
  assert.equal(sameOrigin("http://localhost:3100", ["localhost:3100"]), true);
  assert.equal(sameOrigin("http://127.0.0.1:3100", ["127.0.0.1:3100"]), true);
  for (
    const [origin, host] of [
      [undefined, "mpeg-v.example"],
      ["", "mpeg-v.example"],
      ["null", "mpeg-v.example"],
      ["https://other.example", "mpeg-v.example"],
      ["https://mpeg-v.example.other.example", "mpeg-v.example"],
      ["https://mpeg-v.example:8443", "mpeg-v.example"],
      // Plain http is only for this machine.
      ["http://mpeg-v.example", "mpeg-v.example"],
      ["http://localhost:3100", "localhost:3000"],
      // An Origin header never carries a path, a query or credentials.
      ["https://mpeg-v.example/", "mpeg-v.example"],
      ["https://user@mpeg-v.example", "mpeg-v.example"],
      ["javascript://mpeg-v.example", "mpeg-v.example"],
      ["https://mpeg-v.example", undefined],
    ] as const
  ) {
    assert.equal(sameOrigin(origin, [host]), false, String(origin));
  }
});

test("Discord's token answer is stored only when it is complete", () => {
  const answer = {
    access_token: "synthetic-access-token",
    refresh_token: "synthetic-refresh-token",
    expires_in: 604_800,
  };
  assert.deepEqual(tokensFrom(answer, 1000), {
    access: "synthetic-access-token",
    refresh: "synthetic-refresh-token",
    expires: 604_801_000,
  });
  assert.equal(tokensFrom(null), undefined);
  assert.equal(tokensFrom({ ...answer, refresh_token: undefined }), undefined);
  assert.equal(tokensFrom({ ...answer, access_token: "has spaces in it" }), undefined);
  assert.equal(tokensFrom({ ...answer, expires_in: "604800" }), undefined);
  assert.equal(tokensFrom({ ...answer, expires_in: 0 }), undefined);
  assert.equal(tokensFrom({ ...answer, expires_in: Infinity }), undefined);
});

test("requests that refresh with the same token share one exchange with Discord", async () => {
  let calls = 0;
  const fetcher = (async (url: string, init?: RequestInit) => {
    calls++;
    assert.equal(url, "https://discord.com/api/oauth2/token");
    const sent = init!.body as URLSearchParams;
    assert.equal(sent.get("grant_type"), "refresh_token");
    assert.equal(sent.get("refresh_token"), "synthetic-refresh-one");
    assert.equal(sent.get("client_id"), "100");
    assert.equal(sent.get("client_secret"), "synthetic-client-secret");
    return Response.json({
      access_token: "synthetic-access-two",
      refresh_token: "synthetic-refresh-two",
      expires_in: 60,
    });
  }) as typeof fetch;
  const [first, second] = await Promise.all([
    rotateTokens(app, "synthetic-refresh-one", fetcher, 5000),
    rotateTokens(app, "synthetic-refresh-one", fetcher, 5000),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, {
    access: "synthetic-access-two",
    refresh: "synthetic-refresh-two",
    expires: 65_000,
  });
  assert.equal(second, first);
  // A late request still holding the old cookie gets the same answer for a minute.
  assert.equal(await rotateTokens(app, "synthetic-refresh-one", fetcher, 64_000), first);
  assert.equal(calls, 1);
  await rotateTokens(app, "synthetic-refresh-one", fetcher, 65_000);
  assert.equal(calls, 2);
});

test("a refused refresh token ends the session; an outage does not", async () => {
  const answer = (status: number) =>
    (async () => new Response(null, { status })) as typeof fetch;
  assert.equal(await rotateTokens(app, "synthetic-refused-400", answer(400)), "rejected");
  assert.equal(await rotateTokens(app, "synthetic-refused-401", answer(401)), "rejected");
  for (const status of [429, 500, 503]) {
    assert.equal(
      await rotateTokens(app, `synthetic-outage-${status}`, answer(status)),
      undefined,
    );
  }
  const offline = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  assert.equal(await rotateTokens(app, "synthetic-offline", offline), undefined);
  // An outage is not remembered: the next request reaches Discord again.
  const recovered = (async () =>
    Response.json({
      access_token: "synthetic-access-three",
      refresh_token: "synthetic-refresh-three",
      expires_in: 60,
    })) as typeof fetch;
  assert.equal(
    (await rotateTokens(app, "synthetic-offline", recovered) as { access: string }).access,
    "synthetic-access-three",
  );
});

test("signing out asks Discord to retire the refresh token and ignores failures", async () => {
  let sent: URLSearchParams | undefined;
  await revokeTokens(app, "synthetic-refresh-one", (async (url: string, init?: RequestInit) => {
    assert.equal(url, "https://discord.com/api/oauth2/token/revoke");
    sent = init!.body as URLSearchParams;
    return new Response(null, { status: 200 });
  }) as typeof fetch);
  assert.equal(sent?.get("token"), "synthetic-refresh-one");
  assert.equal(sent?.get("token_type_hint"), "refresh_token");
  await revokeTokens(app, "synthetic-refresh-one", (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch);
});
