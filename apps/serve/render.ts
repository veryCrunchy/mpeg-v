import { isAuthorized } from "@mpeg-v/utils";
import {
  type AudioVideoSettings,
  resolveAudioVideo,
  validateAudioVideoPatch,
  validDiscordId,
} from "../web/utils/core/audioVideo.ts";
import type { MetricScope } from "../web/utils/core/metrics.ts";
import { BoundedCache } from "./boundedCache.ts";
import { errorResponse, HttpError, readJson } from "./http.ts";
import { lookPreview, type PreviewFormat } from "./lookPreview.ts";
import { cachedSummary } from "./metrics.ts";
import { cachedMonths } from "./monthly.ts";
import { svgToPng } from "./renderImage.ts";
import {
  statsAlt,
  type StatsImage,
  statsSvg,
  type StatsView,
  statsViews,
} from "./statsImage.ts";

export interface RenderSources {
  summary: typeof cachedSummary;
  months: typeof cachedMonths;
  preview: typeof lookPreview;
  authorized: typeof isAuthorized;
}
const sources: RenderSources = {
  summary: cachedSummary,
  months: cachedMonths,
  preview: lookPreview,
  authorized: isAuthorized,
};

// The numbers behind a card change at most once a minute, so the picture is kept that long.
const cards = new BoundedCache<{ bytes: Uint8Array; alt: string }>({
  entries: 128,
  bytes: 24 * 1024 * 1024,
  ttl: 60_000,
  item: 1024 * 1024,
});
/** For tests. */
export function clearCards() {
  cards.clear();
}

const image = (
  bytes: Uint8Array,
  type: string,
  extra: Record<string, string> = {},
) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": type,
      "Content-Length": String(bytes.length),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...extra,
    },
  });

async function stats(req: Request, from: RenderSources): Promise<Response> {
  const body = await readJson(req);
  const scope = body?.scope as MetricScope, id = body?.id, view = body?.view;
  if (
    (scope !== "user" && scope !== "guild") || !validDiscordId(id) ||
    !statsViews.includes(view) || typeof body.title !== "string" ||
    !body.title.trim() || body.title.length > 100
  ) throw new HttpError(400, "Invalid stats picture request.");
  const title = body.title.trim();
  const summary = await from.summary(scope, id);
  const months = view === "months" || view === "all"
    ? await from.months(scope, id)
    : [];
  const input: StatsImage = {
    title,
    scope,
    view: view as StatsView,
    summary,
    months,
  };
  // The key covers everything drawn, so a kept picture is never out of date.
  const key = JSON.stringify([scope, id, view, title, summary, months]);
  let card = cards.get(key);
  const kept = Boolean(card);
  if (!card) {
    card = { bytes: await svgToPng(statsSvg(input)), alt: statsAlt(input) };
    cards.set(key, card);
  }
  return image(card.bytes, "image/png", {
    // Header values must be plain ASCII.
    "X-Image-Description": encodeURIComponent(card.alt),
    "X-Render-Cache": kept ? "hit" : "miss",
  });
}

async function look(req: Request, from: RenderSources): Promise<Response> {
  const body = await readJson(req);
  const format = (body?.format ?? "gif") as PreviewFormat;
  if (format !== "gif" && format !== "png") {
    throw new HttpError(400, "Choose gif or png.");
  }
  let settings: AudioVideoSettings;
  try {
    settings = resolveAudioVideo(
      validateAudioVideoPatch(body?.look ?? {}, false) as Partial<
        AudioVideoSettings
      >,
    );
  } catch {
    throw new HttpError(400, "Invalid audio-to-video settings.");
  }
  const rendered = await from.preview(settings, format);
  return image(rendered.bytes, format === "gif" ? "image/gif" : "image/png", {
    "X-Render-Cache": rendered.cached ? "hit" : "miss",
  });
}

/** Pictures for the bot's replies. Internal: the bot decides who may see what. */
export async function handleRender(
  req: Request,
  from: Partial<RenderSources> = {},
): Promise<Response> {
  const use = { ...sources, ...from };
  if (!use.authorized(req)) {
    return new Response(null, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  try {
    if (req.method !== "POST") throw new HttpError(405, "Unsupported method.");
    const path = new URL(req.url).pathname;
    if (path === "/render/stats") return await stats(req, use);
    if (path === "/render/look") return await look(req, use);
    throw new HttpError(404, "Not found.");
  } catch (error) {
    return errorResponse(error);
  }
}
