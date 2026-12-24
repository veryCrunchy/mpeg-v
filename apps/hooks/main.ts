import verify from "./verify.ts";
import { type InstallRow, installRow, keepInstall } from "./events.ts";

/**
 * One address for both things Discord posts to an app: interactions, of which
 * only the PING is answered here, and webhook events. Both are signed the same
 * way. An event carries `event`; an interaction never does.
 */
export async function handle(
  req: Request,
  keep: (row: InstallRow) => unknown = keepInstall,
  check: (req: Request) => Promise<Response | string> = verify,
): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname === "/" && req.method === "POST") {
    const verified = await check(req);
    if (verified instanceof Response) return verified;
    let body;
    try {
      body = JSON.parse(verified);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (body?.type === 0) return new Response(null, { status: 204 }); // Webhook PING.
    if (body?.type === 1 && body.event) {
      // Discord wants its answer within three seconds, so the CMS is not waited for.
      const row = installRow(body.event);
      if (row) void keep(row);
      return new Response(null, { status: 204 });
    }
    if (body?.type === 1) return Response.json({ type: 1 }); // Interaction PING.
    return new Response(null, { status: 400 });
  }

  return new Response(null, { status: 418, statusText: "I'm a teapot" });
}

if (import.meta.main) Deno.serve({ port: 3000 }, (req) => handle(req));
