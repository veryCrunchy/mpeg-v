import type { AdminStatus, AdminSubject } from "../../../utils/core/admin";
import { validDiscordId } from "../../../utils/core/audioVideo";
import {
  adminIds,
  discordNames,
  profileOf,
  idList,
  installCounts,
  leaveGuild,
  notFound,
  workerCall,
} from "../../utils/admin";
import { noticeNote, noticeOutcome, sendBlockNotice } from "../../utils/blockNotice";
import { discordIdentity } from "../../utils/discord";
import { rateLimit, readBoundedBody } from "../../utils/files";
import { serviceJson } from "../../utils/service";

/**
 * The admin workspace. Only for the Discord accounts named in NUXT_ADMIN_IDS;
 * anyone else, signed in or not, is told the page does not exist.
 *
 *   GET    me                              whether this account is an admin
 *   GET    status                          the services and today's figures
 *   GET    usage | installs | errors       ?days=
 *   GET    errors/{id}                     one error with its detail
 *   GET    subject/{user|guild}/{id}       one account or server
 *   GET    names?users=&guilds=            names for a page of IDs
 *   GET    blocks                          PUT | DELETE blocks/{user|guild}/{id}
 *          PUT takes { reason, notify?, note? }: the reason stays with the block,
 *          and unless notify is false the bot tells the account, or the server's
 *          owner, with the note if there is one. The answer says what became of it.
 *   GET    shares                          DELETE shares/{id}
 *   POST   leave/{guildId}                 take the bot out of a server
 */
export default defineEventHandler(async (event) => {
  setHeader(event, "Cache-Control", "no-store");
  setHeader(event, "X-Robots-Tag", "noindex");
  const config = useRuntimeConfig(event);
  const admins = adminIds(config.adminIds);
  if (!admins.size || !getHeader(event, "authorization")) throw notFound();
  const admin = await discordIdentity(event);
  if (!admins.has(admin.id)) throw notFound();
  rateLimit(`admin:${admin.id}`, 240);

  const path = String(getRouterParam(event, "path") ?? ""), method = event.method;
  const worker = <T>(route: string, verb = "GET", body?: unknown) =>
    serviceJson<T>(config.preferencesUrl, config.preferencesToken, route, verb, body);
  const did = (action: string) => console.log(`Admin ${admin.id} ${action}.`);

  if (method === "GET" && path === "me") return { admin: true };
  if (method === "GET" && path === "status") {
    const [status, installed] = await Promise.all([
      worker<AdminStatus>("/admin/status"),
      installCounts(config.discordBotToken),
    ]);
    return { ...status, installed };
  }
  if (method === "GET" && path === "names") {
    const query = getQuery(event);
    return discordNames(config.discordBotToken, {
      users: idList(query.users),
      guilds: idList(query.guilds),
    });
  }
  const subject = path.match(/^subject\/(user|guild)\/(\d+)$/);
  if (method === "GET" && subject && validDiscordId(subject[2])) {
    const scope = subject[1] as "user" | "guild", id = subject[2]!;
    const [found, profile] = await Promise.all([
      worker<AdminSubject>(`/admin/subject/${scope}/${id}`),
      profileOf(config.discordBotToken, scope, id),
    ]);
    // Null says Discord does not show it to the bot; for a server, that the bot is not in it.
    return { ...found, profile: profile ?? null, known: profile !== undefined };
  }
  const leave = path.match(/^leave\/(\d+)$/);
  if (method === "POST" && leave && validDiscordId(leave[1])) {
    if (!config.discordBotToken) {
      throw createError({
        statusCode: 503,
        statusMessage: "The website has no bot token, so it cannot do this.",
      });
    }
    if (!(await leaveGuild(config.discordBotToken, leave[1]!))) {
      throw createError({
        statusCode: 502,
        statusMessage: "Discord did not take the bot out of that server.",
      });
    }
    did(`took the bot out of server ${leave[1]}`);
    return { left: true };
  }

  const call = workerCall(method, path, getQuery(event).days);
  if (!call) throw notFound();
  let body: unknown, notify = false, note = "";
  if (call.body) {
    const bytes = await readBoundedBody(event, 4096);
    try {
      const sent = JSON.parse(new TextDecoder().decode(bytes));
      body = { reason: typeof sent?.reason === "string" ? sent.reason.slice(0, 300) : "" };
      notify = sent?.notify !== false;
      note = noticeNote(sent?.note);
    } catch {
      throw createError({ statusCode: 400, statusMessage: "That could not be read." });
    }
  }
  const answer = await worker<Record<string, unknown>>(call.path, call.method, body);
  if (call.action) did(call.action);
  const blocked = method === "PUT" ? path.match(/^blocks\/(user|guild)\/(\d+)$/) : null;
  if (!blocked) return answer;
  // The block stands whatever becomes of the notice.
  const scope = blocked[1] as "user" | "guild";
  const notice = notify
    ? await sendBlockNotice(config.discordBotToken, {
      scope,
      id: blocked[2]!,
      note,
      site: config.public.siteUrl,
    })
    : undefined;
  if (notice) did(`sent the block notice for ${blocked[2]}: ${notice.sent}`);
  return { ...answer, notice: noticeOutcome(scope, notice) };
});
