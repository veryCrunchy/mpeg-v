import { togetherHub } from "../../utils/togetherAccess";
import { togetherSocket } from "../../utils/togetherSocket";

/** The WebSocket of a shared room. Opened with a ticket from `/api/together/ticket`. */
export default defineWebSocketHandler(
  togetherSocket(() => togetherHub(useRuntimeConfig())),
);
