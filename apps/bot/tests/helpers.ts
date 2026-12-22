import { strict as assert } from "node:assert";
import { PermissionsBitField } from "seyfert/lib/structures/extra/Permissions.js";
import type { PreferencesStore as Database } from "../../serve/preferencesStore.ts";
import type { PendingOpenStore as Pending } from "../../serve/pendingOpen.ts";

/**
 * The service token is read once, when the shared utilities load. Everything
 * that reaches them is imported below, after a synthetic token is in place.
 */
export const TOKEN = "synthetic-settings-token";
const previousToken = Deno.env.get("API_TOKEN");
Deno.env.set("API_TOKEN", TOKEN);
const { PreferencesStore } = await import("../../serve/preferencesStore.ts");
const { handlePreferences } = await import("../../serve/preferences.ts");
const { handleChannelSettings } = await import(
  "../../serve/channelSettings.ts"
);
const { handleMetrics } = await import("../../serve/metrics.ts");
const { handlePendingOpen, PendingOpenStore } = await import(
  "../../serve/pendingOpen.ts"
);
await import("../utils/worker.ts");
if (previousToken === undefined) Deno.env.delete("API_TOKEN");
else Deno.env.set("API_TOKEN", previousToken);

export interface Sent {
  components: unknown[];
  flags: number;
  allowed_mentions: { parse: unknown[] };
  files?: unknown[];
  attachments?: unknown[];
}
export const EPHEMERAL = 64, COMPONENTS_V2 = 1 << 15;

export interface FakeInit {
  customId?: string;
  values?: string[];
  /** Modal fields by id. Arrays stand for multi-value fields. */
  fields?: Record<string, unknown>;
  options?: Record<string, unknown>;
  permissions?: bigint;
  /** What the bot may do in the channel. Only counts when the server installed it. */
  appPermissions?: bigint;
  /** Whether the server installed the bot, which makes it a member there. */
  installed?: boolean;
  /** Where the command was used: 0 a server, 1 the bot's direct messages, 2 other private chats. */
  context?: number;
  /** Makes Discord refuse messages the bot writes to a channel itself. */
  refuseWrite?: unknown;
  guildId?: string | null;
  channelId?: string;
  userId?: string;
  /** The message a component sits on. */
  message?: {
    components?: unknown[];
    flags?: number;
    id?: string;
    attachments?: unknown[];
  };
  thread?: { parentId: string };
  /** What Discord answers a send or an edit with: the stored message. */
  sent?: (body: Sent) => unknown;
  extra?: Record<string, unknown>;
}
/** Stands in for any interaction context. Records what was sent instead of calling Discord. */
export function fake(init: FakeInit = {}) {
  const log = {
    deferred: [] as boolean[],
    updates: 0,
    /** Messages the bot wrote to a channel itself, outside the interaction. */
    posted: [] as (Sent & { channelId: string; message_reference?: unknown })[],
    replies: [] as Sent[],
    edits: [] as Sent[],
    modals: [] as { custom_id: string; components: unknown[] }[],
    deleted: 0,
    responses: [] as unknown[],
    get last(): Sent {
      const all = [...this.replies, ...this.edits];
      assert.ok(all.length, "nothing was sent");
      return this.edits.at(-1) ?? this.replies.at(-1)!;
    },
  };
  const interaction = {
    id: "900",
    token: "synthetic-interaction",
    applicationId: "999",
    replied: false,
    values: init.values ?? [],
    createdAt: new Date(0),
    attachmentSizeLimit: undefined as number | undefined,
    appPermissions: new PermissionsBitField(init.appPermissions ?? 0n),
    context: init.context,
    authorizingIntegrationOwners: (init.installed ? { "0": "200" } : {
      "1": "100",
    }) as Record<string, unknown>,
    channel: init.thread
      ? { isThread: () => true, parentId: init.thread.parentId }
      : { isThread: () => false },
    message: {
      id: init.message?.id ?? "700",
      flags: init.message?.flags ?? 0,
      attachments: init.message?.attachments ?? [],
      // Received components are wrapped objects, as they are in the library.
      components: (init.message?.components ?? []).map((data) => ({ data })),
    },
    reply(body: unknown) {
      log.responses.push(body);
      interaction.replied = true;
    },
    followup(body: Sent) {
      log.replies.push(body);
      return init.sent?.(body);
    },
  };
  const ctx = {
    customId: init.customId ?? "",
    options: init.options ?? {},
    guildId: init.guildId === null ? undefined : init.guildId ?? "200",
    channelId: init.channelId ?? "300",
    author: { id: init.userId ?? "100" },
    member: { permissions: new PermissionsBitField(init.permissions ?? 0n) },
    interaction,
    components: Object.entries(init.fields ?? {}).map(([customId, value]) => ({
      component: Array.isArray(value)
        ? { customId, values: value }
        : { customId, value },
    })),
    deferReply(ephemeral?: boolean) {
      log.deferred.push(Boolean(ephemeral));
      interaction.replied = true;
    },
    deferUpdate() {
      log.updates++;
      interaction.replied = true;
    },
    write(body: Sent) {
      log.replies.push(body);
      interaction.replied = true;
    },
    editOrReply(body: Sent) {
      (interaction.replied ? log.edits : log.replies).push(body);
      interaction.replied = true;
      return init.sent?.(body);
    },
    editResponse(body: Sent) {
      log.edits.push(body);
      return init.sent?.(body);
    },
    modal(body: typeof log.modals[number]) {
      log.modals.push(body);
      interaction.replied = true;
    },
    deleteResponse() {
      log.deleted++;
      return Promise.resolve();
    },
    guild: () => Promise.resolve(undefined),
    client: {
      interactions: {
        reply(_id: string, _token: string, body: unknown) {
          log.responses.push(body);
          return Promise.resolve();
        },
      },
      messages: {
        fetch: () => Promise.reject(new Error("unknown message")),
        write(channelId: string, body: Sent) {
          if (init.refuseWrite) return Promise.reject(init.refuseWrite);
          log.posted.push({ ...body, channelId });
          return Promise.resolve(init.sent?.(body));
        },
      },
    },
    ...init.extra,
  };
  return { ctx, log, interaction };
}

export interface Worker {
  calls: string[];
  database: Database;
  pending: Pending;
  /** Answers for routes this fake does not serve, such as conversions. */
  other?: (request: Request) => Response | Promise<Response>;
}
/** Routes the bot's worker calls to the real route handlers over an in-memory database. */
export async function withWorker(work: (worker: Worker) => Promise<void>) {
  const previous = Deno.env.get("STREAM"), previousApi = Deno.env.get("API");
  const originalFetch = globalThis.fetch;
  const worker: Worker = {
    calls: [],
    database: new PreferencesStore(":memory:"),
    pending: new PendingOpenStore(),
  };
  Deno.env.set("STREAM", "http://worker.example");
  Deno.env.set("API", "https://cms.example");
  globalThis.fetch = (url, init) => {
    const request = new Request(url, init);
    const path = new URL(request.url).pathname;
    worker.calls.push(`${request.method} ${path}`);
    assert.equal(request.headers.get("Authorization"), `Bearer ${TOKEN}`);
    const database = () => worker.database, allowed = () => true;
    if (path.startsWith("/metrics/")) {
      return handleMetrics(request, database, allowed, (() =>
        Promise.resolve(Response.json({
          data: [{
            count: { id: 12 },
            sum: { input_size: 2048, output_size: 4096, file_duration: 90 },
            max: { date_created: "2025-02-02T00:00:00.000Z" },
            countDistinct: { user_id: 4 },
            type: "auto",
            tool: "audio-to-video",
            audio_format: "mp3",
            channel_id: "300",
          }],
        }))) as typeof fetch);
    }
    if (path.startsWith("/preferences/")) {
      return handlePreferences(request, database, allowed);
    }
    if (path.startsWith("/channel-settings/")) {
      return handleChannelSettings(request, database, allowed);
    }
    if (path.startsWith("/pending-open/")) {
      return handlePendingOpen(request, worker.pending, allowed, database);
    }
    return Promise.resolve(
      worker.other?.(request) ?? new Response(null, { status: 404 }),
    );
  };
  try {
    await work(worker);
  } finally {
    globalThis.fetch = originalFetch;
    worker.database.close();
    if (previous === undefined) Deno.env.delete("STREAM");
    else Deno.env.set("STREAM", previous);
    if (previousApi === undefined) Deno.env.delete("API");
    else Deno.env.set("API", previousApi);
  }
}
/** Runs with environment values set, then puts the old ones back. */
export async function withEnv(
  values: Record<string, string | undefined>,
  work: () => unknown,
) {
  const before = Object.keys(values).map((key) =>
    [key, Deno.env.get(key)] as const
  );
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  try {
    await work();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}
