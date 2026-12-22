import { strict as assert } from "node:assert";
import {
  intentsFor,
  messageContentGranted,
  setMessageContent,
} from "utils/intents.ts";
import { autoPanel } from "utils/panels.ts";

const answers = (body: unknown, status = 200) => {
  const calls: { url: string; authorization: string | null }[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      authorization: new Headers(init?.headers).get("Authorization"),
    });
    return Promise.resolve(Response.json(body, { status }));
  }) as typeof fetch;
  return { fetcher, calls };
};

Deno.test("the bot asks for message content only when its application has it", async () => {
  const granted = answers({ flags: (1 << 18) | (1 << 23) });
  assert.equal(await messageContentGranted("bot-token", granted.fetcher, ""), true);
  assert.deepEqual(granted.calls, [{
    url: "https://discord.com/api/v10/applications/@me",
    authorization: "Bot bot-token",
  }]);
  // The limited form small bots get counts too.
  assert.equal(
    await messageContentGranted("t", answers({ flags: 1 << 19 }).fetcher, ""),
    true,
  );
  // Not granted, no clear answer, or Discord out of reach: start without it.
  for (
    const fetcher of [
      answers({ flags: 1 << 23 }).fetcher,
      answers({ flags: "many" }).fetcher,
      answers({}).fetcher,
      answers({ message: "401: Unauthorized" }, 401).fetcher,
      (() => Promise.reject(new Error("offline"))) as typeof fetch,
    ]
  ) assert.equal(await messageContentGranted("t", fetcher, ""), false);

  // The operator's own word settles it without asking Discord.
  const unasked = answers({ flags: 0 });
  assert.equal(await messageContentGranted("t", unasked.fetcher, "true"), true);
  assert.equal(
    await messageContentGranted("t", answers({ flags: 1 << 18 }).fetcher, "false"),
    false,
  );
  assert.equal(unasked.calls.length, 0);
  assert.equal(await messageContentGranted("", unasked.fetcher, ""), false);

  assert.deepEqual(intentsFor(false), ["Guilds", "GuildVoiceStates", "GuildMessages"]);
  assert.deepEqual(intentsFor(true), [
    "Guilds",
    "GuildVoiceStates",
    "GuildMessages",
    "MessageContent",
  ]);
});

Deno.test("the automatic conversion panel says when posted files are out of the bot's sight", () => {
  const view = {
    settings: { server: {}, channels: {} },
    guildId: "200",
    channelId: "300",
    canManage: true,
  } as Parameters<typeof autoPanel>[0];
  const shown = (granted: boolean) => {
    setMessageContent(granted);
    try {
      return JSON.stringify(autoPanel(view));
    } finally {
      setMessageContent(true);
    }
  };
  assert.ok(!shown(true).includes("mentions MPEG-V"));
  assert.ok(shown(false).includes("only happens when the message mentions MPEG-V"));
});
