import { type CmsCollection, cmsCollections } from "../cmsStore.ts";
import { errorLogCollection } from "../errorLogCollection.ts";
import {
  metricSources,
  metricTools,
  sourceLabel,
  toolLabel,
} from "../../web/utils/core/metrics.ts";

/**
 * Creates the CMS collections the settings store and the error log need, and
 * brings the usage records collection up to date. Run it once before the worker first starts
 * with SETTINGS_STORE=cms, and again after an update that adds a column, a
 * tool or a way of starting a job:
 *
 *   deno task settings:setup [--dry-run]
 *
 * It only adds what is missing. Existing collections, fields and rows are
 * never removed, so running it again is safe. The token in CMS_TOKEN must be
 * allowed to change the CMS's data model (an administrator).
 */
export interface SetupResult {
  createdCollections: string[];
  /** As collection.field. */
  createdFields: string[];
  /** What was brought up to date in the usage records collection. */
  usageChanges: string[];
  /** Things found in the CMS that do not match and were left alone. */
  problems: string[];
}

/**
 * The usage records collection is older than this script and is not created
 * here. These are the fields a record needs that the first version of the
 * collection did not have, and the values two of them must accept.
 */
export const usageRecords = {
  name: "conversion_logs",
  fields: [
    {
      name: "tool",
      note: "Which tool the record is about",
      values: metricTools as readonly string[],
      label: toolLabel,
    },
    {
      name: "type",
      note: "How it was started",
      values: metricSources as readonly string[],
      label: sourceLabel,
    },
    {
      name: "channel_id",
      note: "Discord channel ID, where there is one",
      values: undefined,
      label: undefined,
    },
    {
      // The first version only held audio endings. Every tool records the
      // ending of what it was given, and some are longer: "mvboard".
      name: "audio_format",
      note: "File ending of what came in",
      values: undefined,
      label: undefined,
      least: 8,
    },
  ],
} as const;
export interface SetupOptions {
  base: string;
  authorization: string;
  fetcher?: typeof fetch;
  /** Report what would be created without creating it. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

type Column = CmsCollection["columns"][number];
/** A field of the usage records collection, as the CMS describes it. */
interface UsageField {
  field: string;
  type: string;
  schema?: { max_length?: number | null } | null;
  meta?: {
    options?: {
      choices?: ({ text?: string; value?: unknown } | string)[] | null;
      [key: string]: unknown;
    } | null;
  } | null;
}
const interfaces = {
  string: "input",
  text: "input-multiline",
  boolean: "boolean",
  timestamp: "datetime",
  integer: "input",
} as const;
function field(column: Column, primary: boolean) {
  return {
    field: column.name,
    type: column.type,
    meta: {
      interface: interfaces[column.type],
      note: column.note,
      // The CMS's own casts for databases without a native boolean or timestamp.
      special: column.type === "boolean"
        ? ["cast-boolean"]
        : column.type === "timestamp"
        ? ["cast-timestamp"]
        : null,
    },
    schema: {
      // An optional column is empty until someone chooses, so adding it to a
      // table that already has rows needs no default.
      is_nullable: column.optional === true,
      ...(primary ? { is_primary_key: true, has_auto_increment: false } : {}),
      ...(column.type === "string" ? { max_length: 64 } : {}),
      ...(column.type === "boolean" && !column.optional
        ? { default_value: false }
        : {}),
    },
  };
}

export async function setupCollections(
  options: SetupOptions,
): Promise<SetupResult> {
  const base = options.base.trim().replace(/\/+$/, "");
  const fetcher = options.fetcher ?? fetch, log = options.log ?? console.log;
  const result: SetupResult = {
    createdCollections: [],
    createdFields: [],
    usageChanges: [],
    problems: [],
  };
  async function call(method: string, path: string, body?: unknown) {
    const response = await fetcher(`${base}${path}`, {
      method,
      headers: {
        Authorization: options.authorization,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      const reason = answer?.errors?.[0]?.message;
      throw new Error(
        `${method} ${path} answered ${response.status}${
          reason ? `: ${reason}` : ""
        }${
          response.status === 401 || response.status === 403
            ? ". The token in CMS_TOKEN needs an administrator role."
            : ""
        }`,
      );
    }
    return answer?.data;
  }
  const will = options.dryRun ? "would create" : "created";

  const existing = new Set(
    ((await call("GET", "/collections")) as { collection: string }[]).map((
      item,
    ) => item.collection),
  );
  for (
    const collection of [
      ...Object.values(cmsCollections),
      errorLogCollection,
    ] as CmsCollection[]
  ) {
    const [key, ...rest] = collection.columns;
    if (!existing.has(collection.name)) {
      if (!options.dryRun) {
        await call("POST", "/collections", {
          collection: collection.name,
          meta: { note: collection.note, icon: "settings" },
          schema: {},
          fields: [
            field(key!, true),
            ...rest.map((column) => field(column, false)),
          ],
        });
      }
      result.createdCollections.push(collection.name);
      log(
        `${will} collection ${collection.name} with fields ${
          collection.columns.map((column) => column.name).join(", ")
        }`,
      );
      continue;
    }
    const found = new Map(
      ((await call("GET", `/fields/${collection.name}`)) as {
        field: string;
        type: string;
        schema?: { is_primary_key?: boolean } | null;
      }[]).map((item) => [item.field, item]),
    );
    let added = 0;
    for (const column of collection.columns) {
      const name = `${collection.name}.${column.name}`,
        has = found.get(column.name);
      if (!has) {
        if (column === key) {
          // A primary key cannot be added afterwards.
          result.problems.push(
            `${collection.name} exists without the text primary key "${column.name}". Remove or rename that collection, then run this again.`,
          );
          continue;
        }
        if (!options.dryRun) {
          await call(
            "POST",
            `/fields/${collection.name}`,
            field(column, false),
          );
        }
        result.createdFields.push(name);
        added++;
        log(`${will} field ${name}`);
      } else if (
        has.type !== column.type ||
        column === key && has.schema?.is_primary_key !== true
      ) {
        result.problems.push(
          `${name} exists as ${has.type}${
            column === key && has.schema?.is_primary_key !== true
              ? " and is not the primary key"
              : ""
          }, expected ${column.type}. It was left as it is.`,
        );
      }
    }
    if (!added) {
      log(`collection ${collection.name} already exists, nothing added`);
    }
  }
  // Usage records: the text fields a record needs, long enough for every
  // name, and every name offered where the CMS lists the allowed ones.
  if (!existing.has(usageRecords.name)) {
    log(
      `collection ${usageRecords.name} not found: usage records are not kept in this CMS, nothing to bring up to date`,
    );
  } else {
    const found = new Map(
      ((await call("GET", `/fields/${usageRecords.name}`)) as UsageField[]).map(
        (item) => [item.field, item],
      ),
    );
    const did = options.dryRun ? "would have" : "has";
    for (const wanted of usageRecords.fields) {
      const name = `${usageRecords.name}.${wanted.name}`,
        has = found.get(wanted.name);
      if (!has) {
        if (!options.dryRun) {
          await call("POST", `/fields/${usageRecords.name}`, {
            field: wanted.name,
            type: "string",
            meta: { interface: "input", note: wanted.note },
            // Older rows have nothing to put here.
            schema: { is_nullable: true, max_length: 64 },
          });
        }
        result.createdFields.push(name);
        log(`${will} field ${name}`);
        continue;
      }
      if (has.type !== "string") {
        result.problems.push(
          `${name} exists as ${has.type}, expected string. It was left as it is.`,
        );
        continue;
      }
      const longest = Math.max(
        "least" in wanted ? wanted.least : 0,
        ...(wanted.values ?? []).map((value) => value.length),
      );
      const length = has.schema?.max_length;
      if (typeof length === "number" && length < longest) {
        if (!options.dryRun) {
          await call("PATCH", `/fields/${usageRecords.name}/${wanted.name}`, {
            schema: { max_length: 64 },
          });
        }
        result.usageChanges.push(`${name} ${did} room for 64 characters`);
      }
      // A list of allowed values in the CMS is only extended, never reordered.
      const choices = has.meta?.options?.choices;
      if (wanted.values && Array.isArray(choices)) {
        const known = new Set(
          choices.map((choice) =>
            choice && typeof choice === "object" ? choice.value : choice
          ),
        );
        const missing = wanted.values.filter((value) => !known.has(value));
        if (missing.length) {
          if (!options.dryRun) {
            await call("PATCH", `/fields/${usageRecords.name}/${wanted.name}`, {
              meta: {
                options: {
                  ...has.meta!.options,
                  choices: [
                    ...choices,
                    ...missing.map((value) => ({
                      text: wanted.label?.(value) ?? value,
                      value,
                    })),
                  ],
                },
              },
            });
          }
          result.usageChanges.push(
            `${name} ${did} the choice(s) ${missing.join(", ")}`,
          );
        }
      }
    }
    for (const change of result.usageChanges) log(change);
    if (
      !result.usageChanges.length &&
      !result.createdFields.some((name) =>
        name.startsWith(`${usageRecords.name}.`)
      )
    ) log(`collection ${usageRecords.name} is up to date`);
  }
  for (const problem of result.problems) log(`PROBLEM: ${problem}`);
  log(
    `${
      options.dryRun ? "Dry run, nothing was changed. Would create" : "Created"
    } ${result.createdCollections.length} collection(s) and ${result.createdFields.length} field(s) in existing collections. ${result.problems.length} problem(s).`,
  );
  return result;
}

if (import.meta.main) {
  const base = Deno.env.get("API")?.trim(),
    // API_TOKEN where the CMS still shares its token with the worker.
    token = Deno.env.get("CMS_TOKEN")?.trim() ||
      Deno.env.get("API_TOKEN")?.trim();
  const unknown = Deno.args.filter((arg) => arg !== "--dry-run");
  if (unknown.length || !base || !token) {
    console.error(
      unknown.length
        ? "Usage: deno task settings:setup [--dry-run]"
        : "Set API (the CMS base URL) and CMS_TOKEN before running this.",
    );
    Deno.exit(1);
  }
  try {
    const result = await setupCollections({
      base,
      authorization: `Bearer ${token}`,
      dryRun: Deno.args.includes("--dry-run"),
    });
    if (result.problems.length) Deno.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Setup failed.");
    Deno.exitCode = 1;
  }
}
