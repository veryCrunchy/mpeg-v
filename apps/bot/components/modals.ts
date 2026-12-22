import { ModalCommand, type ModalContext } from "seyfert";
import { ownId } from "utils/customId.ts";
import { dispatch, modalRoutes } from "utils/routes.ts";

export default class Modals extends ModalCommand {
  override customId = ownId;
  override run(ctx: ModalContext) {
    return dispatch(modalRoutes, ctx);
  }
}
