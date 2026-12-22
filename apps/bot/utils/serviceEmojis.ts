import type { APIMessageComponentEmoji } from "seyfert/lib/types/index.js";
import {
  serviceOrder,
  type SongService,
} from "../../web/utils/core/song.ts";

/**
 * The logos on the song card's link buttons. Discord only shows pictures on
 * buttons as emojis, so the bot keeps one emoji of its own for each service:
 * at start it looks at the emojis its application already has and uploads the
 * ones that are missing from `assets/emoji`. Until that has happened, and if
 * it fails, buttons simply have no logo.
 */
const PREFIX = "mv_";
const found = new Map<SongService, APIMessageComponentEmoji>();

interface Emoji {
  id?: string | null;
  name?: string | null;
}
/** The part of the library this needs, so tests can stand in for it. */
export interface EmojiStore {
  list(force?: boolean): Promise<Emoji[]>;
  create(
    body: { name: string; image: { type: "buffer"; data: Uint8Array } },
  ): Promise<Emoji>;
}

function keep(emojis: Emoji[]) {
  for (const emoji of emojis) {
    const service = serviceOrder.find((name) => `${PREFIX}${name}` === emoji.name);
    if (service && emoji.id) {
      found.set(service, { id: emoji.id, name: emoji.name! });
    }
  }
}
/** Makes sure every service has its emoji. Safe to call more than once. */
export async function prepareServiceEmojis(
  store: EmojiStore,
  read: (service: SongService) => Promise<Uint8Array> = (service) =>
    Deno.readFile(new URL(`../assets/emoji/${service}.png`, import.meta.url)),
  log: (message: string) => void = (message) => console.warn(message),
): Promise<void> {
  try {
    keep(await store.list(true));
    for (const service of serviceOrder) {
      if (found.has(service)) continue;
      try {
        keep([
          await store.create({
            name: `${PREFIX}${service}`,
            image: { type: "buffer", data: await read(service) },
          }),
        ]);
      } catch {
        // Another worker of this bot may have uploaded it a moment ago.
        keep(await store.list(true));
        if (!found.has(service)) {
          log(`The ${service} logo could not be uploaded as an emoji.`);
        }
      }
    }
  } catch {
    log("The link button logos could not be prepared.");
  }
}
/** The emoji for a service's button, once it is known. */
export const serviceEmoji = (service: SongService) => found.get(service);
/** For tests: forget what was prepared. */
export const forgetServiceEmojis = () => found.clear();
