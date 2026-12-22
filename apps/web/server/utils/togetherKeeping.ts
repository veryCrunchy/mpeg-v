import { readLimited } from "../../utils/core/streams";
import {
  type RoomCard,
  roomCard,
  savedFileUrl,
  type SavedFile,
} from "../../utils/core/messageRoom";
import { serviceJson } from "./service";
import { togetherHub } from "./togetherAccess";
import {
  createKeeper,
  type Keeper,
  type Keeping,
  type KeptTarget,
  type PutResult,
  type SavedUpload,
} from "./togetherKeep";

/** The parts of the runtime config that saving into Discord needs. */
export interface KeepingConfig {
  discordBotToken: string;
  preferencesUrl: string;
  preferencesToken: string;
  public: { discordClientId: string };
}

const API = "https://discord.com/api/v10";
const COMPONENTS_V2 = 1 << 15;

/**
 * Saves into the message a room belongs to. Where the bot is a member with
 * access to the channel it edits its own message. Elsewhere (private chats,
 * servers it was not added to) only the token of the command that posted the
 * message can, and Discord honours that for a quarter of an hour.
 */
export function discordKeeping(
  config: KeepingConfig,
  fetcher: typeof fetch = fetch,
): Keeping {
  /** Messages the bot's own token cannot edit. */
  const outside = new Set<string>();
  const noted = (target: KeptTarget) =>
    serviceJson<{ ended?: boolean; tokens?: string[] }>(
      config.preferencesUrl,
      config.preferencesToken,
      `/rooms/${target.id}`,
      "GET",
      undefined,
      fetcher,
    );
  async function edit(
    url: string,
    headers: Record<string, string>,
    card: RoomCard,
    files: SavedUpload[],
  ): Promise<PutResult | "closed"> {
    const form = new FormData();
    form.append(
      "payload_json",
      JSON.stringify({
        flags: COMPONENTS_V2,
        components: roomCard(card),
        allowed_mentions: { parse: [] },
        // Listing only the new files drops the ones from the save before.
        attachments: files.map((file, id) => ({ id, filename: file.name })),
      }),
    );
    files.forEach((file, index) =>
      form.append(
        `files[${index}]`,
        new Blob([new Uint8Array(file.bytes)], { type: file.type }),
        file.name,
      )
    );
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "PATCH",
        headers,
        body: form,
        signal: AbortSignal.timeout(45_000),
      });
    } catch {
      return "busy";
    }
    if (response.ok) {
      await response.body?.cancel();
      return "saved";
    }
    const code = Number((await response.json().catch(() => null))?.code);
    if (response.status === 429 || response.status >= 500) return "busy";
    if (code === 10008) return "gone";
    if (response.status === 413 || code === 40005) return "large";
    // No access from here: another way in may still work.
    if ([401, 403, 404].includes(response.status)) return "closed";
    console.warn(`Discord refused a room save with status ${response.status}.`);
    return "refused";
  }
  return {
    async fetch(file: SavedFile, most: number) {
      const url = savedFileUrl(file.url);
      if (!url) throw new Error("Not a Discord attachment.");
      const response = await fetcher(url, {
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error("The saved file is unavailable.");
      }
      return readLimited(response.body, most);
    },
    over: async (target) => (await noted(target)).ended === true,
    async put(target, card, files) {
      if (config.discordBotToken && !outside.has(target.id)) {
        const result = await edit(
          `${API}/channels/${target.channelId}/messages/${target.id}`,
          { Authorization: `Bot ${config.discordBotToken}` },
          card,
          files,
        );
        if (result !== "closed") return result;
        if (outside.size > 5000) outside.clear();
        outside.add(target.id);
      }
      let tokens: string[];
      try {
        tokens = (await noted(target)).tokens ?? [];
      } catch {
        return "busy";
      }
      for (const token of tokens) {
        if (!/^[\w.-]{20,400}$/.test(token)) continue;
        const result = await edit(
          `${API}/webhooks/${config.public.discordClientId}/${token}/messages/@original`,
          {},
          card,
          files,
        );
        if (result !== "closed") return result;
      }
      return "expired";
    },
  };
}

// Test machines only: a stand-in for the message, held in memory, so saving
// and reopening can be tried without Discord. Reached only through routes
// that answer 404 unless open rooms are switched on.

export interface TestMessage {
  card: RoomCard;
  files: SavedUpload[];
}
const testMessages = new Map<string, TestMessage>();
const testRefusals = new Map<string, PutResult>();
const testAddress = (id: string, name: string) => `kept:${id}/${name}`;
export const testKept = {
  message: (id: string) => testMessages.get(id),
  /** What a Join would list as the message's files. */
  saved: (id: string): SavedFile[] =>
    (testMessages.get(id)?.files ?? []).map((file) => ({
      url: testAddress(id, file.name),
      name: file.name,
      size: file.bytes.length,
    })),
  /** Makes saving answer as Discord would in a chat it can no longer edit. */
  refuse(id: string, result: PutResult | undefined) {
    if (result) testRefusals.set(id, result);
    else testRefusals.delete(id);
  },
  clear(id: string) {
    testMessages.delete(id);
    testRefusals.delete(id);
  },
};
const testKeeping: Keeping = {
  fetch(file, most) {
    const [, id, name] = file.url.match(/^kept:([\w-]+)\/(.+)$/) ?? [];
    const found = id && testMessages.get(id)?.files.find((item) => item.name === name);
    if (!found || found.bytes.length > most) {
      return Promise.reject(new Error("The saved file is unavailable."));
    }
    return Promise.resolve(found.bytes);
  },
  put(target, card, files) {
    const refusal = testRefusals.get(target.id);
    if (refusal) return Promise.resolve(refusal);
    if (testMessages.size > 200) testMessages.clear();
    testMessages.set(target.id, { card, files });
    return Promise.resolve("saved");
  },
  over: () => Promise.resolve(false),
};

let keeper: Keeper | undefined;
/** The one keeper of this server process. */
export function togetherKeeper(config: KeepingConfig): Keeper {
  if (keeper) return keeper;
  const discord = discordKeeping(config);
  keeper = createKeeper({
    hub: () => togetherHub(config),
    keeping: (target) => (target.verified ? discord : testKeeping),
  });
  return keeper;
}
/** Saves what is not in its message yet. For a server about to stop. */
export const flushKept = () => keeper?.flush() ?? Promise.resolve();
