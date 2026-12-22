import { ComponentCommand, type ComponentContext } from "seyfert";
import { ownId } from "utils/customId.ts";
import { dispatch, selectRoutes } from "utils/routes.ts";

export default class Selects extends ComponentCommand {
  override componentType = "StringSelect" as const;
  override customId = ownId;
  override run(ctx: ComponentContext<"StringSelect">) {
    return dispatch(selectRoutes, ctx);
  }
}
