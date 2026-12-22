import { ComponentCommand, type ComponentContext } from "seyfert";
import { ownId } from "utils/customId.ts";
import { dispatch, buttonRoutes } from "utils/routes.ts";

export default class Buttons extends ComponentCommand {
  override componentType = "Button" as const;
  override customId = ownId;
  override run(ctx: ComponentContext<"Button">) {
    return dispatch(buttonRoutes, ctx);
  }
}
