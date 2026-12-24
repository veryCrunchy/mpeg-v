import { CmsAuthorization } from "@mpeg-v/utils";
import { settingValue } from "../web/utils/core/settingValue.ts";
import { cachedStore } from "./cachedStore.ts";
import { CmsSettingsStore } from "./cmsStore.ts";
import { type SettingsStore, unavailable } from "./settingsStore.ts";
import { sqlitePath, SqliteSettingsStore } from "./sqliteStore.ts";

export interface StoreConfig {
  kind: "cms" | "sqlite";
  /** How long the worker reuses what the CMS answered. 0 asks every time. */
  cacheSeconds: number;
}
/**
 * Decides where settings live. SETTINGS_STORE names the store; left empty,
 * it is the CMS when API and CMS_TOKEN are both set and SQLite otherwise.
 * Throws a message meant for the operator when the choice cannot work.
 */
export function storeConfig(
  env = {
    store: Deno.env.get("SETTINGS_STORE"),
    cache: Deno.env.get("SETTINGS_CACHE_SECONDS"),
    cms: Boolean(Deno.env.get("API")?.trim() && CmsAuthorization),
  },
): StoreConfig {
  const choice = settingValue(env.store).toLowerCase();
  if (choice && choice !== "cms" && choice !== "sqlite") {
    throw new Error(
      `SETTINGS_STORE must be "cms" or "sqlite", not "${
        settingValue(env.store)
      }".`,
    );
  }
  if (choice === "cms" && !env.cms) {
    throw new Error("SETTINGS_STORE=cms needs both API and CMS_TOKEN.");
  }
  const cache = settingValue(env.cache);
  const seconds = cache ? Number(cache) : 30;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 3600) {
    throw new Error(
      "SETTINGS_CACHE_SECONDS must be a number of seconds from 0 to 3600.",
    );
  }
  return {
    kind: (choice || (env.cms ? "cms" : "sqlite")) as StoreConfig["kind"],
    cacheSeconds: seconds,
  };
}

let store: SettingsStore | undefined;
/** The configured store, opened on first use and shared by the whole worker. */
export function settingsStore(): SettingsStore {
  if (!store) {
    try {
      const config = storeConfig();
      store = config.kind === "cms"
        // Only the remote store is cached. SQLite answers in microseconds,
        // and other processes (the admin command) write the same file.
        ? cachedStore(
          new CmsSettingsStore({
            base: Deno.env.get("API")!,
            authorization: CmsAuthorization,
          }),
          { ttl: config.cacheSeconds * 1000 },
        )
        : new SqliteSettingsStore(sqlitePath());
    } catch (error) {
      console.error(
        "Settings store could not be opened:",
        error instanceof Error ? error.message : "unknown error",
      );
      throw unavailable();
    }
  }
  return store;
}
