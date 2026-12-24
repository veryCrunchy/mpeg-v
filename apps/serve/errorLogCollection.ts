import type { CmsCollection } from "./cmsStore.ts";

/**
 * The error log: one row in the CMS for each thing that went wrong in the
 * bot, the worker or the website's server, so that it can be seen how often,
 * when and why. The bot and the website hand their reports to this worker,
 * which is the only one that writes them.
 *
 * An error that keeps happening is one row for every ten minutes it goes on,
 * with a count, so a fault that hits every request cannot fill the CMS.
 */
export const errorLogCollection = {
  name: "error_logs",
  note:
    "Things that went wrong in the bot, the worker and the website's server.",
  columns: [
    { name: "id", type: "string", note: "Random ID" },
    { name: "created_at", type: "timestamp", note: "When it happened" },
    { name: "app", type: "string", note: "bot, worker or web" },
    { name: "area", type: "string", note: "Where it happened" },
    { name: "name", type: "string", note: "Kind of error" },
    { name: "message", type: "text", note: "What the error said" },
    {
      name: "detail",
      type: "text",
      optional: true,
      note: "The trace, where there is one",
    },
    {
      name: "code",
      type: "string",
      optional: true,
      note: "Status or error code",
    },
    {
      name: "context",
      type: "text",
      optional: true,
      note: "A few facts that help explain it, as JSON",
    },
    {
      name: "user_id",
      type: "string",
      optional: true,
      note: "Discord account whose request it was",
    },
    {
      name: "guild_id",
      type: "string",
      optional: true,
      note: "Discord server it happened in",
    },
    {
      name: "channel_id",
      type: "string",
      optional: true,
      note: "Discord channel it happened in",
    },
    { name: "host", type: "string", optional: true, note: "Which process" },
    {
      name: "mark",
      type: "string",
      note: "The same for the same error: group by it to count",
    },
    {
      name: "count",
      type: "integer",
      note: "How many times in ten minutes this row stands for",
    },
  ],
} as const satisfies CmsCollection;
