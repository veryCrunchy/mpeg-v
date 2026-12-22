import { flushKept } from "../utils/togetherKeeping";

// Boards and documents not yet saved into their message are saved before the
// server stops, so a restart does not cost anyone their last changes.
export default defineNitroPlugin((nitro) => {
  nitro.hooks.hook("close", () => flushKept());
});
