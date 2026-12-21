import { type BlockScope, BlockStore } from "./blockStore.ts";
import { preferencesStore } from "./preferencesStore.ts";

const usage = `Manage who may use the bot. Works while the worker is running.

  deno task admin block <user|server> <id> [reason]
  deno task admin unblock <user|server> <id>
  deno task admin blocks`;

// Operates on the configured settings database without connecting to Discord.
if (import.meta.main) {
  const [command, kind, id, ...reason] = Deno.args;
  const scope = { user: "user", server: "guild", guild: "guild" }[kind ?? ""] as
    | BlockScope
    | undefined;
  try {
    const database = preferencesStore();
    try {
      const blocks = new BlockStore(database);
      if (command === "blocks") {
        const list = blocks.list();
        for (const block of list) {
          console.log(
            `${block.scope === "guild" ? "server" : "user"} ${block.id}  ${
              new Date(block.createdAt).toISOString().slice(0, 10)
            }  ${block.reason || "(no reason)"}`,
          );
        }
        if (!list.length) console.log("Nobody is blocked.");
      } else if (command === "block" && scope && id) {
        const block = blocks.add(scope, id, reason.join(" "));
        console.log(`Blocked ${kind} ${block.id}. It takes effect immediately.`);
      } else if (command === "unblock" && scope && id) {
        console.log(
          blocks.remove(scope, id)
            ? `Unblocked ${kind} ${id}.`
            : `${kind} ${id} was not blocked.`,
        );
      } else {
        console.log(usage);
        Deno.exitCode = command ? 1 : 0;
      }
    } finally {
      database.close();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Command failed.");
    Deno.exitCode = 1;
  }
}
