import generate, { generateUpload } from "./generate.ts";
import { handleTranslationSessions } from "./translationSessions.ts";
import { isAuthorized } from "@mpeg-v/utils";
import { errorResponse } from "./http.ts";
import { handleFileTools } from "./fileTools.ts";
import { handlePreferences } from "./preferences.ts";
import { handleBlocks, handleChannelSettings } from "./channelSettings.ts";
import { handleMetrics, recordingState } from "./metrics.ts";
import { handlePendingOpen } from "./pendingOpen.ts";
import { handleRooms } from "./rooms.ts";
import { handleRender } from "./render.ts";
import { handleRecognise } from "./recognise.ts";
import { handleShares, startShares } from "./shares.ts";
import { storeConfig } from "./settings.ts";

export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (
    url.pathname === "/preferences" || url.pathname.startsWith("/preferences/")
  ) return handlePreferences(req);
  if (url.pathname.startsWith("/channel-settings/")) {
    return handleChannelSettings(req);
  }
  if (url.pathname === "/blocks" || url.pathname.startsWith("/blocks/")) {
    return handleBlocks(req);
  }
  if (url.pathname.startsWith("/metrics/")) return handleMetrics(req);
  if (url.pathname.startsWith("/pending-open/")) return handlePendingOpen(req);
  if (url.pathname.startsWith("/rooms/")) return handleRooms(req);
  if (url.pathname.startsWith("/render/")) return handleRender(req);
  if (url.pathname === "/recognise") return handleRecognise(req);
  if (url.pathname === "/shares" || url.pathname.startsWith("/shares/")) {
    return handleShares(req);
  }
  if (url.pathname === "/tools/file" && req.method === "POST") {
    if (!isAuthorized(req)) {
      return new Response(null, {
        status: 401,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return await handleFileTools(req);
  }

  if (
    url.pathname === "/translation-sessions" ||
    url.pathname.startsWith("/translation-sessions/")
  ) {
    return await handleTranslationSessions(req, url);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  // POST /generate
  if (url.pathname === "/generate" && req.method === "POST") {
    if (!isAuthorized(req)) {
      return new Response(null, { status: 401 });
    }
    return await generate(req);
  }

  if (url.pathname === "/tools/audio-to-video" && req.method === "POST") {
    if (!isAuthorized(req)) return new Response(null, { status: 401 });
    return await generateUpload(req);
  }

  if (url.pathname === "/health" && req.method === "GET") {
    return Response.json({ status: "ok" });
  }

  return new Response("I'm a teapot", { status: 418 });
}

if (import.meta.main) {
  // A mistyped SETTINGS_STORE must stop the worker here, not fail requests later.
  try {
    console.log(`Settings are kept in: ${storeConfig().kind}.`);
  } catch (error) {
    console.error((error as Error).message);
    Deno.exit(1);
  }
  const usage = recordingState();
  (usage.on ? console.log : console.warn)(usage.note);
  // Shared files that ran out of time while the worker was down go first.
  await startShares();
  Deno.serve({
    hostname: Deno.env.get("HOST") ?? "0.0.0.0",
    port: Number(Deno.env.get("PORT") ?? 3000),
    onError: errorResponse,
  }, handleRequest);
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Allow-Methods": "GET, POST, PATCH, OPTIONS",
  };
}

//conversion_logs
// date, file_name, conversion_time, input_size,
// output_size, file_duration, input_bitrate,
// output_bitrate, audio_format, user_id, server_id, cached,
// type: auto | slash | menu | button | web | activity
