import generate, { generateUpload } from "./generate.ts";
import { handleTranslationSessions } from "./translationSessions.ts";
import { isAuthorized } from "@mpeg-v/utils";
import { errorResponse } from "./http.ts";
import { handleFileTools } from "./fileTools.ts";
import { handlePreferences } from "./preferences.ts";
import { handleBlocks, handleChannelSettings } from "./channelSettings.ts";
import { handleMetrics, recordingState } from "./metrics.ts";
import {
  areaOf,
  errorLog,
  handleErrors,
  reportError,
  requestArea,
} from "./errorLog.ts";
import { handleAdmin } from "./adminViews.ts";
import { handlePendingOpen } from "./pendingOpen.ts";
import { handleRooms } from "./rooms.ts";
import { handleRender } from "./render.ts";
import { handleRecognise } from "./recognise.ts";
import { handleShares, startShares } from "./shares.ts";
import { storeConfig } from "./settings.ts";

/** Answers a request, with its name at hand for the error log should it fail. */
export function handleRequest(req: Request): Promise<Response> {
  return requestArea.run(areaOf(req), () => route(req));
}

async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/errors") return handleErrors(req);
  if (url.pathname.startsWith("/admin/")) return handleAdmin(req);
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
    // Says whether usage is recorded, so that it can be checked without the log.
    return Response.json({ status: "ok", usage: recordingState().note });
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
  // An error that keeps happening is written as one row when its ten minutes end.
  setInterval(() => void errorLog.flush().catch(() => {}), 60_000);
  // Something nobody caught ends the worker, as it did before. It is kept first.
  globalThis.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    console.error("Unhandled rejection:", event.reason);
    void Promise.race([
      reportError("unhandled rejection", event.reason),
      new Promise((done) => setTimeout(done, 3000)),
    ]).finally(() => Deno.exit(1));
  });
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
