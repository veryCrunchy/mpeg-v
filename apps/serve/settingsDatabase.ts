import {
  SCHEMA_VERSION,
  sqlitePath,
  SqliteSettingsStore,
} from "./sqliteStore.ts";

// Opens and migrates the local SQLite settings file without connecting to
// Discord. The CMS store has its own setup: deno task settings:setup.
if (import.meta.main) {
  try {
    new SqliteSettingsStore(sqlitePath()).close();
    console.log(
      `Local settings database is ready (schema ${SCHEMA_VERSION}). No account records were created.`,
    );
  } catch (error) {
    console.error(
      error instanceof Error
        ? error.message
        : "Settings database could not be opened.",
    );
    Deno.exitCode = 1;
  }
}
