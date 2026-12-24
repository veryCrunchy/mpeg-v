import { strict as assert } from "node:assert";

const previous = {
  token: Deno.env.get("API_TOKEN"),
  stream: Deno.env.get("STREAM"),
};
Deno.env.set("API_TOKEN", "synthetic-error-token");
const { botReport, interactionArea, reportError } = await import(
  "utils/errors.ts"
);
if (previous.token === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previous.token);

Deno.test("a failed interaction is named by its command or control, never by the IDs in it", () => {
  assert.equal(interactionArea({ fullCommandName: "share" }), "/share");
  assert.equal(
    interactionArea({ fullCommandName: "settings look" }),
    "/settings look",
  );
  assert.equal(
    interactionArea({ fullCommandName: "Open in MPEG-V", isMenu: () => true }),
    "Open in MPEG-V",
  );
  assert.equal(
    interactionArea({ customId: "mv:restyle:100:300:400:81" }),
    "control restyle",
  );
  assert.equal(
    interactionArea({ customId: "mv:room:end:board:100" }),
    "control room end board",
  );
  assert.equal(interactionArea({ customId: "1234" }), "interaction");
  assert.equal(interactionArea({}), "interaction");
});

Deno.test("the bot's report goes to the worker cleaned, and a failed send is silent", async () => {
  const report = botReport(
    "/generate",
    new Error(
      "Download failed: https://cdn.discordapp.com/attachments/1/2/secret-name.mp3?hm=abc",
    ),
    { userId: "333333333333333333", guildId: "111111111111111111" },
    "bot-1",
  );
  assert.equal(report?.app, "bot");
  assert.equal(report?.area, "/generate");
  assert.equal(report?.host, "bot-1");
  assert.equal(report?.userId, "333333333333333333");
  assert.ok(!JSON.stringify(report).includes("secret-name"));
  assert.ok(!JSON.stringify(report).includes("hm=abc"));

  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.reject(new Error("worker is down"));
  }) as typeof fetch;
  Deno.env.set("STREAM", "http://worker.example");
  try {
    reportError("/share", new TypeError("boom"), {}, fetcher);
    await new Promise((done) => setTimeout(done, 0));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://worker.example/errors");
    assert.equal(
      (calls[0].init.headers as Record<string, string>).Authorization,
      "Bearer synthetic-error-token",
    );
    assert.equal(JSON.parse(String(calls[0].init.body)).name, "TypeError");
    // No more than 30 a minute leave one process.
    for (let i = 0; i < 60; i++) {
      reportError("/share", new Error("x"), {}, fetcher);
    }
    assert.equal(calls.length, 30);
  } finally {
    if (previous.stream === undefined) Deno.env.delete("STREAM");
    else Deno.env.set("STREAM", previous.stream);
  }
});
