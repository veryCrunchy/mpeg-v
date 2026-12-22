import { ComponentCommand, type ComponentContext } from "seyfert";
import { ownId } from "utils/customId.ts";
import { dispatch, menuRoutes } from "utils/routes.ts";

export default class MenuItems extends ComponentCommand {
  override componentType = "MenuActionItem" as const;
  override customId = ownId;
  override run(ctx: ComponentContext<"MenuActionItem">) {
    return dispatch(menuRoutes, ctx);
  }
}
