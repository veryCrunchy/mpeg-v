import { config } from "seyfert";
import {
  intentsFor,
  messageContentGranted,
  setMessageContent,
} from "utils/intents.ts";
import { namesProduction } from "../web/utils/core/settingValue.ts";
const production = namesProduction(Deno.env.get("ENVIRONMENT"));
const token = Deno.env.get("CLIENT_TOKEN") ?? "";
// Asking for message content without having it is refused by Discord, so
// only what the application was granted is asked for.
const messageContent = await messageContentGranted(token);
setMessageContent(messageContent);
if (!messageContent) {
  console.warn(
    "Message content is not granted to this application: posted audio is only converted automatically when the message mentions the bot. Commands and the message menu work as usual.",
  );
}
export default config.bot({
  token,
  intents: intentsFor(messageContent),
  debug: !production,
  production,
  locations: {
    base: "",
    commands: "commands",
    components: "components",
    events: "events",
  },
});
