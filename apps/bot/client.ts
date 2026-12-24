import {
  IgnoreCommand,
  ParseClient,
  WorkerAdapter,
  WorkerClient,
} from "seyfert";
import { handleError } from "utils/error.ts";
import { handleVoiceGatewayPayload } from "utils/voiceTranslation.ts";
import FileActivityEntry from "./activityEntry.ts";
import { entryPointOf, keepAs } from "utils/entryPoint.ts";
import { activityEnabled } from "utils/activity.ts";
import {
  type CommandBody,
  DailyLimit,
  describe,
  fingerprint,
  heldBack,
  howLong,
  nextTry,
  reasonOf,
  syncCommands,
} from "utils/commandSync.ts";
import { reportError } from "utils/errors.ts";

const client = new WorkerClient({
  handlePayload(_shardId, packet) {
    handleVoiceGatewayPayload(packet);
  },
  commands: {
    // No text prefix: every command is a slash or menu command, so the bot
    // never has to read what people type.
    // deferReplyResponse: (ctx) => ({
    //   content: "Please wait, processing your request...",
    // }),
    defaults: {
      onRunError(ctx, error) {
        return handleError(ctx, error)
      }
    }
  },
  // Buttons, menus and modals report failures the same way commands do.
  components: {
    defaults: {
      onRunError(ctx, error) {
        return handleError(ctx, error)
      }
    }
  },
  modals: {
    defaults: {
      onRunError(ctx, error) {
        return handleError(ctx, error)
      }
    }
  },
});

client.setServices({
  cache: {
    adapter: new WorkerAdapter(client.workerData),
  },
});
// Tries in a row that put no new command on Discord, while its daily limit
// holds. Declared before the first registration below, which runs while this
// file is still loading and would not find it further down.
let stalled = 0;
// This will start the connection with the gateway and load commands, events, components and langs
await client.start();
try {
  const provided = activityEnabled();
  if (provided) client.commands.entryPoint = new FileActivityEntry();
  else {
    // Discord refuses a command update that leaves out an Entry Point
    // command the application already has, so that one is kept as it is.
    const existing = entryPointOf(
      await client.proxy.applications(client.applicationId).commands.get()
        .catch(() => undefined),
    );
    if (existing) {
      client.commands.entryPoint = keepAs(new FileActivityEntry(), existing);
    }
  }
  // Every worker answers the commands. One of them is enough to register them.
  if (client.workerId === 0) {
    console.info(
      provided
        ? "The Activity is on: this bot provides its launch command."
        : "The Activity is off. Set DISCORD_ACTIVITY_ENABLED=true to turn it on.",
    );
    await registerCommands();
  }
} catch (error) {
  // The commands Discord already has keep working. A refused update must not
  // take the bot down with it.
  console.error("Commands were not updated:", reasonOf(error));
  reportError("command update", error);
}
// What nobody caught is kept for the error log. What happens to the worker
// after it is left as it was.
globalThis.addEventListener("unhandledrejection", (event) => {
  reportError("unhandled rejection", event.reason);
});
globalThis.addEventListener("error", (event) => {
  reportError("uncaught error", event.error ?? event.message);
});

async function registerCommands(missingOnly = false) {
  // One request at a time is under way here, and this is how it is given up.
  let request: AbortController | undefined;
  client.rest.onRatelimit = async (response) => {
    const held = await heldBack(response);
    if (!held) return;
    // The client would wait the few minutes Discord names and ask again, for
    // good: asking is what keeps this limit in place. The request ends here.
    if (held.daily) request?.abort(new DailyLimit(held.seconds));
    else console.error(held.line);
  };
  const send = <T>(call: (signal: AbortSignal) => Promise<T>) => {
    request = new AbortController();
    return call(request.signal);
  };
  const commands = client.proxy.applications(client.applicationId).commands;
  const wanted = [
    ...client.commands.values.filter((command) =>
      !("ignore" in command && command.ignore === IgnoreCommand.Slash) &&
      !command.guildId?.length
    ),
    ...(client.commands.entryPoint ? [client.commands.entryPoint] : []),
  ].map((command) => command.toJSON() as unknown as CommandBody);
  // Remembering the last accepted list saves a request on a restart. What
  // Discord really has is read either way, so it can never hide a missing one.
  const memory = "./commands.json";
  await Deno.remove("./commands.activity.json").catch(() => {});
  const now = await fingerprint(client.applicationId, wanted);
  const sent = await Deno.readTextFile(memory).then(
    (text) => JSON.parse(text).sent as string | undefined,
    () => undefined,
  );
  // The client waits for Discord without a word. A wait this long gets one.
  const slow = setTimeout(
    () =>
      console.error(
        "The command update has had no answer from Discord for 3 minutes and is still waiting. A rate limit is the usual cause.",
      ),
    180_000,
  );
  const report = await syncCommands(
    {
      list: () => commands.get(),
      replace: (body) =>
        send((signal) => commands.put({ body: body as never, signal })),
      create: (body) =>
        send((signal) => commands.post({ body: body as never, signal })),
      edit: (id, body) => commands(id).patch({ body: body as never }),
      remove: (id) => commands(id).delete(),
    },
    wanted,
    { sent, now },
    (line) => console.error(line),
    missingOnly,
  ).finally(() => clearTimeout(slow));
  const failed = Boolean(report.why) || report.accepted < report.total ||
    report.refused.length > 0;
  for (const line of describe(report)) {
    if (failed) console.error(line);
    else console.info(line);
  }
  if (report.way === "all at once" && !failed && !missingOnly) {
    await Deno.writeTextFile(memory, JSON.stringify({ sent: now })).catch(
      () => {},
    );
  }
  if (!report.waiting.length) return;
  stalled = report.added.length ? 0 : stalled + 1;
  const wait = nextTry(stalled, report.limitSeconds);
  console.error(`The next try is in ${howLong(wait)}.`);
  setTimeout(
    () =>
      registerCommands(true).catch((error) =>
        console.error("Commands were not updated:", reasonOf(error))
      ),
    wait * 1000,
  );
}

Deno.env.set("START_TIME", Date.now().toString());

declare module "seyfert" {
  interface SeyfertRegistry {
    client: ParseClient<WorkerClient<true>>;
  }
  interface ExtendedRC {
    production: boolean;
  }

  interface InternalOptions {
    asyncCache: true // because you are using WorkerAdapter
  }
}
