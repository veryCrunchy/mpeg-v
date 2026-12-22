import { Declare } from "seyfert";
import { ApplicationCommandType } from "seyfert/lib/types/index.js";
import { GenerateVideoBase } from "./Base.ts";

@Declare({
  name: "Generate Video",
  integrationTypes: ["GuildInstall", "UserInstall"],
  contexts: ["Guild", "BotDM", "PrivateChannel"],
  type: ApplicationCommandType.Message,
})
export default class GenerateVideoPublic extends GenerateVideoBase {}
