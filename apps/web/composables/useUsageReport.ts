import type { DeviceRun } from "~/utils/core/metrics";
import { readUsageChoice, worthReporting, writeUsageChoice } from "~/utils/usageChoice";

type Request = (path: string, method?: string, body?: unknown) => Promise<any>;

/**
 * Tells the server about finished runs of tools on this device, for a
 * signed-in account that has not switched that off. Nobody else is ever
 * reported: without a sign-in nothing is sent, and the account's choice is
 * asked for before the first report, so nothing about a run leaves a device
 * that knows it is off. The server checks the choice again on its side, and
 * drops a run sent by a browser that had not yet heard it was switched off
 * somewhere else.
 *
 * A report carries the tool, the kind of file, sizes and timings. Never a
 * file name and never content.
 */
export function useUsageReport(
  workspace: { connected: Ref<boolean>; api: Request },
  inActivity: () => boolean,
) {
  // The website's own sign-in. It is only restored here, never started.
  const account = useDiscordAccount();
  let quiet = false;

  function storage() {
    try {
      return localStorage;
    } catch {
      return undefined;
    }
  }
  /** The signed-in route to report through, or nothing where nobody is signed in. */
  async function request(): Promise<Request | undefined> {
    if (inActivity()) return workspace.connected.value ? workspace.api : undefined;
    // Set by the Settings and Stats pages once someone has signed in on this browser.
    if (storage()?.getItem("mpeg-v.signed-in") !== "1") return;
    if (!account.connected.value && !(await account.restore())) return;
    return account.api;
  }
  async function report(run: Omit<DeviceRun, "origin">) {
    const known = readUsageChoice(storage());
    if (quiet || !worthReporting(known)) return;
    try {
      const send = await request();
      if (!send) {
        // Signed out on the website: nothing more to try on this page.
        quiet = !inActivity();
        return;
      }
      if (!known?.on) {
        const choice = await send("/api/usage");
        writeUsageChoice(storage(), choice?.deviceTools === true);
        if (choice?.deviceTools !== true) return;
      }
      const answer = await send("/api/usage", "POST", {
        ...run,
        origin: inActivity() ? "activity" : "web",
      });
      writeUsageChoice(storage(), answer?.deviceTools === true);
    } catch {
      // Counting must never get in the way of the tool. Try again on the next run.
    }
  }
  return { report };
}
