import { openRoomsAllowed } from "../../utils/togetherAccess";

/** Tells the page whether rooms by name are switched on here. Nothing else is revealed. */
export default defineEventHandler((event) => {
  setHeader(event, "Cache-Control", "no-store");
  return { open: openRoomsAllowed() };
});
