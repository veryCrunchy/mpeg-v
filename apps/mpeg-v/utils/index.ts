import type { TableNames, TableSchemas } from "@mpeg-v/types";
import { BoostTierFileLimit } from "@mpeg-v/types";
const token = Deno.env.get("API_TOKEN")?.trim();
/** What the bot and the website's server show the worker, and what the worker checks. */
export const Authorization = token ? `Bearer ${token}` : "";
// The CMS has a token of its own. Where CMS_TOKEN is not set, API_TOKEN is
// shown to the CMS as well, as it was when one secret did both jobs.
const ownCmsToken = Deno.env.get("CMS_TOKEN")?.trim();
const cmsToken = ownCmsToken || token;
/** What is shown to the CMS. */
export const CmsAuthorization = cmsToken ? `Bearer ${cmsToken}` : "";

export function isAuthorized(req: Request): boolean {
  return Boolean(Authorization) &&
    req.headers.get("Authorization") === Authorization;
}

/** One line for the log when the CMS does not take a record, with what to change. */
export function cmsRefusal(
  what: string,
  status: number,
  hasOwnToken = Boolean(ownCmsToken),
): string {
  const hint = status === 401
    ? hasOwnToken
      ? " It does not accept CMS_TOKEN: check that it is the CMS access token."
      : " CMS_TOKEN is not set here, so API_TOKEN was sent, and the CMS does not know it. Set CMS_TOKEN to the CMS access token."
    : status === 403
    ? " The CMS token is not allowed to do this: give its role the permission."
    : "";
  return `${what}: the CMS answered ${status}.${hint}`;
}
const problem = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export async function createItem<T extends TableNames>(
  item: T,
  items: TableSchemas[T],
): Promise<void> {
  try {
    const response = await fetch(`${Deno.env.get("API")}/items/${item}`, {
      method: "POST",
      headers: {
        Authorization: CmsAuthorization,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(items),
    });

    await response.body?.cancel();
    if (!response.ok) {
      console.error(cmsRefusal(`${item} was not recorded`, response.status));
    }
  } catch (e) {
    console.error(`${item} was not recorded: ${problem(e)}`);
  }
}

export async function updateItem<T extends TableNames>(
  item: T,
  id: string,
  fields: Partial<TableSchemas[T]>,
): Promise<void> {
  try {
    const response = await fetch(`${Deno.env.get("API")}/items/${item}/${id}`, {
      method: "PATCH",
      headers: {
        Authorization: CmsAuthorization,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(fields),
    });

    await response.body?.cancel();
    if (!response.ok) {
      console.error(cmsRefusal(`${item} was not updated`, response.status));
    }
  } catch (e) {
    console.error(`${item} was not updated: ${problem(e)}`);
  }
}

export const determineSizeLimit = (boostTier: number): number => {
  const tiers = [
    BoostTierFileLimit.Default,
    BoostTierFileLimit.Default,
    BoostTierFileLimit.Tier2,
    BoostTierFileLimit.Tier3,
  ];
  return tiers[boostTier] ?? BoostTierFileLimit.Default;
};
