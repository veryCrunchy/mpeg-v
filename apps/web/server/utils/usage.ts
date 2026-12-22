import { getHeader, type H3Event } from "h3";
import { serviceJson } from "./service";
import type { DeviceRun, MetricOrigin } from "../../utils/core/metrics";

/** Where the worker is and the token for it, as the runtime config holds them. */
export interface UsageService {
  preferencesUrl: string;
  preferencesToken: string;
}

/**
 * Whether a request came from the website or from the Activity. An Activity's
 * page is served through Discord's proxy, which names itself in the address
 * the browser reports. Only ever used to label a usage record.
 */
export function requestOrigin(event: H3Event): MetricOrigin {
  for (const name of ["origin", "referer", "x-forwarded-host", "host"]) {
    if (/(^|[./])discordsays\.com(?=[:/]|$)/i.test(getHeader(event, name) ?? "")) {
      return "activity";
    }
  }
  return "web";
}

/** Something this server did for a verified account. */
export interface ServerAction {
  tool: "send" | "together";
  userId: string;
  guildId?: string;
  channelId?: string;
  origin: MetricOrigin;
  /** Lower-case extension of the file, where there was one. */
  format?: string;
  milliseconds: number;
  inputSize?: number;
  outputSize?: number;
}

let quietUntil = 0;
/**
 * Hands a record of what this server did to the worker, which keeps usage
 * records. Never throws: a record that could not be kept is logged, at most
 * once a minute, and what the person asked for is not held up or undone.
 */
export async function recordAction(
  service: UsageService,
  action: ServerAction,
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  // A site without a worker keeps no usage records at all.
  if (!service.preferencesUrl || !service.preferencesToken) return false;
  try {
    const answer = await serviceJson<{ recorded?: boolean }>(
      service.preferencesUrl,
      service.preferencesToken,
      "/metrics/record",
      "POST",
      {
        kind: "server",
        ...action,
        // "none" marks a record that is not about a file.
        format: action.format ?? "none",
        milliseconds: Math.min(2_147_483_647, Math.round(action.milliseconds)),
      },
      fetcher,
    );
    return answer.recorded === true;
  } catch {
    if (Date.now() >= quietUntil) {
      quietUntil = Date.now() + 60_000;
      console.warn(`A usage record (${action.tool}) could not be kept.`);
    }
    return false;
  }
}

/**
 * Passes on one run of a tool on the person's own device. The worker looks up
 * whether this account has such runs recorded and answers what it did, so the
 * page's word is never taken for it.
 */
export function reportDeviceRun(
  service: UsageService,
  userId: string,
  run: DeviceRun,
  fetcher: typeof fetch = fetch,
): Promise<{ recorded: boolean; deviceTools: boolean }> {
  return serviceJson(
    service.preferencesUrl,
    service.preferencesToken,
    "/metrics/record",
    "POST",
    { kind: "device", userId, run },
    fetcher,
  );
}
