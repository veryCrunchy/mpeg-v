import type { InjectionKey } from "vue";

export interface AdminProfile {
  name: string;
  handle?: string;
  image?: string;
  members?: number;
  ownerId?: string;
  bot?: boolean;
}
export type AdminTab = "overview" | "usage" | "growth" | "misuse" | "files" | "errors";
export interface AdminWorkspace {
  // deno-lint-ignore no-explicit-any
  api: (path: string, method?: string, body?: unknown) => Promise<any>;
  names: { users: Record<string, AdminProfile>; guilds: Record<string, AdminProfile> };
  /** Asks for the names of these IDs, once each. */
  want: (users: (string | undefined)[], guilds?: (string | undefined)[]) => void;
  /** Opens everything known about one account or server. */
  inspect: (scope: "user" | "guild", id: string) => void;
  go: (tab: AdminTab) => void;
}
const key: InjectionKey<AdminWorkspace> = Symbol("admin workspace");

/** Sets the workspace up for the tabs below the admin page. */
export function provideAdminWorkspace(
  api: AdminWorkspace["api"],
  inspect: AdminWorkspace["inspect"],
  go: AdminWorkspace["go"],
): AdminWorkspace {
  const names = reactive<AdminWorkspace["names"]>({ users: {}, guilds: {} });
  const asked = { users: new Set<string>(), guilds: new Set<string>() };
  const waiting = { users: new Set<string>(), guilds: new Set<string>() };
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function fetchNames() {
    timer = undefined;
    const users = [...waiting.users], guilds = [...waiting.guilds];
    waiting.users.clear(); waiting.guilds.clear();
    // A page of IDs at a time, so that no single request is long.
    for (let index = 0; index < Math.max(users.length, guilds.length); index += 40) {
      const query = new URLSearchParams({
        users: users.slice(index, index + 40).join(","),
        guilds: guilds.slice(index, index + 40).join(","),
      });
      try {
        const found = await api(`/api/admin/names?${query}`);
        Object.assign(names.users, found.users);
        Object.assign(names.guilds, found.guilds);
      } catch { /* The IDs stay as they are. */ }
    }
  }
  function want(users: (string | undefined)[], guilds: (string | undefined)[] = []) {
    for (const [kind, ids] of [["users", users], ["guilds", guilds]] as const) {
      for (const id of ids) {
        if (!id || asked[kind].has(id)) continue;
        asked[kind].add(id);
        waiting[kind].add(id);
      }
    }
    if (!timer && (waiting.users.size || waiting.guilds.size)) timer = setTimeout(fetchNames, 60);
  }
  onBeforeUnmount(() => clearTimeout(timer));
  const workspace = { api, names, want, inspect, go };
  provide(key, workspace);
  return workspace;
}
export function useAdminWorkspace(): AdminWorkspace {
  const workspace = inject(key);
  if (!workspace) throw new Error("The admin workspace is not set up here.");
  return workspace;
}
