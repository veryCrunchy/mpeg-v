/**
 * Discord's webhook events about the app being installed and removed, kept as
 * rows of the CMS's science_installs collection, next to the server installs
 * the bot records itself.
 */

export interface InstallRow {
  is_install: boolean;
  is_user: boolean;
  user_id: string;
}

const discordId = (value: unknown) =>
  typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) ? value : undefined;

/**
 * The row an event stands for. Undefined for everything that is not kept:
 * other events, and an install to a server, which the bot records when it
 * joins, with the server's ID.
 *
 * APPLICATION_DEAUTHORIZED says that an account withdrew the app's access. It
 * does not say whether that account had installed the app, so it is kept as
 * it comes: an account that took the app away.
 */
export function installRow(event: unknown): InstallRow | undefined {
  if (!event || typeof event !== "object") return undefined;
  const { type, data } = event as { type?: unknown; data?: unknown };
  const details = (data && typeof data === "object" ? data : {}) as {
    integration_type?: unknown;
    user?: { id?: unknown };
  };
  const user = discordId(details.user?.id);
  if (!user) return undefined;
  if (type === "APPLICATION_AUTHORIZED" && details.integration_type === 1) {
    return { is_install: true, is_user: true, user_id: user };
  }
  if (type === "APPLICATION_DEAUTHORIZED") {
    return { is_install: false, is_user: true, user_id: user };
  }
  return undefined;
}

/** Writes one row to the CMS. Answers whether it was kept; never throws. */
export async function keepInstall(
  row: InstallRow,
  env: { api?: string; token?: string } = {
    api: Deno.env.get("API"),
    token: Deno.env.get("CMS_TOKEN"),
  },
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const base = env.api?.trim(), token = env.token?.trim();
  if (!base || !token) {
    console.error(
      "An install event was not recorded: API and CMS_TOKEN are not both set.",
    );
    return false;
  }
  try {
    const response = await fetcher(
      `${base.replace(/\/+$/, "")}/items/science_installs`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(10_000),
      },
    );
    await response.body?.cancel();
    if (!response.ok) {
      console.error(
        `An install event was not recorded: the CMS answered ${response.status}.`,
      );
    }
    return response.ok;
  } catch (error) {
    console.error(
      `An install event was not recorded: ${
        error instanceof Error ? error.message : "unknown error"
      }`,
    );
    return false;
  }
}
