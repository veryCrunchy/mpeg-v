import type { TableNames, TableSchemas } from "@mpeg-v/types";
import { BoostTierFileLimit } from "@mpeg-v/types";
const token = Deno.env.get("API_TOKEN")?.trim();
/** What the bot and the website's server show the worker, and what the worker checks. */
export const Authorization = token ? `Bearer ${token}` : "";
// The CMS has a token of its own. Where CMS_TOKEN is not set, API_TOKEN is
// shown to the CMS as well, as it was when one secret did both jobs.
const cmsToken = Deno.env.get("CMS_TOKEN")?.trim() || token;
/** What is shown to the CMS. */
export const CmsAuthorization = cmsToken ? `Bearer ${cmsToken}` : "";

export function isAuthorized(req: Request): boolean {
  return Boolean(Authorization) &&
    req.headers.get("Authorization") === Authorization;
}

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

    if (!response.ok) {
      throw new Error(`Failed to create ${item}: ${response.statusText}`);
    }
  } catch (e) {
    console.error(`Create ${item} Error:`, e);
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

    if (!response.ok) {
      throw new Error(`Failed to update ${item}/${id}: ${response.statusText}`);
    }
  } catch (e) {
    console.error(`Update ${item} Error:`, e);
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
