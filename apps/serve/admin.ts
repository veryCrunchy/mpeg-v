import { settingsStore, storeConfig } from "./settings.ts";
import { addBlock, type OwnerScope } from "./settingsStore.ts";
import { shareAdmin, shareUsage } from "./shareAdmin.ts";

const usage = `Manage who may use the bot. Works while the worker is running.

  deno task admin block <user|server> <id> [reason]
  deno task admin unblock <user|server> <id>
  deno task admin blocks

Shared files: what is stored, what was reported, and taking one down.

${shareUsage}`;

// Operates on the configured settings store without connecting to Discord.
if (import.meta.main) {
  // Shared files are not in the settings store; they have commands of their own.
  if (await shareAdmin(Deno.args)) Deno.exit(0);
  const [command, kind, id, ...reason] = Deno.args;
  const scope = { user: "user", server: "guild", guild: "guild" }[kind ?? ""] as
    | OwnerScope
    | undefined;
  try {
    const config = storeConfig(), store = settingsStore();
    // The worker reads a shared SQLite file directly, but remembers what the
    // CMS answered for a short while.
    const effect = config.kind === "sqlite" || !config.cacheSeconds
      ? "It takes effect immediately."
      : `The running worker applies it within ${config.cacheSeconds} seconds.`;
    try {
      if (command === "blocks") {
        const list = await store.listBlocks();
        for (const block of list) {
          console.log(
            `${block.scope === "guild" ? "server" : "user"} ${block.id}  ${
              new Date(block.createdAt).toISOString().slice(0, 10)
            }  ${block.reason || "(no reason)"}`,
          );
        }
        if (!list.length) console.log("Nobody is blocked.");
      } else if (command === "block" && scope && id) {
        const block = await addBlock(store, scope, id, reason.join(" "));
        console.log(`Blocked ${kind} ${block.id}. ${effect}`);
      } else if (command === "unblock" && scope && id) {
        console.log(
          await store.removeBlock(scope, id)
            ? `Unblocked ${kind} ${id}. ${effect}`
            : `${kind} ${id} was not blocked.`,
        );
      } else {
        console.log(usage);
        Deno.exitCode = command ? 1 : 0;
      }
    } finally {
      store.close();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Command failed.");
    Deno.exitCode = 1;
  }
}
