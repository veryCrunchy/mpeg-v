import { Authorization } from "@mpeg-v/utils";
import { shareKeep } from "./shareKeep.ts";
import { ShareStore } from "./shareStore.ts";
import { shareLimits, shareSize } from "../web/utils/core/share.ts";

export const shareUsage = `  deno task admin shares
  deno task admin share remove <id>
  deno task admin reports`;

interface Overview {
  storedBytes: number;
  limits: { maxStoredBytes: number };
  files: {
    id: string;
    state: string;
    name: string;
    size: number;
    owner: { id: string };
    uploader?: { id: string };
    guildId?: string;
    requestId?: string;
    expiresAt?: number;
  }[];
  requests: {
    id: string;
    owner: { id: string };
    guildId?: string;
    closesAt: number;
    closed?: string;
  }[];
  reports: {
    at: string;
    shareId: string;
    reason: string;
    detail: string;
    reporterId?: string;
    uploaderId?: string;
  }[];
}
type Print = (line: string) => void;

/** Asks the running worker, so a removal takes effect at once. Undefined when none answers. */
async function worker<T>(path: string, method = "GET"): Promise<T | undefined> {
  if (!Authorization) return undefined;
  try {
    const response = await fetch(
      `http://127.0.0.1:${Deno.env.get("PORT") ?? 3000}/shares/admin${path}`,
      {
        method,
        headers: { Authorization },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (response.ok) return await response.json();
    await response.body?.cancel();
  } catch { /* No worker is listening here. */ }
  return undefined;
}
/** The store itself, for when no worker is running on this machine. */
async function direct<T>(work: (store: ShareStore) => Promise<T>): Promise<T> {
  const store = new ShareStore(
    shareKeep(),
    shareLimits((name) => Deno.env.get(name)),
  );
  try {
    await store.open();
    return await work(store);
  } finally {
    await store.settled();
    store.close();
  }
}
const day = (time: number) => new Date(time).toISOString().slice(0, 16) + "Z";

/**
 * The file-sharing part of `deno task admin`: what is stored, what was
 * reported, and taking a file or a request down. Returns false for any other
 * command.
 */
export async function shareAdmin(
  args: string[],
  print: Print = console.log,
): Promise<boolean> {
  const [command, action, id] = args;
  if (command === "share" && action === "remove" && id) {
    const answer = await worker<{ removed: string | null }>(`/${id}`, "DELETE");
    const removed = answer
      ? answer.removed
      : await direct((store) => store.takeDown(id));
    print(
      removed
        ? `Removed ${removed} ${id}.${
          answer ? "" : " No worker answered here, so it was removed from disk directly."
        }`
        : `Nothing is stored under ${id}.`,
    );
    return true;
  }
  if (command !== "shares" && command !== "reports") return false;
  const overview = await worker<Overview>("") ??
    await direct((store) => store.overview()) as Overview;
  if (command === "reports") {
    for (const report of overview.reports) {
      print(
        `${report.at.slice(0, 16)}Z  ${report.shareId}  ${report.reason}  by ${
          report.reporterId ?? "(not signed in)"
        }  uploader ${report.uploaderId ?? "?"}  ${report.detail}`,
      );
    }
    if (!overview.reports.length) print("Nothing was reported.");
    return true;
  }
  print(
    `${shareSize(overview.storedBytes)} of ${
      shareSize(overview.limits.maxStoredBytes)
    } in use.`,
  );
  for (const file of overview.files) {
    print(
      `file ${file.id}  ${file.state}  ${shareSize(file.size)}  ${
        file.expiresAt ? `until ${day(file.expiresAt)}` : "no file yet"
      }  owner ${file.owner.id}  uploader ${file.uploader?.id ?? "-"}  server ${
        file.guildId ?? "DM"
      }  ${file.name}`,
    );
  }
  for (const request of overview.requests) {
    print(
      `request ${request.id}  ${
        request.closed ? "closed" : `open until ${day(request.closesAt)}`
      }  owner ${request.owner.id}  server ${request.guildId ?? "DM"}`,
    );
  }
  if (!overview.files.length && !overview.requests.length) {
    print("Nothing is stored.");
  }
  return true;
}
