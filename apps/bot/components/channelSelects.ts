import { ComponentCommand, type ComponentContext } from "seyfert";
import { ownId } from "utils/customId.ts";
import { dispatch, channelRoutes } from "utils/routes.ts";

export default class ChannelSelects extends ComponentCommand {
  override componentType = "ChannelSelect" as const;
  override customId = ownId;
  override run(ctx: ComponentContext<"ChannelSelect">) {
    return dispatch(channelRoutes, ctx);
  }
}
