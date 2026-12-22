import { ParseClient, WorkerAdapter, WorkerClient } from "seyfert";
import { handleError } from "utils/error.ts";
import { handleVoiceGatewayPayload } from "utils/voiceTranslation.ts";
import FileActivityEntry from "./activityEntry.ts";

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
await client
  .start()
  .then(async () => {
    const activity = Deno.env.get("DISCORD_ACTIVITY_ENABLED") === "true";
    if (activity) client.commands.entryPoint = new FileActivityEntry();
    // The upload cache does not compare the entry point. Each mode keeps its
    // own cache and drops the other one, so switching modes always uploads.
    const caches = ["./commands.json", "./commands.activity.json"];
    await Deno.remove(caches[activity ? 0 : 1]).catch(() => {});
    return client.uploadCommands({ cachePath: caches[activity ? 1 : 0] });
  });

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
