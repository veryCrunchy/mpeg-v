import { CmsSettingsStore } from "./cmsStore.ts";
import { setupCollections } from "./scripts/settings_collections.ts";

/**
 * An in-memory stand-in for the CMS, for tests. It answers only the calls the
 * settings store and its setup script make, and refuses everything else, so a
 * query that would not map onto simple SQL fails a test instead of passing.
 *
 * Rows are checked against the collections the setup script created: unknown
 * collections and columns, wrong types, missing columns and a taken primary
 * key are refused the way the real CMS refuses them.
 */
type Row = Record<string, unknown>;
interface Column {
  type: string;
  primary: boolean;
  /** May be NULL, and may be left out of a new row. */
  optional: boolean;
}
export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}
export interface FakeCms {
  fetcher: typeof fetch;
  /** Stored rows by collection name. Tests may change them to play another writer. */
  rows(collection: string): Row[];
  requests: FakeRequest[];
  /** "offline" drops the connection; a number answers every request with that status. */
  failure?: "offline" | number;
  /** Runs before a request takes effect, to slip another writer's change in. */
  before?: (request: FakeRequest) => void;
}

const error = (status: number, code: string, message: string) =>
  Response.json({ errors: [{ message, extensions: { code } }] }, { status });

export function fakeCms(authorization: string): FakeCms {
  const schema = new Map<string, Map<string, Column>>();
  const tables = new Map<string, Row[]>();

  function valid(column: Column, value: unknown) {
    if (column.optional && (value === null || value === undefined)) return true;
    if (column.type === "boolean") return typeof value === "boolean";
    if (typeof value !== "string") return false;
    if (column.type === "string") return value.length <= 64;
    if (column.type === "timestamp") return Number.isFinite(Date.parse(value));
    return column.type === "text";
  }
  /** Only { column: { _eq: value } } pairs, all of which must hold. */
  function matcher(columns: Map<string, Column>, filter: unknown) {
    if (!filter || typeof filter !== "object") return undefined;
    const tests: [string, unknown][] = [];
    for (const [name, rule] of Object.entries(filter)) {
      const keys = rule && typeof rule === "object" ? Object.keys(rule) : [];
      if (!columns.has(name) || keys.length !== 1 || keys[0] !== "_eq") {
        return undefined;
      }
      tests.push([name, (rule as { _eq: unknown })._eq]);
    }
    return (row: Row) => tests.every(([name, value]) => row[name] === value);
  }
  function pick(row: Row, fields: string | null) {
    return fields
      ? Object.fromEntries(fields.split(",").map((name) => [name, row[name]]))
      : { ...row };
  }

  function items(request: FakeRequest, name: string): Response {
    const columns = schema.get(name), table = tables.get(name);
    if (!columns || !table) {
      return error(
        403,
        "FORBIDDEN",
        "You don't have permission to access this.",
      );
    }
    const fields = request.query.get("fields");
    if (fields?.split(",").some((field) => !columns.has(field))) {
      return error(
        403,
        "FORBIDDEN",
        "You don't have permission to access this.",
      );
    }
    const body = request.body as Row | undefined;
    if (request.method === "GET") {
      const filter: Record<string, unknown> = {};
      for (const [key, value] of request.query) {
        const match = key.match(/^filter\[(\w+)\]\[(_\w+)\]$/);
        if (match) filter[match[1]!] = { [match[2]!]: value };
        else if (!["fields", "limit", "sort"].includes(key)) {
          return error(400, "INVALID_QUERY", `Unsupported parameter ${key}.`);
        }
      }
      const matches = matcher(columns, filter);
      if (!matches) return error(400, "INVALID_QUERY", "Unsupported filter.");
      let found = table.filter(matches);
      const sort = request.query.get("sort");
      if (sort) {
        const column = sort.replace(/^-/, ""),
          sign = sort.startsWith("-") ? -1 : 1;
        if (!columns.has(column)) {
          return error(400, "INVALID_QUERY", "Bad sort.");
        }
        found = found.toSorted((a, b) =>
          sign * String(a[column]).localeCompare(String(b[column]))
        );
      }
      return Response.json({
        data: found.slice(0, Number(request.query.get("limit") ?? 100)).map(
          (row) => pick(row, fields),
        ),
      });
    }
    if (request.method === "POST") {
      if (!body || Array.isArray(body)) {
        return error(400, "INVALID_PAYLOAD", "One item.");
      }
      for (const [column, definition] of columns) {
        if (!valid(definition, body[column])) {
          return error(400, "INVALID_PAYLOAD", `Invalid value for ${column}.`);
        }
      }
      if (Object.keys(body).some((column) => !columns.has(column))) {
        return error(
          403,
          "FORBIDDEN",
          "You don't have permission to access this.",
        );
      }
      const key = [...columns].find(([, column]) => column.primary)![0];
      if (table.some((row) => row[key] === body[key])) {
        return error(
          400,
          "RECORD_NOT_UNIQUE",
          `Value for field "${key}" in collection "${name}" has to be unique.`,
        );
      }
      const stored = { ...body };
      for (const [column, definition] of columns) {
        if (definition.optional) stored[column] ??= null;
      }
      table.push(stored);
      return Response.json({ data: pick(stored, fields) });
    }
    // Writes to existing rows name them with a query, never with generated IDs.
    const query = (body as { query?: { filter?: unknown } } | undefined)?.query;
    const matches = matcher(columns, query?.filter);
    if (!matches || !Object.keys(query!.filter as object).length) {
      return error(400, "INVALID_PAYLOAD", "A filter is required.");
    }
    if (request.method === "PATCH") {
      const data = (body as { data?: Row }).data;
      if (!data || !Object.keys(data).length) {
        return error(400, "INVALID_PAYLOAD", "data is required.");
      }
      for (const [column, value] of Object.entries(data)) {
        const definition = columns.get(column);
        if (!definition || definition.primary || !valid(definition, value)) {
          return error(400, "INVALID_PAYLOAD", `Invalid value for ${column}.`);
        }
      }
      // Like the real CMS, an update that matches nothing answers an empty list.
      const changed = table.filter(matches);
      for (const row of changed) Object.assign(row, data);
      return Response.json({ data: changed.map((row) => pick(row, fields)) });
    }
    if (request.method === "DELETE") {
      tables.set(name, table.filter((row) => !matches(row)));
      return new Response(null, { status: 204 });
    }
    return error(405, "METHOD_NOT_ALLOWED", "Unsupported method.");
  }

  function model(request: FakeRequest): Response {
    const body = request.body as Row | undefined;
    const define = (collection: string, field: Row) => {
      const columns = schema.get(collection)!, name = String(field.field);
      if (columns.has(name)) return false;
      const primary =
        (field.schema as Row | undefined)?.is_primary_key === true;
      const optional = (field.schema as Row | undefined)?.is_nullable === true;
      columns.set(name, { type: String(field.type), primary, optional });
      // Existing rows get the column's default, as a NOT NULL column needs
      // one. A column that may be empty starts empty.
      const fallback = (field.schema as Row | undefined)?.default_value ??
        (optional ? null : undefined);
      for (const row of tables.get(collection)!) row[name] = fallback;
      return true;
    };
    if (request.path === "/collections" && request.method === "GET") {
      return Response.json({
        data: [...schema.keys()].map((collection) => ({ collection })),
      });
    }
    if (request.path === "/collections" && request.method === "POST") {
      const name = String(body?.collection);
      if (schema.has(name)) {
        return error(400, "INVALID_PAYLOAD", "Collection exists.");
      }
      schema.set(name, new Map());
      tables.set(name, []);
      for (const field of body!.fields as Row[]) define(name, field);
      return Response.json({ data: { collection: name } });
    }
    const collection = request.path.match(/^\/fields\/(\w+)$/)?.[1];
    if (!collection || !schema.has(collection)) {
      return error(
        403,
        "FORBIDDEN",
        "You don't have permission to access this.",
      );
    }
    if (request.method === "GET") {
      return Response.json({
        data: [...schema.get(collection)!].map(([field, column]) => ({
          collection,
          field,
          type: column.type,
          schema: { is_primary_key: column.primary },
        })),
      });
    }
    if (request.method === "POST" && define(collection, body!)) {
      return Response.json({ data: { collection, field: body!.field } });
    }
    return error(400, "INVALID_PAYLOAD", "Field exists.");
  }

  const cms: FakeCms = {
    requests: [],
    rows: (collection) => {
      const table = tables.get(collection);
      if (!table) throw new Error(`No collection ${collection}.`);
      return table;
    },
    fetcher: ((input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const request: FakeRequest = {
        method: init?.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        body: init?.body === undefined || init.body === null
          ? undefined
          : JSON.parse(String(init.body)),
      };
      cms.requests.push(request);
      if (cms.failure === "offline") {
        return Promise.reject(new TypeError("connection refused"));
      }
      if (cms.failure) {
        return Promise.resolve(
          error(cms.failure, "SERVICE_UNAVAILABLE", "Down."),
        );
      }
      if (new Headers(init?.headers).get("Authorization") !== authorization) {
        return Promise.resolve(
          error(401, "INVALID_CREDENTIALS", "Invalid user credentials."),
        );
      }
      cms.before?.(request);
      const collection = request.path.match(/^\/items\/(\w+)$/)?.[1];
      return Promise.resolve(
        collection ? items(request, collection) : model(request),
      );
    }) as typeof fetch,
  };
  return cms;
}

/** A CMS store over a fake that holds the collections the setup script creates. */
export async function fakeCmsStore() {
  const authorization = "Bearer synthetic-settings-token";
  const cms = fakeCms(authorization);
  await setupCollections({
    base: "https://cms.example",
    authorization,
    fetcher: cms.fetcher,
    log: () => {},
  });
  cms.requests.length = 0;
  const store = new CmsSettingsStore({
    // A trailing slash, as an operator may well write it.
    base: "https://cms.example/",
    authorization,
    fetcher: cms.fetcher,
  });
  return { cms, store, authorization };
}
