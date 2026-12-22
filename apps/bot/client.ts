import { ParseClient, WorkerAdapter, WorkerClient } from "seyfert";
import { handleError } from "utils/error.ts";
import { handleVoiceGatewayPayload } from "utils/voiceTranslation.ts";
import FileActivityEntry from "./activityEntry.ts";
import { entryPointOf, keepAs } from "utils/entryPoint.ts";
import { activityEnabled } from "utils/activity.ts";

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
// This will start the connection with the gateway and load commands, events, components and langs
await client.start();
try {
  const wanted = activityEnabled();
  console.info(
    wanted
      ? "The Activity is on: this bot provides its launch command."
      : "The Activity is off. Set DISCORD_ACTIVITY_ENABLED=true to turn it on.",
  );
  if (wanted) client.commands.entryPoint = new FileActivityEntry();
  else {
    // Discord refuses a command update that leaves out an Entry Point
    // command the application already has, so that one is kept as it is.
    const existing = entryPointOf(
      await client.proxy.applications(client.applicationId).commands.get(),
    );
    if (existing) {
      client.commands.entryPoint = keepAs(new FileActivityEntry(), existing);
    }
  }
  const activity = Boolean(client.commands.entryPoint);
  // The upload cache does not compare the entry point. Each mode keeps its
  // own cache and drops the other one, so switching modes always uploads.
  const caches = ["./commands.json", "./commands.activity.json"];
  await Deno.remove(caches[activity ? 0 : 1]).catch(() => {});
  await client.uploadCommands({ cachePath: caches[activity ? 1 : 0] });
} catch (error) {
  // The commands Discord already has keep working. A refused update must not
  // take the bot down with it.
  console.error(
    "Commands were not updated:",
    error instanceof Error ? error.message : error,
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
