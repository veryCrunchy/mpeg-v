import { strict as assert } from "node:assert";
import {
  type CommandApi,
  type CommandBody,
  describe,
  fingerprint,
  heldBack,
  type OnDiscord,
  reasonOf,
  syncCommands,
} from "utils/commandSync.ts";

/** Discord, as far as commands go: it refuses whatever `refuses` says no to. */
function discord(
  registered: OnDiscord[],
  refuses: {
    list?: (commands: CommandBody[]) => string | undefined;
    one?: (command: CommandBody) => string | undefined;
  } = {},
) {
  const calls: string[] = [];
  let next = 100;
  const refusal = (why: string) =>
    Object.assign(new Error("API_Bad Request_50240"), {
      metadata: {
        detail: `${why}\n[400 Bad Request] PUT /applications/1/commands`,
      },
    });
  const api: CommandApi = {
    list() {
      calls.push("list");
      return Promise.resolve(registered.map((command) => ({ ...command })));
    },
    replace(commands) {
      calls.push("replace");
      const why = refuses.list?.(commands);
      if (why) return Promise.reject(refusal(why));
      registered.splice(
        0,
        registered.length,
        ...commands.map((command) => ({
          id: command.id ?? String(next++),
          type: command.type ?? 1,
          name: command.name,
        })),
      );
      return Promise.resolve();
    },
    create(command) {
      calls.push(`create ${command.name}`);
      const why = refuses.one?.(command);
      if (why) return Promise.reject(refusal(why));
      registered.push({
        id: String(next++),
        type: command.type ?? 1,
        name: command.name,
      });
      return Promise.resolve();
    },
    edit(id, command) {
      calls.push(`edit ${id} ${command.name}`);
      const why = refuses.one?.(command);
      if (why) return Promise.reject(refusal(why));
      const existing = registered.find((item) => item.id === id);
      if (!existing) {
        return Promise.reject(refusal("Unknown application command"));
      }
      existing.name = command.name;
      return Promise.resolve();
    },
    remove(id) {
      calls.push(`remove ${id}`);
      const at = registered.findIndex((item) => item.id === id);
      registered.splice(at, 1);
      return Promise.resolve();
    },
  };
  return { api, calls, registered };
}

// What production had: the commands of an older version, and the Entry Point
// command Discord made by itself when Activities were switched on.
const older = (): OnDiscord[] => [
  { id: "1", type: 1, name: "activity" },
  { id: "2", type: 1, name: "generate" },
  { id: "3", type: 3, name: "Generate Video" },
  { id: "4", type: 1, name: "ping" },
  { id: "9", type: 4, name: "Launch" },
];
const wanted: CommandBody[] = [
  { type: 1, name: "activity", description: "Open the file workspace" },
  { type: 1, name: "generate", description: "Generate ..." },
  { type: 1, name: "share", description: "Share a large file" },
  { type: 3, name: "Generate Video" },
  { type: 3, name: "Open in MPEG-V" },
  { type: 4, name: "launch", handler: 1 },
];
const names = (commands: OnDiscord[]) =>
  commands.map((command) => `${command.type}:${command.name}`).sort();

Deno.test("the whole list goes up at once, and says which Entry Point command is meant", async () => {
  let sent: CommandBody[] = [];
  const { api, calls, registered } = discord(older(), {
    list: (commands) => (sent = commands, undefined),
  });
  const report = await syncCommands(api, wanted);

  assert.deepEqual(calls, ["list", "replace"]);
  assert.equal(report.way, "all at once");
  assert.deepEqual(report.added, ["/share", "Open in MPEG-V"]);
  assert.deepEqual(report.removed, ["/ping"]);
  assert.deepEqual(report.refused, []);
  // The command Discord made is the one being changed, not a second one.
  assert.equal(sent.find((command) => command.type === 4)?.id, "9");
  assert.equal(sent.find((command) => command.name === "share")?.id, undefined);
  assert.equal(registered.length, wanted.length);
  assert.deepEqual(describe(report), [
    "Commands on Discord: all 6 accepted.",
    "New: /share, Open in MPEG-V",
    "Removed: /ping",
  ]);
});

Deno.test("a refused list does not hold back the commands Discord would take", async () => {
  const why =
    "You cannot remove this app's Entry Point command in a bulk update operation. 50240";
  const { api, calls, registered } = discord(older(), {
    list: () => why,
    one: (command) =>
      command.type === 4 ? "Invalid Form Body 50035" : undefined,
  });
  const told: string[] = [];
  const report = await syncCommands(
    api,
    wanted,
    undefined,
    (line) => told.push(line),
  );

  assert.equal(report.way, "one at a time");
  // Said before the slow part starts, with Discord's reason.
  assert.equal(told.length, 1);
  assert.match(
    told[0],
    /^Discord refused the command list as a whole\. .* Discord's reason: You cannot remove this app's Entry Point command/,
  );
  assert.match(report.why ?? "", /Entry Point command in a bulk update/);
  assert.deepEqual(report.added, ["/share", "Open in MPEG-V"]);
  assert.deepEqual(report.removed, ["/ping"]);
  assert.equal(report.accepted, 5);
  assert.equal(report.refused.length, 1);
  assert.equal(report.refused[0].name, "launch (Activity entry)");
  assert.match(report.refused[0].why, /Invalid Form Body 50035/);
  // Everything new is there, what is gone is gone, and the Entry Point
  // command Discord would not have changed is still the one it was.
  assert.deepEqual(names(registered), [
    "1:activity",
    "1:generate",
    "1:share",
    "3:Generate Video",
    "3:Open in MPEG-V",
    "4:Launch",
  ]);
  assert.deepEqual(calls, [
    "list",
    "replace",
    "edit 1 activity",
    "edit 2 generate",
    "create share",
    "edit 3 Generate Video",
    "create Open in MPEG-V",
    "edit 9 launch",
    "remove 4",
  ]);
  assert.deepEqual(describe(report).slice(0, 3), [
    "Commands on Discord: 5 of 6 accepted, sent one at a time.",
    "New: /share, Open in MPEG-V",
    "Removed: /ping",
  ]);
  assert.match(
    describe(report)[3],
    /^Not accepted: launch \(Activity entry\)\. Discord's reason: Invalid Form Body 50035/,
  );
});

Deno.test("an Entry Point command of another name is changed in place when sent on its own", async () => {
  const { api, registered } = discord(older(), { list: () => "refused" });
  const report = await syncCommands(api, wanted);
  assert.deepEqual(report.refused, []);
  assert.equal(report.accepted, 6);
  assert.deepEqual(registered.find((command) => command.type === 4), {
    id: "9",
    type: 4,
    name: "launch",
  });
});

Deno.test("an Entry Point command the bot does not send is never taken away", async () => {
  const { api, calls, registered } = discord(older(), {
    list: () => "refused",
  });
  await syncCommands(api, wanted.filter((command) => command.type !== 4));
  assert.ok(registered.some((command) => command.type === 4));
  assert.ok(!calls.includes("remove 9"));
});

Deno.test("a remembered list saves the upload only while Discord really has every command", async () => {
  const now = await fingerprint("1", wanted);
  const full = (): OnDiscord[] =>
    wanted.map((command, index) => ({
      id: String(index + 1),
      type: command.type,
      name: command.name,
    }));

  const same = discord(full());
  const unchanged = await syncCommands(same.api, wanted, { sent: now, now });
  assert.equal(unchanged.way, "unchanged");
  assert.deepEqual(same.calls, ["list"]);
  assert.deepEqual(describe(unchanged), [
    "Commands on Discord are up to date: 6.",
  ]);

  // Remembered as sent, but one is not there: it is sent again.
  const missing = discord(full().filter((command) => command.name !== "share"));
  const fixed = await syncCommands(missing.api, wanted, { sent: now, now });
  assert.equal(fixed.way, "all at once");
  assert.deepEqual(fixed.added, ["/share"]);

  // A changed list, or nothing remembered, is always sent.
  const changed = discord(full());
  assert.equal(
    (await syncCommands(changed.api, wanted, { sent: "older", now })).way,
    "all at once",
  );
  assert.equal(
    (await syncCommands(discord(full()).api, wanted)).way,
    "all at once",
  );
  // The same commands on another application are another list.
  assert.notEqual(await fingerprint("2", wanted), now);
});

Deno.test("the list is still sent when the commands Discord has cannot be read", async () => {
  const { api, calls } = discord([]);
  api.list = () => Promise.reject(new Error("timed out"));
  const report = await syncCommands(api, wanted);
  assert.equal(report.way, "all at once");
  assert.deepEqual(calls, ["replace"]);

  const refusing = discord([], { list: () => "Missing Access 50001" });
  refusing.api.list = () => Promise.reject(new Error("timed out"));
  await assert.rejects(
    () => syncCommands(refusing.api, wanted),
    /Missing Access 50001/,
  );
});

Deno.test("a refusal is reported in Discord's words, on one line", () => {
  const error = Object.assign(new Error("API_Bad Request_50035"), {
    metadata: {
      detail:
        "Invalid Form Body 50035\n[400 Bad Request] PUT /applications/1/commands\n4.name [APPLICATION_COMMAND_INVALID_NAME]: Command name is invalid",
    },
  });
  assert.equal(
    reasonOf(error),
    "Invalid Form Body 50035 | [400 Bad Request] PUT /applications/1/commands | 4.name [APPLICATION_COMMAND_INVALID_NAME]: Command name is invalid",
  );
  assert.equal(reasonOf(new Error("timed out")), "timed out");
  assert.equal(reasonOf("no"), "no");
});

Deno.test("a command update Discord holds back says so, with how long and why", async () => {
  const held = (
    url: string,
    body: string,
    headers: Record<string, string> = {},
  ) =>
    heldBack({
      url,
      headers: new Headers(headers),
      text: () => Promise.resolve(body),
    });
  assert.equal(
    await held(
      "https://discord.com/api/v10/applications/1078035315568164874/commands",
      JSON.stringify({
        message:
          "Max number of daily application command creates has been reached (200)",
        code: 30034,
        retry_after: 41234.5,
      }),
    ),
    "Discord is holding back the command update for 11.5 h. It is sent again by itself after that. Discord's reason: Max number of daily application command creates has been reached (200) 30034",
  );
  assert.match(
    await held(
      "https://discord.com/api/v10/applications/1/commands/22",
      JSON.stringify({
        message: "You are being rate limited.",
        retry_after: 4.2,
      }),
    ) ?? "",
    /for 5 s\. .*You are being rate limited\.$/,
  );
  assert.match(
    await held(
      "https://discord.com/api/v10/applications/1/commands",
      "slow down",
      {
        "retry-after": "600",
      },
    ) ?? "",
    /for 10 min\. .*Discord's reason: slow down$/,
  );
  // Other requests are none of its business, and their addresses stay out of the log.
  assert.equal(
    await held("https://discord.com/api/v10/webhooks/1/secret-token", "{}"),
    undefined,
  );
  assert.equal(
    await held(
      "https://discord.com/api/v10/applications/1/guilds/2/commands",
      "{}",
    ),
    undefined,
  );
});
