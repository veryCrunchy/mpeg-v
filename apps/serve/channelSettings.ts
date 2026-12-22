import { isAuthorized } from "@mpeg-v/utils";
import { validateGuildChannelChanges } from "../web/utils/core/channelSettings.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { settingsStore } from "./settings.ts";
import {
  addBlock,
  type OwnerScope,
  type SettingsStore,
} from "./settingsStore.ts";

const headers = { "Cache-Control": "no-store" };
function denied() {
  return new Response(null, { status: 401, headers });
}
function failure(error: unknown) {
  return errorResponse(
    error instanceof HttpError ? error : new HttpError(
      503,
      "Saved settings are unavailable. Please try again later.",
    ),
  );
}

/** Internal route. The bot and web backends enforce who may change a server. */
export async function handleChannelSettings(
  req: Request,
  getStore: () => SettingsStore = settingsStore,
  authorized = isAuthorized,
): Promise<Response> {
  if (!authorized(req)) return denied();
  try {
    const match = new URL(req.url).pathname.match(
      /^\/channel-settings\/([1-9]\d{0,19})$/,
    );
    if (!match) throw new HttpError(404, "Settings not found.");
    if (req.method !== "GET" && req.method !== "PATCH") {
      throw new HttpError(405, "Unsupported settings method.");
    }
    let changes;
    if (req.method === "PATCH") {
      try {
        changes = validateGuildChannelChanges((await readJson(req))?.changes);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, (error as Error).message);
      }
    }
    const store = getStore();
    return Response.json(
      changes
        ? await store.patchChannelRules(match[1]!, changes)
        : await store.getChannelRules(match[1]!),
      { headers },
    );
  } catch (error) {
    return failure(error);
  }
}

/** Internal route for the operator: list, add and lift blocks. */
export async function handleBlocks(
  req: Request,
  getStore: () => SettingsStore = settingsStore,
  authorized = isAuthorized,
): Promise<Response> {
  if (!authorized(req)) return denied();
  try {
    const path = new URL(req.url).pathname;
    const store = getStore();
    if (path === "/blocks") {
      if (req.method !== "GET") throw new HttpError(405, "Unsupported method.");
      return Response.json({ blocks: await store.listBlocks() }, { headers });
    }
    const match = path.match(/^\/blocks\/(user|guild)\/([1-9]\d{0,19})$/);
    if (!match) throw new HttpError(404, "Block not found.");
    const scope = match[1] as OwnerScope, id = match[2]!;
    if (req.method === "GET") {
      const block = await store.getBlock(scope, id);
      return Response.json({ blocked: Boolean(block), block: block ?? null }, {
        headers,
      });
    }
    if (req.method === "PUT") {
      const body = req.body ? await readJson(req) : {};
      return Response.json({
        block: await addBlock(store, scope, id, body?.reason),
      }, { headers });
    }
    if (req.method === "DELETE") {
      return Response.json({ removed: await store.removeBlock(scope, id) }, {
        headers,
      });
    }
    throw new HttpError(405, "Unsupported method.");
  } catch (error) {
    return failure(error);
  }
}
